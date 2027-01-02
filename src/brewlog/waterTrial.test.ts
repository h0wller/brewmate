import { describe, expect, it } from 'vitest'
import type { BrewLog } from '../types'
import { assessWaterTrial, sameWaterRecord } from './waterTrial'

const first = { name: 'Фильтр', gh: 0 }
const second = { name: 'Смесь', gh: 0 }
const plan = {
  title: 'V60', method: 'v60', doseG: 15, waterG: 250, tempC: 93, beanId: 'bean',
  steps: [{ duration: 180, pourTo: 250 }],
}
const a: BrewLog = { ...plan, id: 'a', createdAt: 1, startedAt: 1, durationS: 180, waterSnapshot: first }
const b: BrewLog = { ...a, id: 'b', waterSnapshot: second, waterTrialTarget: second }

describe('water trial records', () => {
  it('distinguishes zero from absent and compares recorded values, not chemistry', () => {
    expect(sameWaterRecord(first, { gh: 0, name: first.name })).toBe(true)
    expect(sameWaterRecord(first, { name: first.name })).toBe(false)
    expect(assessWaterTrial(a, b)).toBe('different-records')
  })

  it('does not use the target as evidence when one actual selection is absent', () => {
    expect(assessWaterTrial({ ...a, waterSnapshot: undefined }, b)).toBe('missing')
    expect(assessWaterTrial(a, { ...b, waterSnapshot: undefined })).toBe('missing')
  })

  it('distinguishes mismatch, the same recorded water and a second changed plan input', () => {
    expect(assessWaterTrial(a, { ...b, waterSnapshot: first })).toBe('mismatch')
    expect(assessWaterTrial(a, { ...b, waterSnapshot: first, waterTrialTarget: first })).toBe('same-record')
    for (const change of [{ doseG: 16 }, { waterG: 260 }, { tempC: 91 }, { beanId: 'other' }, { steps: [{ duration: 120, pourTo: 250 }] }]) {
      expect(assessWaterTrial(a, { ...b, ...change })).toBe('other-plan')
    }
  })

  it('does not attach a water-trial result to ordinary or non-V60 cups', () => {
    expect(assessWaterTrial(a, { ...b, waterTrialTarget: undefined })).toBeUndefined()
    expect(assessWaterTrial(a, { ...b, method: 'hario-switch' })).toBeUndefined()
  })
})

it('names only a genuinely absent volume-water TDS, not zero or mass profile',async()=>{
 const {missingRecordedVolumeTds}=await import('./waterTrial')
 const water={name:'Контроль',gh:60,alkalinity:30}
 expect(missingRecordedVolumeTds(water)).toBe(true)
 expect(missingRecordedVolumeTds({...water,unit:'volume'})).toBe(true)
 for(const value of [undefined,{name:'Нет данных'},{...water,tds:0},{...water,tds:100},{...water,tds:'unknown'},{...water,unit:'mass',ghMgKg:60,alkalinityMgKg:30},{...water,unit:'invalid'}])expect(missingRecordedVolumeTds(value)).toBe(false)
})
