/** All concentrations in mg/L. GH and alkalinity are expressed as CaCO3 equivalents.
 * This is a conservative mass balance, not a solubility, conductivity, or safety model.
 */
export type WaterAxes = Readonly<{ gh?: number; alkalinity?: number }>
export type StockDose = Readonly<{ ml: number; stock: WaterAxes }>
type Ion = 'ca' | 'mg' | 'na' | 'k' | 'cl' | 'so4' | 'hco3'

const ions = ['ca', 'mg', 'na', 'k', 'cl', 'so4', 'hco3'] as const
const salts = {
  'CaCl2-2H2O': { molarMass: 147.01, ionMass: { ca: 40.078, cl: 2 * 35.45 }, gh: 1, alkalinity: 0 },
  'MgSO4-7H2O': { molarMass: 246.48, ionMass: { mg: 24.305, so4: 96.06 }, gh: 1, alkalinity: 0 },
  NaHCO3: { molarMass: 84.007, ionMass: { na: 22.990, hco3: 61.016 }, gh: 0, alkalinity: .5 },
  KHCO3: { molarMass: 100.115, ionMass: { k: 39.0983, hco3: 61.016 }, gh: 0, alkalinity: .5 },
} satisfies Record<string, { molarMass: number; ionMass: Partial<Record<Ion, number>>; gh: number; alkalinity: number }>
export type ConcentrateSalt = keyof typeof salts

/** The single axis a salt can contribute to: Ca/Mg salts only GH, bicarbonate salts only alkalinity. */
export function saltAxis(salt: ConcentrateSalt): 'gh' | 'alkalinity' {
  return salts[salt].gh === 1 ? 'gh' : 'alkalinity'
}

export const concentrateSalts = Object.keys(salts) as ConcentrateSalt[]

const CALCIUM_CARBONATE_MOLAR_MASS = 100.0869 // g/mol; HCO3− gives one equivalent per mole.

function nonNegative(value: number, error: string): number {
  if (!Number.isFinite(value) || value < 0) throw new RangeError(error)
  return value
}

function positive(value: number, error: string): number {
  if (!Number.isFinite(value) || value <= 0) throw new RangeError(error)
  return value
}

/** Use the exact food-grade salt form and the stock's finished volume.
 * An omitted purity is a nominal calculation, not a claim about a measured stock.
 */
export function stockFromSalt(salt: ConcentrateSalt, massG: number, finalMl: number, purity = 1) {
  if (!Object.hasOwn(salts, salt)) throw new RangeError('salt')
  const known = salts[salt]
  positive(massG, 'salt-mass')
  positive(finalMl, 'stock-volume')
  if (!(purity > 0 && purity <= 1)) throw new RangeError('purity')
  const molesPerLitre = positive((massG / known.molarMass) * purity / (finalMl / 1000), 'concentration')
  const equivalent = positive(molesPerLitre * CALCIUM_CARBONATE_MOLAR_MASS * 1000, 'concentration')
  const ionMass: Partial<Record<Ion, number>> = known.ionMass
  return {
    gh: equivalent * known.gh,
    alkalinity: equivalent * known.alkalinity,
    ions: Object.fromEntries(ions.map(ion => [ion, molesPerLitre * (ionMass[ion] ?? 0) * 1000])) as Record<Ion, number>,
  }
}

/** Mass-basis stock: grams of salt per grams of finished solution; result in mg/kg as CaCO3.
 * Numerically identical to stockFromSalt, but the unit is kg, not L. Never read mg/kg as mg/L without a measured density.
 */
export function stockFromSaltByMass(salt: ConcentrateSalt, massG: number, finalG: number, purity = 1) {
  positive(massG, 'salt-mass')
  positive(finalG, 'stock-mass')
  // An aqueous solution must contain more mass than the added dry salt.
  // This is a mass-conservation guard, not a solubility or purity model.
  if (massG >= finalG) throw new RangeError('stock-mass')
  return stockFromSalt(salt, massG, finalG, purity)
}

function diluted(value: number | undefined, fraction: number): number | undefined {
  if (value !== undefined) nonNegative(value, 'concentration')
  return fraction === 0 ? 0 : value === undefined ? undefined : value * fraction
}

function total(parts: (number | undefined)[]): number | undefined {
  let sum = 0
  let unknown = false
  for (const part of parts) {
    if (part === undefined) unknown = true
    else sum += part
  }
  return unknown ? undefined : nonNegative(sum, 'concentration')
}

export function mixWater(finalMl: number, base: WaterAxes, doses: readonly StockDose[]) {
  positive(finalMl, 'final-volume')
  const stockMl = doses.reduce((n, d) => n + nonNegative(d.ml, 'dose'), 0)
  const baseMl = finalMl - stockMl
  if (baseMl < 0) throw new RangeError('dose-exceeds-volume')

  const added = {
    gh: total(doses.map(d => diluted(d.stock.gh, d.ml / finalMl))),
    alkalinity: total(doses.map(d => diluted(d.stock.alkalinity, d.ml / finalMl))),
  }
  return {
    baseMl,
    added,
    final: {
      gh: total([diluted(base.gh, baseMl / finalMl), added.gh]),
      alkalinity: total([diluted(base.alkalinity, baseMl / finalMl), added.alkalinity]),
    },
  }
}

export function planBufferDose({ finalMl, base, fixed, buffer, targetAlkalinity, stepMl }: {
  finalMl: number
  base: WaterAxes
  fixed: readonly StockDose[]
  buffer: WaterAxes
  targetAlkalinity: number
  stepMl: number
}) {
  positive(stepMl, 'dose-step')
  nonNegative(targetAlkalinity, 'target')
  if (buffer.gh !== 0 || buffer.alkalinity === undefined || buffer.alkalinity <= 0 || !Number.isFinite(buffer.alkalinity)) {
    throw new RangeError('buffer-not-isolated')
  }
  const before = mixWater(finalMl, base, fixed)
  const start = before.final.alkalinity
  if (start === undefined || base.alkalinity === undefined) throw new RangeError('alkalinity-unknown')
  const slope = (buffer.alkalinity - base.alkalinity) / finalMl
  const requestedMl = targetAlkalinity === start ? 0 : (targetAlkalinity - start) / slope
  if (!Number.isFinite(requestedMl) || requestedMl < 0 || requestedMl > before.baseMl) {
    throw new RangeError('target-unreachable')
  }
  const steps = Math.min(Math.round(requestedMl / stepMl), Math.floor(before.baseMl / stepMl))
  const ml = nonNegative(steps * stepMl, 'dose')
  return { ml, blend: mixWater(finalMl, base, [...fixed, { ml, stock: buffer }]) }
}
