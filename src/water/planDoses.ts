import { mixWater, type WaterAxes } from './concentrates'

/** Units are never converted: volume uses mL + mg/L, mass uses g + mg/kg. */
export type DoseUnit = 'volume' | 'mass'

export interface DosePlanInput {
  unit: DoseUnit
  /** Final water: mL (volume) or g (mass). */
  final: number
  /** Explicit base composition; an omitted axis is unknown, never zero. */
  base: WaterAxes
  target: { gh: number; alkalinity: number }
  /** Share of concentrate-provided GH from calcium, 0..1. Ignored when no hardness is needed. */
  hardnessShareCa: number
  /** Axis-isolated stocks: mg/L (volume) or mg/kg (mass). 0 means the bottle is absent. */
  stocks: { ca: number; mg: number; buffer: number }
  /** Instrument step: mL (syringe) or g (scale). */
  step: number
}

export type DosePlanReason =
  | 'invalid-input' | 'unknown-base' | 'missing-bottle' | 'unreachable'
  | 'insufficient-concentration' | 'rounding-overflow'

export type DosePlan =
  | {
      ok: true; unit: DoseUnit
      doses: { ca: number; mg: number; buffer: number }
      baseTopUp: number
      actual: { gh: number; alkalinity: number }
      exact: { ca: number; mg: number; buffer: number; base: number }
    }
  | { ok: false; reason: DosePlanReason }

const positive = (v: number) => Number.isFinite(v) && v > 0
const nonNegative = (v: number) => Number.isFinite(v) && v >= 0

// When the base contains GH, its fraction is fixed if we add none.
export function baseFractionWithoutHardness(base: WaterAxes, target: WaterAxes, buffer: number): number | undefined {
  if (!base.gh || base.alkalinity === undefined || target.gh === undefined || target.alkalinity === undefined) return
  const fraction = target.gh / base.gh
  if (fraction <= 0 || fraction > 1 || (fraction < 1 && buffer === 0)) return
  const alk = base.alkalinity * fraction + buffer * (1 - fraction)
  if (Math.abs(alk - target.alkalinity) <= Number.EPSILON * 8 * Math.max(1, alk, target.alkalinity)) return fraction
}

/**
 * Solve "how much to pour from each bottle" for a final GH/alkalinity target.
 * Pure mass balance (same model as mixWater); not a solubility, density, TDS or taste model.
 * The returned `actual` is recomputed from the ROUNDED doses; a saved profile must store
 * `actual` (not the target). If independent rounding would overfill the final amount, we
 * refuse with `rounding-overflow` rather than return a mixture mixWater would reject.
 * Hardness bottles are required only when the hardness axis is actually in play, so a
 * buffer-only plan for GH 0 succeeds with zero calcium and magnesium.
 */
export function planConcentrateDoses(input: DosePlanInput): DosePlan {
  const { unit, final, base, target, hardnessShareCa: f, stocks, step } = input
  const a = stocks.ca, b = stocks.mg, c = stocks.buffer
  if (!positive(final) || !positive(step) || !nonNegative(target.gh) || !nonNegative(target.alkalinity) ||
      !Number.isFinite(f) || f < 0 || f > 1 || !nonNegative(a) || !nonNegative(b) || !nonNegative(c)) {
    return { ok: false, reason: 'invalid-input' }
  }
  const g0 = base.gh, k0 = base.alkalinity
  if (g0 === undefined || k0 === undefined) return { ok: false, reason: 'unknown-base' }
  if (!nonNegative(g0) || !nonNegative(k0)) return { ok: false, reason: 'invalid-input' }
  // The base already meets the target: no concentrate is needed, even with no bottles.
  if (g0 === target.gh && k0 === target.alkalinity) {
    return {
      ok: true, unit, doses: { ca: 0, mg: 0, buffer: 0 }, baseTopUp: final,
      actual: { gh: g0, alkalinity: k0 }, exact: { ca: 0, mg: 0, buffer: 0, base: final },
    }
  }
  // Adding minerals cannot remove hardness or alkalinity the base already carries.
  if (target.alkalinity === 0 && k0 > 0) return { ok: false, reason: 'unreachable' }
  if (target.gh === 0 && g0 > 0) return { ok: false, reason: 'unreachable' }
  // With a zero-GH base and a zero-GH target only the buffer is needed: never divide by an absent stock.
  const baseOnlyGh = baseFractionWithoutHardness(base, target, c)
  const needsGh = baseOnlyGh === undefined && (target.gh > 0 || g0 > 0)
  if (needsGh && ((f > 0 && !positive(a)) || (f < 1 && !positive(b)))) {
    return { ok: false, reason: 'missing-bottle' }
  }
  if (target.alkalinity > 0 && !positive(c)) return { ok: false, reason: 'missing-bottle' }
  const p = needsGh ? (f > 0 ? f / a : 0) + (f < 1 ? (1 - f) / b : 0) : 0
  const den = 1 - p * g0 - (positive(c) ? k0 / c : 0)
  if (den === 0 && baseOnlyGh === undefined) return { ok: false, reason: 'unreachable' }
  const baseExact = baseOnlyGh === undefined
    ? final * (1 - p * target.gh - (positive(c) ? target.alkalinity / c : 0)) / den
    : final * baseOnlyGh
  const addedGh = target.gh * final - g0 * baseExact
  const ca = needsGh && f > 0 ? f * addedGh / a : 0
  const mg = needsGh && f < 1 ? (1 - f) * addedGh / b : 0
  const buffer = positive(c) ? (target.alkalinity * final - k0 * baseExact) / c : 0
  if (ca < -1e-9 || mg < -1e-9 || buffer < -1e-9) return { ok: false, reason: 'unreachable' }
  if (ca + mg + buffer > final + 1e-9 || baseExact < 0) return { ok: false, reason: 'insufficient-concentration' }
  const round = (v: number) => Number((Math.round(Math.max(0, v) / step) * step).toPrecision(15))
  const doses = { ca: round(ca), mg: round(mg), buffer: round(buffer) }
  // Rounding each dose up can overfill the final amount; never hand back a mixture that exceeds it.
  if (doses.ca + doses.mg + doses.buffer > final) return { ok: false, reason: 'rounding-overflow' }
  const blend = mixWater(final, base, [
    { ml: doses.ca, stock: { gh: a, alkalinity: 0 } },
    { ml: doses.mg, stock: { gh: b, alkalinity: 0 } },
    { ml: doses.buffer, stock: { gh: 0, alkalinity: c } },
  ])
  return {
    ok: true, unit, doses, baseTopUp: blend.baseMl,
    actual: { gh: blend.final.gh ?? 0, alkalinity: blend.final.alkalinity ?? 0 },
    exact: { ca, mg, buffer, base: baseExact },
  }
}

/** Plain-language explanation for a refused plan; never a negative dose or a fake success. */
export function dosePlanReasonText(reason: DosePlanReason, unit: DoseUnit): string {
  const amount = unit === 'mass' ? 'массы' : 'объёма'
  switch (reason) {
    case 'unknown-base': return 'Состав основы неизвестен. Выбери «Дистиллят» или укажи GH и щёлочность основы — иначе итог посчитать нельзя.'
    case 'missing-bottle': return 'Не выбрана нужная бутылка: для жёсткости — кальций и/или магний, для щёлочности — буфер.'
    case 'unreachable': return 'Из этой основы цель не получить добавлением концентратов: минералы не убирают то, что уже есть в основе.'
    case 'insufficient-concentration': return 'Концентраты слишком слабые: нужная доза больше итогового ' + amount + '. Возьми более крепкий концентрат или меньшую цель.'
    case 'rounding-overflow': return 'После округления до шага дозы не помещаются в итоговый ' + amount + '. Уменьши шаг или увеличь итог.'
    default: return 'Проверь числа: итог, цель и шаг должны быть больше нуля.'
  }
}
