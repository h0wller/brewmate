import {methodSteps} from './engine'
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

describe('named-water Moccamaster saved plan',()=>{
  const water={name:'Моя вода',gh:60,alkalinity:30,tds:100}
  const grinder={id:'timemore-c3-esp',label:'Своя',profileId:'11111111-1111-4111-8111-111111111111'}
  const raw:BrewLog={...cup,recipeId:'machine-plan',method:'moccamaster',doseG:55,waterG:950,tempC:93,steps:methodSteps('moccamaster',55,950,{bloom:0,moccamasterMode:'standard'}),waterPlan:water,waterSnapshot:water,grind:{size:'medium',setting:'24 клика',grinder},startedAt:1,createdAt:300001,durationS:300}
  const log={...raw,provenance:createBrewLogProvenance(raw,raw.createdAt)}
  const ctx={...context,method:'moccamaster',doseG:55,waterPlan:water,grinder,moccamasterMode:'standard' as const}
  it('uses the exact explicitly successful plan instead of regenerating recipe parameters',()=>{
    expect(selectSameLotPlan([log],ctx,()=> 'Повторить')?.plan).toMatchObject({doseG:55,waterG:950,tempC:93,steps:log.steps,grind:log.grind,waterPlan:water})
  })
  it.each(['примерно 24 клика','24–25 клика','???','не знаю','24 мкм','-10 кликов'])('refuses an ambiguous or incompatible Moccamaster setting %s', setting => {
    const invalid = {...log, grind:{...log.grind, setting}}
    expect(selectSameLotPlan([invalid],ctx,()=> 'Повторить')).toBeUndefined()
    expect(selectOtherDoseLotPlan([invalid],{...ctx,doseG:60},()=> 'Повторить')).toBeUndefined()
  })
  it('keeps exact manual Drogheria divisions without inventing a factory scale',()=>{
    const personal={id:'eureka-drogheria',label:'Моя Drogheria',profileId:'11111111-1111-4111-8111-111111111111'}
    for(const setting of ['6.1','6,1 дел.']){
      expect(selectSameLotPlan([{...log,grind:{grinder:personal,setting}}],{...ctx,grinder:personal},()=> 'Повторить')?.plan.grind?.setting).toBe(setting)
    }
    expect(selectSameLotPlan([{...log,grind:{grinder:personal,setting:'6.1 мкм'}}],{...ctx,grinder:personal},()=> 'Повторить')).toBeUndefined()
  })
  it('can repeat the recorded manual-prewet plan only in the same explicitly selected mode',()=>{
    const steps=methodSteps('moccamaster',55,950,{bloom:35,moccamasterMode:'manual-prewet'})
    const manual={...log,steps}
    expect(selectSameLotPlan([manual],{...ctx,moccamasterMode:'manual-prewet'},()=> 'Повторить')?.plan.steps).toEqual(steps.map(({duration,pourTo,note})=>({duration,pourTo,note})))
    expect(selectSameLotPlan([manual],ctx,()=> 'Повторить')).toBeUndefined()
  })
  it('refuses missing, changed, opaque water, other grinder/mode/dose, unknown or ambiguous steps, and negative verdict',()=>{
    const manual={...log,steps:methodSteps('moccamaster',55,950,{bloom:35,moccamasterMode:'manual-prewet'})}
    for(const invalid of [{...log,provenance:undefined},{...log,waterSnapshot:undefined},{...log,waterSnapshot:{...water,gh:70}},{...log,waterPlan:undefined},{...log,waterPlan:{...water,future:1}},{...log,waterTrialTarget:water},{...log,grind:undefined},{...log,grind:{...log.grind,future:1}},{...log,grind:{...log.grind,setting:'≈ 24 клика'}},manual,{...log,steps:[{duration:300,pourTo:950}]},{...log,doseG:50}]) expect(selectSameLotPlan([invalid],ctx,()=> 'Повторить')).toBeUndefined()
    for(const invalid of [{...ctx,waterPlan:undefined},{...ctx,grinder:undefined},{...ctx,moccamasterMode:undefined},{...ctx,moccamasterMode:'manual-prewet' as const},{...ctx,doseG:50}]) expect(selectSameLotPlan([log],invalid,()=> 'Повторить')).toBeUndefined()
    expect(selectSameLotPlan([log],ctx,()=> 'Не повторять')).toBeUndefined()
  })
})
