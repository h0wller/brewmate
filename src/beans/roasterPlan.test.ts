import { describe, expect, it } from 'vitest'
import type { Recipe } from '../types'
import { confirmedRoasterSource, makeRoasterSource, readRoasterUrl, selectRoasterPlan } from './roasterPlan'
import { sanitizeData } from '../sync/merge'
import type { SameLotContext } from './sameLotPlan'

const input: Recipe = { id: 'r1', title: 'План обжарщика', method: 'v60', doseG: 15, waterG: 245, tempC: 92,
  steps: [{ duration: 45, pourTo: 40 }, { duration: 90, pourTo: 245 }], beanId: 'lot-a',
  beanRoastDate: '2026-12-01', createdAt: 1 }
const context: SameLotContext = { beanId: 'lot-a', roastDate: '2026-12-01', method: 'v60', doseG: 15 }
const url = 'https://roaster.example/guide/kivu'
const src = (r: Recipe = input) => ({ ...r, roasterSource: makeRoasterSource(r, url) })

describe('roaster attribution is a user-confirmed link for one saved, unmodified plan', () => {
  it('accepts a source only for a complete V60 recipe and an explicit bean ID', () => {
    expect(makeRoasterSource(input, url)?.url).toBe(url)
    expect(makeRoasterSource({ ...input, beanId: undefined }, url)).toBeUndefined()
    expect(makeRoasterSource({ ...input, steps: [] }, url)).toBeUndefined()
    expect(readRoasterUrl('javascript:void(0)')).toBeUndefined()
    expect(readRoasterUrl('http://roaster.example/')).toBeUndefined()
    expect(readRoasterUrl('https://user:pass@roaster.example/')).toBeUndefined()
  })
  it('keeps a link through backup and cosmetic edits, never through a changed plan', () => {
    const saved = src()
    expect(confirmedRoasterSource(sanitizeData({ recipes: [saved] }).recipes[0]!)?.url).toBe(url)
    expect(confirmedRoasterSource({ ...saved, title: 'Надпись', favorite: true })?.url).toBe(url)
    expect(confirmedRoasterSource({ ...saved, beanId: 'another' })).toBeUndefined()
    expect(confirmedRoasterSource({ ...saved, tempC: 96 })).toBeUndefined()
    expect(confirmedRoasterSource({ ...saved, steps: [{ duration: 90, pourTo: 245 }] })).toBeUndefined()
  })
  it('selects only the same lot, date, method, dose, water context and usable grinder', () => {
    expect(selectRoasterPlan([src()], context)?.recipe.id).toBe('r1')
    expect(selectRoasterPlan([src()], { ...context, beanId: 'other' })).toBeUndefined()
    expect(selectRoasterPlan([src()], { ...context, doseG: 18 })).toBeUndefined()
    expect(selectRoasterPlan([src()], { ...context, waterTdsBand: 'low' })).toBeUndefined()
    expect(selectRoasterPlan([src()], { ...context, roastDate: '2026-11-30' })).toBeUndefined()
    expect(selectRoasterPlan([src({ ...input, grind: { setting: '23 клика' } })], context)).toBeUndefined()
    expect(selectRoasterPlan([src()], context, { r1: 2 })).toBeUndefined()
    expect(selectRoasterPlan([src(), src()], context)).toBeUndefined()
  })
})
