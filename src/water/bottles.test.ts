import { describe, expect, it } from 'vitest'
import {
  BOTTLES_KEY, bottleConcentration, bottleStock, bottlesFrom, loadBottles,
  mergeBottles, saveBottles, type ConcentrateBottle,
} from './bottles'
import { mixWater } from './concentrates'

const caBottle: ConcentrateBottle = {
  id: 'ca-1', name: 'Кальций, партия 1', axis: 'gh',
  salt: 'CaCl2-2H2O', massG: 1.469, finalMl: 1000, preparedOn: '2026-12-20',
}
const knownBuffer: ConcentrateBottle = {
  id: 'buf-1', name: 'Буфер с этикетки', axis: 'alkalinity', concentration: 1000, source: 'этикетка',
}

function fakeStorage(initial?: string) {
  const data = new Map<string, string>(initial === undefined ? [] : [[BOTTLES_KEY, initial]])
  return {
    storage: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => { data.set(key, value) },
    },
    data,
  }
}

describe('saved concentrate bottles', () => {
  it('loads an empty list when nothing is stored and round-trips both variants', () => {
    const { storage, data } = fakeStorage()
    expect(loadBottles(storage)).toEqual([])
    saveBottles([], [caBottle, knownBuffer], storage)
    expect(loadBottles(storage)).toEqual([caBottle, knownBuffer])
    expect(JSON.parse(data.get(BOTTLES_KEY)!)).toHaveLength(2)
  })

  it('refuses to overwrite a list changed in another tab', () => {
    const { storage, data } = fakeStorage()
    const before = data.get(BOTTLES_KEY)
    data.set(BOTTLES_KEY, JSON.stringify([knownBuffer]))
    expect(() => saveBottles([], [caBottle], storage)).toThrow(/изменились/)
    expect(data.get(BOTTLES_KEY)).toBe(JSON.stringify([knownBuffer]))
    expect(before).toBeUndefined()
  })

  it.each([
    ['both salt and known concentration', { ...caBottle, concentration: 5 }],
    ['neither source', { id: 'x', name: 'X', axis: 'gh' }],
    ['unknown salt without hydrate', { ...caBottle, salt: 'MgSO4' }],
    ['salt on the wrong axis', { ...caBottle, salt: 'NaHCO3', massG: 1.679 }],
    ['zero mass', { ...caBottle, massG: 0 }],
    ['negative volume', { ...caBottle, finalMl: -1000 }],
    ['NaN concentration', { ...knownBuffer, concentration: NaN }],
    ['string instead of a number', { ...knownBuffer, concentration: '1000' }],
    ['null instead of a number', { ...knownBuffer, concentration: null }],
    ['zero purity', { ...caBottle, purity: 0 }],
    ['purity above one', { ...caBottle, purity: 1.01 }],
    ['empty name', { ...caBottle, name: ' ' }],
    ['unknown axis', { ...caBottle, axis: 'tds' }],
  ])('rejects %s instead of turning it into zero or a guess', (_label, bottle) => {
    const { storage, data } = fakeStorage()
    expect(() => saveBottles([], [bottle] as ConcentrateBottle[], storage)).toThrow()
    expect(data.has(BOTTLES_KEY)).toBe(false)
  })

  it('rejects duplicate ids', () => {
    const { storage } = fakeStorage()
    expect(() => saveBottles([], [caBottle, { ...knownBuffer, id: caBottle.id }], storage)).toThrow()
  })

  it('derives a salt bottle concentration exactly like a manual stock entry', () => {
    expect(bottleConcentration(caBottle)).toBeCloseTo(1000.12, 1)
    expect(bottleStock(caBottle).alkalinity).toBe(0)
    const viaBottle = mixWater(1000, { gh: 0, alkalinity: 0 }, [
      { ml: 20, stock: bottleStock(caBottle) },
    ])
    const manual = mixWater(1000, { gh: 0, alkalinity: 0 }, [
      { ml: 20, stock: { gh: 1000, alkalinity: 0 } },
    ])
    expect(viaBottle.added.gh).toBeCloseTo(manual.added.gh as number, 1)
  })

  it('keeps the other axis unknown for a known-concentration bottle', () => {
    expect(bottleStock(knownBuffer)).toEqual({ alkalinity: 1000 })
    expect(bottleStock(knownBuffer).gh).toBeUndefined()
    const mix = mixWater(1000, {}, [{ ml: 25, stock: bottleStock(knownBuffer) }])
    expect(mix.added.alkalinity).toBe(25)
    expect(mix.final.alkalinity).toBeUndefined()
  })

  it('reads old backups without the key as an empty list and merges append-only by id', () => {
    expect(bottlesFrom({})).toEqual([])
    expect(bottlesFrom({ waterProfiles: [] })).toEqual([])
    expect(bottlesFrom({ waterConcentrates: [knownBuffer] })).toEqual([knownBuffer])
    expect(() => bottlesFrom({ waterConcentrates: [{ ...knownBuffer, concentration: 0 }] })).toThrow()
    const renamed = { ...knownBuffer, name: 'Другое имя' }
    expect(mergeBottles([knownBuffer], [renamed, caBottle])).toEqual([knownBuffer, caBottle])
    expect(mergeBottles([knownBuffer], [knownBuffer])).toEqual([knownBuffer])
  })
})
