import { afterEach, describe, expect, it, vi } from 'vitest'
import { canRepeatStoredPlan } from '../storage'
import type { BrewLog } from '../types'
import { repeatWaterContext } from './repeatWater'

const planned = { name: 'План', gh: 0, alkalinity: 25 }
const actual = { name: 'Факт', gh: 35, alkalinity: 12 }
const base: BrewLog = { id: 'cup', title: 'V60', method: 'v60', doseG: 15, waterG: 250, tempC: 93,
  steps: [{ duration: 180, pourTo: 250 }], startedAt: 1, durationS: 180, createdAt: 180001 }

describe('recorded water for an explicit repeated plan', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('refuses a stale raw water witness even when its known projection did not change', () => {
    for (const method of ['v60', 'hario-switch', 'moccamaster']) {
      const opaque = { ...actual, future: { schema: 2, value: 'original' } }
      const displayed = { ...base, method, waterPlan: planned, waterSnapshot: opaque }
      let raw = JSON.stringify([displayed])
      vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'brewmate.logs.v1' ? raw : null })
      expect(canRepeatStoredPlan(displayed)).toBe(true)
      raw=JSON.stringify([{...displayed,startedAt:displayed.startedAt+1}])
      expect(canRepeatStoredPlan(displayed)).toBe(false)
      raw = JSON.stringify([{ ...displayed, waterSnapshot: { ...opaque, future: { schema: 2, value: 'changed' } } }])
      expect(canRepeatStoredPlan(displayed)).toBe(false)
      raw = JSON.stringify([{ ...displayed, createdAt: displayed.createdAt + 1 }])
      expect(canRepeatStoredPlan(displayed)).toBe(false)
    }
  })
  it('distinguishes known planned and actual profiles, even on Switch', () => {
    for (const method of ['v60', 'hario-switch']) {
      expect(repeatWaterContext({ ...base, method, waterPlan: planned, waterSnapshot: actual }))
        .toEqual({ kind: 'different', planned, actual, target: false })
    }
  })
  it('uses the explicit trial target rather than silently promoting actual', () => {
    expect(repeatWaterContext({ ...base, waterPlan: { name: 'Изначальный план' }, waterTrialTarget: planned, waterSnapshot: actual }))
      .toEqual({ kind: 'different', planned, actual, target: true })
  })
  it('compares jointly recorded zero vs nonzero, but missing axes stay unknown', () => {
    const plan = { name: 'Один профиль', gh: 0 }
    expect(repeatWaterContext({ ...base, waterPlan: plan, waterSnapshot: { ...plan, gh: 10 } }).kind).toBe('different')
    expect(repeatWaterContext({ ...base, waterPlan: plan, waterSnapshot: { name: plan.name } }).kind).toBe('unconfirmed')
    expect(repeatWaterContext({ ...base, waterPlan: plan, waterSnapshot: { gh: 0, name: plan.name } }).kind).toBe('same')
  })
  it('does not equate lossy projections of unknown or damaged water records', () => {
    const water = { name: 'Один профиль' }
    for (const raw of [{...water, gh: -1}, {...water, future: { schema: 2 }}, {...water, mix: { bad: true }}]) {
      expect(repeatWaterContext({ ...base, waterPlan: water, waterSnapshot: raw as unknown as BrewLog['waterSnapshot'] }).kind).toBe('unconfirmed')
    }
  })
  it('recognizes different complete instructions even with identical recorded readings', () => {
    const water = { name: 'Одна вода', gh: 40, alkalinity: 0 }
    const plan = { ...water, mix: { finalMl: 1000, base: { gh: 0, alkalinity: 0 }, parts: [
      { name: 'Mg', axis: 'gh' as const, concentration: 1000, ml: 40 },
    ] } }
    const actual = { ...water, mix: { ...plan.mix, parts: [{ ...plan.mix.parts[0], concentration: 2000, ml: 20 }] } }
    expect(repeatWaterContext({ ...base, waterPlan: plan, waterSnapshot: actual }).kind).toBe('different')
    expect(repeatWaterContext({ ...base, waterPlan: plan, waterSnapshot: water }).kind).toBe('unconfirmed')
    const twoParts = { ...plan, mix: {...plan.mix, parts:[{...plan.mix.parts[0], ml:20},{...plan.mix.parts[0], name:'Mg 2', ml:20}]} }
    const reversed = { ...twoParts, mix:{...twoParts.mix, parts:[...twoParts.mix.parts].reverse()} }
    expect(repeatWaterContext({ ...base, waterPlan:twoParts, waterSnapshot:reversed }).kind).toBe('same')
  })
  it('distinguishes a missing actual, missing plan and missing both without inventing fields', () => {
    expect(repeatWaterContext({ ...base, waterPlan: planned })).toEqual({ kind: 'planned-only', planned, target: false })
    expect(repeatWaterContext({ ...base, waterTrialTarget: planned })).toEqual({ kind: 'planned-only', planned, target: true })
    expect(repeatWaterContext({ ...base, waterSnapshot: actual })).toEqual({ kind: 'recorded-only', actual, target: false })
    expect(repeatWaterContext(base)).toEqual({ kind: 'none', target: false })
    expect(repeatWaterContext({ ...base, method: 'french', waterPlan: planned, waterSnapshot: actual })).toEqual({kind:'none',target:false})
  })
})

it('repeats only the Moccamaster plan, never an unverified actual or water trial', () => {
  const machine = { ...base, method: 'moccamaster', waterSnapshot: actual, waterTrialTarget: actual }
  expect(repeatWaterContext(machine)).toEqual({ kind: 'none', target: false })
  expect(repeatWaterContext({ ...machine, waterPlan: planned })).toEqual({ kind: 'planned-only', planned, target: false })
})
