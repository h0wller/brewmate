import { mixWater, type WaterAxes } from './concentrates'

/** Honest mass instruction: grams of stock per grams of final water; concentrations in mg/kg as CaCO3.
 * Distinct from the volume MixRecipe (mL / mg/L). Mass numbers are never stored in mL/mg/L fields. */
export type MassMixPart = { name: string; axis: 'gh' | 'alkalinity'; concentrationMgKg: number; g: number }
export type MassMixRecipe = { unit: 'mass'; finalG: number; base: WaterAxes; parts: MassMixPart[] }

const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0
const nonNegative = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0

/** A saved mass mix is absent (older/volume profile) or complete; partial data is rejected, never zero-filled. */
export function massMixRecipe(value: unknown): MassMixRecipe | undefined {
  if (value === undefined) return
  const fail = (): never => { throw new Error('Проверь данные профилей воды. Список не изменён.') }
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail()
  const row = value as Record<string, unknown>
  if (row.unit !== 'mass') fail()
  const finalG = positive(row.finalG) ? row.finalG : fail()
  const base = row.base && typeof row.base === 'object' && !Array.isArray(row.base)
    ? row.base as Record<string, unknown> : fail()
  for (const axis of ['gh', 'alkalinity'] as const) if (base[axis] !== undefined && !nonNegative(base[axis])) fail()
  const rawParts: unknown[] = Array.isArray(row.parts) && row.parts.length ? row.parts : fail()
  for (const part of rawParts) {
    if (!part || typeof part !== 'object' || Array.isArray(part)) fail()
    const p = part as Record<string, unknown>
    if (typeof p.name !== 'string' || !p.name.trim() || (p.axis !== 'gh' && p.axis !== 'alkalinity') ||
        !nonNegative(p.concentrationMgKg) || !positive(p.g)) fail()
  }
  const parts = rawParts as MassMixPart[]
  const totalG = parts.reduce((sum, part) => sum + part.g, 0)
  if (!Number.isFinite(totalG) || totalG > finalG) fail()
  return {
    unit: 'mass', finalG,
    base: {
      ...(base.gh !== undefined ? { gh: base.gh as number } : {}),
      ...(base.alkalinity !== undefined ? { alkalinity: base.alkalinity as number } : {}),
    },
    parts: parts.map(({ name, axis, concentrationMgKg, g }) => ({ name, axis, concentrationMgKg, g })),
  }
}

/** Same conservative balance as mixWater, read from the honest gram / mg-per-kg fields. */
export function massMixComposition(mix: MassMixRecipe) {
  return mixWater(mix.finalG, mix.base, mix.parts.map(({ g, axis, concentrationMgKg }) => ({
    ml: g, stock: { gh: 0, alkalinity: 0, [axis]: concentrationMgKg },
  })))
}
