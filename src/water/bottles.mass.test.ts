import { describe, expect, it } from 'vitest'
import { bottleStock, bottleUnit, describeBottle, bottlesFrom, saveBottles, BOTTLES_KEY } from './bottles'
import { stockFromSaltByMass } from './concentrates'

const mg = { id: 'mg', name: 'Магний', axis: 'gh', basis: 'mass', salt: 'MgSO4-7H2O', massG: 6.15, finalG: 502.6 } as const
const known = { id: 'k', name: 'Буфер', axis: 'alkalinity', basis: 'mass', concentrationMgKg: 5269.7 } as const
const volume = { id: 'v', name: 'Кальций мл', axis: 'gh', salt: 'CaCl2-2H2O', massG: 1.469, finalMl: 1000 } as const

describe('mass bottles · g / mg-per-kg, never relabeled as mL / mg-per-L', () => {
  it('derives a mass salt stock in mg/kg', () => {
    expect(bottleUnit(mg)).toBe('mass')
    expect(bottleStock(mg).gh).toBeCloseTo(stockFromSaltByMass('MgSO4-7H2O', 6.15, 502.6).gh, 6)
    expect(bottleStock(mg).alkalinity).toBe(0)
    expect(describeBottle(mg)).toContain('мг/кг')
    expect(describeBottle(mg)).toContain('г раствора')
    expect(describeBottle(mg)).not.toContain('мг/л')
  })
  it('keeps a known mass concentration on its axis, other axis unknown', () => {
    expect(bottleStock(known)).toEqual({ alkalinity: 5269.7 })
  })
  it('a volume bottle stays volume and is the only basis the mL mixer may offer', () => {
    expect(bottleUnit(volume)).toBe('volume')
    const all = bottlesFrom({ waterConcentrates: [mg, known, volume] })
    expect(all.filter(b => bottleUnit(b) === 'volume').map(b => b.id)).toEqual(['v'])
  })
  it('accepts mass bottles from a backup and rejects cross-basis fields', () => {
    expect(bottlesFrom({ waterConcentrates: [mg, known] })).toHaveLength(2)
    expect(() => bottlesFrom({ waterConcentrates: [{ ...mg, finalMl: 502.6 }] })).toThrow()
    expect(() => bottlesFrom({ waterConcentrates: [{ ...known, concentration: 5269.7 }] })).toThrow()
    expect(() => bottlesFrom({ waterConcentrates: [{ ...volume, finalG: 1 }] })).toThrow()
  })
})

it('rejects impossible aqueous mass before writing or reading an imported bottle', () => {
  const valid = { ...mg, massG: 1, finalG: 1000 }
  let raw = JSON.stringify([valid])
  const storage = { getItem: (key: string) => key === BOTTLES_KEY ? raw : null,
    setItem: (key: string, value: string) => { if (key === BOTTLES_KEY) raw = value } }
  const before = raw
  for (const massG of [1000, 1001, 0, NaN, -1]) {
    const invalid = { ...valid, massG }
    expect(() => bottlesFrom({ waterConcentrates: [invalid] })).toThrow()
    expect(() => saveBottles([valid], [invalid], storage)).toThrow()
    expect(raw).toBe(before)
  }
  expect(bottlesFrom({ waterConcentrates: [valid] })).toEqual([valid])
})
