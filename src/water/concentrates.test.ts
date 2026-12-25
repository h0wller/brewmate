import { describe, expect, it } from 'vitest'
import { mixWater, planBufferDose, stockFromSalt, stockFromSaltByMass } from './concentrates'

const calcium = stockFromSalt('CaCl2-2H2O', 1.469, 1000)
const magnesium = stockFromSalt('MgSO4-7H2O', 2.463, 1000)
const buffer = stockFromSalt('NaHCO3', 1.679, 1000)
const minerals = [{ ml: 20, stock: calcium }, { ml: 40, stock: magnesium }]
const zero = { gh: 0, alkalinity: 0 }

describe('nominal concentrate composition', () => {
  it('distinguishes mg/L of ions from mg/L as CaCO3', () => {
    expect(calcium.gh).toBeCloseTo(1000, 0)
    expect(calcium.ions.ca).toBeCloseTo(400.83, 0)
    expect(calcium.alkalinity).toBe(0)
    expect(magnesium.gh).toBeCloseTo(1000, 0)
    expect(magnesium.ions.mg).toBeCloseTo(243.09, 0)
    expect(buffer.gh).toBe(0)
    expect(buffer.alkalinity).toBeCloseTo(1000, 0)
    expect(buffer.ions.na).toBeCloseTo(459.5, 0)
    expect(buffer.ions.hco3).toBeCloseTo(1219.5, 0)
  })

  it('accounts for the finished stock volume and declared purity', () => {
    const nominal = stockFromSalt('KHCO3', 2.001, 1000)
    expect(nominal.alkalinity).toBeCloseTo(1000, 0)
    expect(stockFromSalt('KHCO3', 2.001, 500, .95).alkalinity).toBeCloseTo(nominal.alkalinity * 1.9, 6)
    expect(nominal.ions.k).toBeGreaterThan(0)
    expect(nominal.ions.na).toBe(0)
  })

  it('rejects unknown hydrates, invalid units and assay', () => {
    expect(() => stockFromSalt('MgSO4' as never, 2.463, 1000)).toThrow('salt')
    expect(() => stockFromSalt('NaHCO3', 1.679, 0)).toThrow('stock-volume')
    expect(() => stockFromSalt('NaHCO3', -1, 1000)).toThrow('salt-mass')
    expect(() => stockFromSalt('NaHCO3', 1.679, 1000, 1.01)).toThrow('purity')
  })
})

describe('water mixing', () => {
  it.each([250, 500, 1000])('preserves the calculated composition when scaled to %i mL', finalMl => {
    const scale = finalMl / 1000
    const a = mixWater(finalMl, zero, [...minerals, { ml: 40, stock: buffer }].map(d => ({ ...d, ml: d.ml * scale })))
    const b = mixWater(finalMl, zero, [...minerals, { ml: 25, stock: buffer }].map(d => ({ ...d, ml: d.ml * scale })))
    expect(a.baseMl).toBeCloseTo(900 * scale)
    expect(b.baseMl).toBeCloseTo(915 * scale)
    expect(a.final.gh).toBeCloseTo(60, 1)
    expect(a.final.gh).toBeCloseTo(b.final.gh!, 8)
    expect(a.final.alkalinity).toBeCloseTo(40, 1)
    expect(b.final.alkalinity).toBeCloseTo(25, 1)
    expect(a.final).not.toHaveProperty('tds')
    expect(a.final).not.toHaveProperty('ph')
  })

  it('keeps unknown base composition separate from known additions', () => {
    const result = mixWater(1000, { gh: 0 }, [...minerals, { ml: 40, stock: buffer }])
    expect(result.final.gh).toBeCloseTo(60, 1)
    expect(result.final.alkalinity).toBeUndefined()
    expect(result.added.alkalinity).toBeCloseTo(40, 1)
  })

  it('accepts a measured stock axis without inventing the other axis', () => {
    const result = mixWater(1000, zero, [{ ml: 20, stock: { gh: 1000 } }])
    expect(result.final.gh).toBe(20)
    expect(result.final.alkalinity).toBeUndefined()
  })

  it('accounts for base displacement and does not infer a base contribution if absent', () => {
    const addition = { ml: 100, stock: { gh: 100, alkalinity: 50 } }
    expect(mixWater(1000, { gh: 50, alkalinity: 30 }, [addition]).final).toEqual({ gh: 55, alkalinity: 32 })
    expect(mixWater(100, {}, [addition]).final).toEqual({ gh: 100, alkalinity: 50 })
  })

  it('rejects impossible amounts, while zero dose adds nothing', () => {
    expect(() => mixWater(0, zero, [])).toThrow('final-volume')
    expect(() => mixWater(100, zero, [{ ml: 101, stock: calcium }])).toThrow('dose-exceeds-volume')
    expect(() => mixWater(100, zero, [{ ml: Number.NaN, stock: calcium }])).toThrow('dose')
    expect(() => mixWater(100, { gh: Infinity }, [])).toThrow('concentration')
    expect(mixWater(100, zero, [{ ml: 0, stock: {} }]).final).toEqual(zero)
  })
})

describe('a new buffer dose', () => {
  it('targets alkalinity without changing the existing Ca and Mg doses', () => {
    const result = planBufferDose({ finalMl: 1000, base: zero, fixed: minerals, buffer, targetAlkalinity: 25, stepMl: 1 })
    expect(result.ml).toBe(25)
    expect(result.blend.baseMl).toBe(915)
    expect(result.blend.final.gh).toBeCloseTo(60, 1)
    expect(result.blend.final.alkalinity).toBeCloseTo(25, 1)
  })

  it('reports the achievable rounded result, including GH drift with mineralized base water', () => {
    const base = { gh: 80, alkalinity: 20 }
    const result = planBufferDose({ finalMl: 1000, base, fixed: [], buffer, targetAlkalinity: 43.5, stepMl: 5 })
    expect(result.ml).toBe(25)
    expect(result.blend.final.alkalinity).toBeCloseTo(44.5, 1)
    expect(result.blend.final.gh).toBe(78)
  })

  it('does not round a dose past the remaining volume', () => {
    const result = planBufferDose({ finalMl: 100, base: zero,
      fixed: [{ ml: 96, stock: zero }], buffer: { gh: 0, alkalinity: 1000 }, targetAlkalinity: 39, stepMl: 3 })
    expect(result.ml).toBe(3)
    expect(result.blend.baseMl).toBe(1)
    expect(result.blend.final.alkalinity).toBe(30)
  })

  it('refuses unknown, non-buffer or impossible targets', () => {
    const request = { finalMl: 1000, base: { gh: 0, alkalinity: 40 }, fixed: [], buffer, targetAlkalinity: 20, stepMl: 1 }
    expect(() => planBufferDose(request)).toThrow('target-unreachable')
    expect(() => planBufferDose({ ...request, base: {} })).toThrow('alkalinity-unknown')
    expect(() => planBufferDose({ ...request, buffer: calcium })).toThrow('buffer-not-isolated')
    expect(() => planBufferDose({ ...request, targetAlkalinity: 2000 })).toThrow('target-unreachable')
    expect(() => planBufferDose({ ...request, stepMl: 0 })).toThrow('dose-step')
  })
})

describe('scientific unit witnesses (synthetic 1g per final L or kg)', () => {
  it('hydrates, calcium-specific hardness and total GH are not confused', () => {
    const mg = stockFromSalt('MgSO4-7H2O', 1, 1000)
    const ca = stockFromSaltByMass('CaCl2-2H2O', 1, 1000)
    const alk = stockFromSalt('NaHCO3', 1, 1000)
    // USGS conversion factors, rounded independently of implementation.
    expect(mg.gh).toBeCloseTo(mg.ions.mg * 4.118, 1)
    expect(mg.ions.ca).toBe(0) // Mg hardness does not become calcium hardness
    expect(ca.gh).toBeCloseTo(ca.ions.ca * 2.497, 0) // published factor is rounded
    expect(ca.ions.mg).toBe(0)
    expect(alk.alkalinity).toBeCloseTo(595.7, 1)
    expect(alk.gh).toBe(0)
    expect(mg.gh).toBeCloseTo(406.06, 1)
    expect(ca.gh).toBeCloseTo(680.82, 1)
  })
  it('requires dry salt to be strictly less than finished aqueous mass', () => {
    for (const mass of [10, 11]) expect(() => stockFromSaltByMass('CaCl2-2H2O', mass, 10)).toThrow('stock-mass')
    for (const mass of [0, NaN, -1]) expect(() => stockFromSaltByMass('CaCl2-2H2O', mass, 10)).toThrow()
    for (const final of [0, NaN, -1]) expect(() => stockFromSaltByMass('CaCl2-2H2O', 1, final)).toThrow()
    // Strict arithmetic boundary, not a claim of solubility.
    expect(stockFromSaltByMass('CaCl2-2H2O', 9.999, 10).gh).toBeGreaterThan(0)
    // A volume in mL is not a mass in g; do not impose a fictitious density.
    expect(stockFromSalt('CaCl2-2H2O', 11, 10).gh).toBeGreaterThan(0)
  })
})
