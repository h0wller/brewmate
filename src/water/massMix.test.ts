import { describe, expect, it } from 'vitest'
import { stockFromSaltByMass } from './concentrates'
import { massMixRecipe, massMixComposition, type MassMixRecipe } from './massMix'

const mix: MassMixRecipe = {
  unit: 'mass', finalG: 1000, base: { gh: 0, alkalinity: 0 },
  parts: [
    { name: 'Кальций', axis: 'gh', concentrationMgKg: stockFromSaltByMass('CaCl2-2H2O', 3.7, 501.2).gh, g: 4.0 },
    { name: 'Магний', axis: 'gh', concentrationMgKg: stockFromSaltByMass('MgSO4-7H2O', 6.15, 502.6).gh, g: 8.1 },
    { name: 'Буфер', axis: 'alkalinity', concentrationMgKg: stockFromSaltByMass('NaHCO3', 4.6, 520).alkalinity, g: 4.7 },
  ],
}

describe('massMix · honest g / mg-per-kg snapshot', () => {
  it('keeps gram fields and never mL/mg/L fields', () => {
    const r = massMixRecipe(mix)!
    expect(r.unit).toBe('mass')
    expect(r.finalG).toBe(1000)
    expect(r.parts[0]).toEqual({ name: 'Кальций', axis: 'gh', concentrationMgKg: expect.any(Number), g: 4.0 })
    expect(r).not.toHaveProperty('finalMl')
    expect(r.parts[0]).not.toHaveProperty('ml')
    expect(r.parts[0]).not.toHaveProperty('concentration')
  })
  it('recomputes the 1 kg composition from the rounded gram doses', () => {
    const { final, baseMl } = massMixComposition(massMixRecipe(mix)!)
    expect(baseMl).toBeCloseTo(983.2, 5)
    expect(final.gh).toBeCloseTo(60.35, 1)
    expect(final.alkalinity).toBeCloseTo(24.77, 1)
  })
  it('keeps an unknown base axis absent, never zero', () => {
    const r = massMixRecipe({ ...mix, base: { gh: 0 } })!
    expect(r.base).toEqual({ gh: 0 })
    expect(massMixComposition(r).final.alkalinity).toBeUndefined()
  })
  it('rejects a volume instruction and damaged mass data before saving', () => {
    expect(() => massMixRecipe({ unit: 'volume', finalMl: 1000, base: {}, parts: [] })).toThrow()
    expect(() => massMixRecipe({ ...mix, finalG: 0 })).toThrow()
    expect(() => massMixRecipe({ ...mix, parts: [{ ...mix.parts[0], g: 0 }] })).toThrow()
    expect(() => massMixRecipe({ ...mix, parts: [{ ...mix.parts[0], concentrationMgKg: -1 }] })).toThrow()
    expect(() => massMixRecipe({ ...mix, finalG: 5 })).toThrow()
    expect(() => massMixRecipe({ ...mix, base: { gh: '0' } })).toThrow()
    expect(massMixRecipe(undefined)).toBeUndefined()
  })
})
