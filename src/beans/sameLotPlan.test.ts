import { describe, expect, it } from 'vitest'
import type { BrewLog } from '../types'
import { createBrewLogProvenance, updateBrewLogWithProvenance } from '../brewlog/provenance'
import { selectSameLotPlan, type SameLotContext } from './sameLotPlan'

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
