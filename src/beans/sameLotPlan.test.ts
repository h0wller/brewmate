import { describe, expect, it } from 'vitest'
import type { BrewLog } from '../types'
import { createBrewLogProvenance, updateBrewLogWithProvenance } from '../brewlog/provenance'
import { selectSameLotPlan, selectOtherDoseLotPlan, type SameLotContext } from './sameLotPlan'

const context: SameLotContext = { beanId: 'lot-a', roastDate: '2026-12-01', method: 'v60', doseG: 15 }
const cup: BrewLog = {
  id: 'early', beanId: 'lot-a', beanName: 'Киву', beanRoastDate: '2026-12-01', method: 'v60',
  title: 'Утро', doseG: 15, waterG: 242, tempC: 92, steps: [{ duration: 45, pourTo: 40 }, { duration: 90, pourTo: 242 }],
  createdAt: 1000, startedAt: 100, durationS: 135,
}
const marked = (log: BrewLog = cup) => updateBrewLogWithProvenance(
  { ...log, provenance: createBrewLogProvenance(log, log.createdAt) },
  { rating: 5, taste: 'balanced' }, log.createdAt + 1,
)

describe('exact lot recipe selector', () => {
  it('prefers explicit repeat and preserves dose, temperature and steps exactly', () => {
    const pick = selectSameLotPlan([marked({ ...cup, id: 'newer', startedAt: 900 }), cup], context,
      log => log.id === cup.id ? 'Повторить' : null)
    expect(pick).toMatchObject({ log: { id: cup.id }, evidence: 'repeat', plan: {
      doseG: 15, waterG: 242, tempC: 92, steps: cup.steps,
    } })
  })
  it('rejects matching names, missing IDs, another roast date, dose, method or water and corrupted/duplicate rows', () => {
    for (const notComparable of [
      { ...cup, beanId: 'lot-b' }, { ...cup, beanId: undefined }, { ...cup, beanRoastDate: undefined },
      { ...cup, doseG: 16 }, { ...cup, waterTdsBand: 'low' as const }, { ...cup, method: 'aero' },
      { ...cup, steps: [{ duration: -1, pourTo: 40 }] }, { ...cup, tempC: 0 },
      { ...cup, grind: { setting: '23 клика' } },
    ]) expect(selectSameLotPlan([notComparable], context, () => 'Повторить')).toBeUndefined()
    expect(selectSameLotPlan([cup, { ...cup, beanId: 'duplicate' }], context, () => 'Повторить')).toBeUndefined()
  })
  it('requires both sensory reports and respects explicit negative or uncertain decisions', () => {
    expect(selectSameLotPlan([{ ...cup, rating: 5, taste: 'balanced' }], context, () => null)).toBeUndefined()
    expect(selectSameLotPlan([marked()], context, () => null)?.evidence).toBe('balanced')
    expect(selectSameLotPlan([marked()], context, () => 'Доработать')).toBeUndefined()
    expect(selectSameLotPlan([marked()], context, () => 'Не повторять')).toBeUndefined()
  })
  it('accepts a measured grinder setting only on the same recorded profile', () => {
    const grinder = { id: 'comandante-c40', label: 'Моя C40', profileId: '01234567-1234-4321-8123-456789abcdef' }
    const log = { ...cup, grind: { grinder, setting: '23 клика' } }
    expect(selectSameLotPlan([log], { ...context, grinder }, () => 'Повторить')?.plan.grind?.setting).toBe('23 клика')
    expect(selectSameLotPlan([log], { ...context, grinder: { ...grinder, label: 'Чужая C40' } }, () => 'Повторить')).toBeUndefined()
  })
})

describe('named water and exact Switch repeats', () => {
  const water = { name: '60/30', gh: 60, alkalinity: 30 }
  const grinder = { id: 'timemore-c3-esp', label: 'Моя C3 ESP Pro', profileId: '01234567-1234-4321-8123-456789abcdef' }
  const steps = [{ duration: 150, pourTo: 200, valve: 'closed' as const }, { duration: 70, pourTo: 200, valve: 'open' as const }]
  const sw = { ...cup, method: 'hario-switch', doseG: 12, waterG: 200, steps,
    waterPlan: water, waterSnapshot: water, grind: { grinder, setting: '50 кликов' } }
  const ctx = { ...context, method: 'hario-switch', doseG: 12, grinder, waterPlan: water }
  it('prefers an explicitly marked exact plan, including actual water and valve steps', () => {
    expect(selectSameLotPlan([sw], ctx, () => 'Повторить')?.plan).toMatchObject({
      tempC: 92, doseG: 12, waterG: 200, steps, waterPlan: water, grind: sw.grind,
    })
  })
  it('does not silently substitute another water, unknown water, a different grinder or valve plan', () => {
    for (const log of [
      { ...sw, waterSnapshot: undefined },
      { ...sw, waterPlan: undefined },
      { ...sw, waterSnapshot: { ...water, alkalinity: 25 } },
      { ...sw, grind: { ...sw.grind, grinder: { ...grinder, profileId: '22222222-2222-4222-8222-222222222222' } } },
      { ...sw, steps: steps.map(({ duration, pourTo }) => ({ duration, pourTo })) },
    ]) expect(selectSameLotPlan([log], ctx, () => 'Повторить')).toBeUndefined()
    expect(selectSameLotPlan([sw], ctx, () => 'Доработать')).toBeUndefined()
    expect(selectSameLotPlan([sw], { ...ctx, waterPlan: undefined }, () => 'Повторить')).toBeUndefined()
  })
  it('does not treat a matching legacy TDS category as the selected named water', () => {
    expect(selectSameLotPlan([cup], { ...context, waterPlan: water }, () => 'Повторить')).toBeUndefined()
    expect(selectSameLotPlan([{ ...cup, waterPlan: water, waterSnapshot: water }], { ...context, waterPlan: water }, () => 'Повторить')).toBeDefined()
  })
})

describe('other-dose journal reference only', () => {
  const selected = { ...context, doseG: 18 }
  it('returns original plan unchanged and cannot supply an exact repeat', () => {
    expect(selectSameLotPlan([cup], selected, () => 'Повторить')).toBeUndefined()
    expect(selectOtherDoseLotPlan([cup], selected, () => 'Повторить')?.plan).toMatchObject({
      doseG: 15, waterG: 242, tempC: 92, steps: cup.steps,
    })
    expect(selectOtherDoseLotPlan([cup], context, () => 'Повторить')).toBeUndefined()
  })
  it('does not relax identity, decision, water, grinder, validity or duplicate-ID gates', () => {
    for (const log of [
      { ...cup, beanId: 'other' }, { ...cup, beanRoastDate: '2026-12-02' },
      { ...cup, method: 'hario-switch' }, { ...cup, waterTdsBand: 'low' as const },
      { ...cup, grind: { setting: '24 клика' } }, { ...cup, tempC: 0 },
      { ...cup, doseG: 0 }, { ...cup, doseG: NaN }, { ...cup, steps: [{duration:-1,pourTo:1}] },
    ]) expect(selectOtherDoseLotPlan([log], selected, () => 'Повторить')).toBeUndefined()
    expect(selectOtherDoseLotPlan([cup, {...cup,beanId:'other'}], selected, () => 'Повторить')).toBeUndefined()
    expect(selectOtherDoseLotPlan([cup], selected, () => 'Не повторять')).toBeUndefined()
    expect(selectOtherDoseLotPlan([cup], selected, () => 'Доработать')).toBeUndefined()
  })
})
