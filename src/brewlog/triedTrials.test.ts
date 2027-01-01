import { analyzeBrewEvidence } from './brewEvidence'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrewLog, Recipe } from '../types'
import { linkSource, makeTrial, proposeTasteTrial } from './cupDecision'
import { repeatPlanFromLog } from './repeatPlan'
import { createBrewLogProvenance } from './provenance'
import { strengthDoseReview, sweetnessTemperatureReview, temperatureReview } from './temperatureReview'
import { brewObservationKey } from './brewObservation'
import { triedCups } from './triedTrials'

beforeEach(() => {
  const values = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
    removeItem: (key: string) => { values.delete(key) },
  })
})
afterEach(() => vi.unstubAllGlobals())

const grinder = { id: 'comandante-c40', label: 'Моя кухонная', profileId: '11111111-1111-4111-8111-111111111111' }
function recorded(log: BrewLog): BrewLog {
  const row = {...log,recipeId:log.recipeId ?? 'root-'+log.id,startedAt:log.createdAt-log.durationS*1000}
  return {...row,provenance:createBrewLogProvenance(row,row.createdAt)}
}
const base: BrewLog = recorded({
  id: 'a', title: 'V60', method: 'v60', beanId: 'bean', beanRoastDate: '2026-12-01', doseG: 15, waterG: 250, tempC: 93,
  grind: { grinder, setting: '22' }, waterSnapshot: { name: 'Своя', gh: 60, alkalinity: 40, tds: 100 }, waterPlan: { name: 'Своя', gh: 60, alkalinity: 40, tds: 100 },
  steps: [{ duration: 45, pourTo: 45 }, { duration: 60, pourTo: 150 }, { duration: 60, pourTo: 250 }],
  startedAt: 1699999835000, createdAt: 1700000000000, durationS: 165,
})
const sw: BrewLog = recorded({
  ...base, id: 's', method: 'hario-switch',
  steps: [{ duration: 45, pourTo: 45, valve: 'closed' }, { duration: 60, pourTo: 150, valve: 'closed' },
    { duration: 60, pourTo: 250, valve: 'open' }],
})
/** A cup brewed from a one-variable trial of `from`, linked the way the app links it. */
function brewed(from: BrewLog, id: string, value: number, field: 'doseG' | 'waterG' = 'doseG', extra: Partial<BrewLog> = {}) {
  const recipe = makeTrial(repeatPlanFromLog(from)!, value, 'r-' + id, 3, field) as Recipe
  linkSource(recipe.id, from)
  return recorded({ ...from, ...recipe, id, recipeId: recipe.id, title: from.title, createdAt: from.createdAt + 10,
    startedAt: from.startedAt + 10, ...extra } as BrewLog)
}
/** Ids of the cups that match Enso's "less strong" step taken from `from`. */
function match(from: BrewLog, journal: BrewLog[]) {
  const plan = repeatPlanFromLog(from)!
  const proposal = proposeTasteTrial(plan, { liked: [], improve: from.method === 'v60' && from.doseG < 15 ? 'too-weak' : 'too-strong' })
  if (proposal.kind !== 'trial') throw new Error(proposal.kind)
  return triedCups(makeTrial(plan, proposal.value, 'p', 0, proposal.field)!, from, journal).map(cup => cup.id)
}

it('V60: 15 → 14.3 → 15 g is recognised as the cup already brewed', () => {
  const b = brewed(base, 'b', 14.3)
  expect(match(b, [base, b])).toEqual(['a'])
})

it('Switch: the same return survives water and pour rounding', () => {
  // Water 262 → 250 → 262: less water first, then the way back up is not what Enso offers,
  // so compare the projected plan directly.
  const b = brewed(sw, 'b', 238, 'waterG')
  const back = makeTrial(repeatPlanFromLog(b)!, 250, 'p', 0, 'waterG')!
  expect(triedCups(back, b, [sw, b]).map(cup => cup.id)).toEqual(['s'])
})

it('the same dose with another middle pour, step time, valve or note is a different cup', () => {
  for (const [from, patch] of [
    [base, { pourTo: 160 }], [base, { duration: 50 }], [base, { note: 'крутить' }], [sw, { valve: 'open' }],
  ] as const) {
    const b = brewed(from, 'b', 14.3)
    const next = makeTrial(repeatPlanFromLog(b)!, 15, 'p', 0, 'doseG')!
    expect(triedCups(next, b, [from, b]).length).toBe(1)
    const other = { ...from, steps: from.steps.map((step, i) => i === 1 ? { ...step, ...patch } : step) } as BrewLog
    expect(triedCups(next, b, [other, b])).toEqual([])
    localStorage.removeItem('brewmate.trial-source.v1.r-b')
  }
})

it('an unknown value never proves two cups equal', () => {
  for (const patch of [
    { waterSnapshot: undefined }, { grind: undefined }, { grind: { setting: '22' } },
    { grind: { grinder } }, { beanId: undefined }, { beanRoastDate: undefined }, { tempC: 0 },
  ] as Partial<BrewLog>[]) {
    const from = { ...base, ...patch }
    const b = brewed(from, 'b', 14.3)
    const next = makeTrial(repeatPlanFromLog(b)!, 15, 'p', 0, 'doseG')!
    expect(triedCups(next, b, [from, b]), JSON.stringify(patch)).toEqual([])
    localStorage.removeItem('brewmate.trial-source.v1.r-b')
  }
})

it('another lot, water or grind setting is not the same experiment', () => {
  const b = brewed(base, 'b', 14.3)
  for (const patch of [
    { beanRoastDate: '2026-11-01' }, { waterSnapshot: { name: 'Другая' } }, { grind: { grinder, setting: '23' } }, { tempC: 91 },
  ]) expect(match(b, [{ ...base, ...patch }, b]), JSON.stringify(patch)).toEqual([])
})

it('lists every completed match across the series, newest first', () => {
  const b = brewed(base, 'b', 14.3)
  const c = brewed(b, 'c', 15, 'doseG', { createdAt: base.createdAt + 99 })
  const d = brewed(base, 'd', 14.3, 'doseG', { createdAt: base.createdAt + 50 })
  expect(match(b, [base, b, c, d])).toEqual(['c', 'a'])
  expect(match(base, [base, b, c, d])).toEqual(['d', 'b'])
})

it('an unlinked look-alike is another series', () => {
  const b = brewed(base, 'b', 14.3)
  expect(match(b, [{ ...base, id: 'stranger' }, b])).toEqual([])
})

it('duplicate ids and link cycles give no match', () => {
  const b = brewed(base, 'b', 14.3)
  expect(match(b, [base, base, b])).toEqual([])
  expect(match(b, [base, b, b])).toEqual([])
  const x = recorded({ ...base, recipeId: 'loop-x' })
  const y = recorded({ ...base, id: 'y', recipeId: 'loop-y', doseG: 14.3 })
  linkSource('loop-x', y)
  linkSource('loop-y', x)
  expect(match(y, [x, y])).toEqual([])
})

it('does not equate exact same-water dose-only with a different planned dose or target', () => {
  const full = { ...sw, waterG: 383, doseG: 23, steps: [{duration: 120, pourTo: 383, valve: 'closed' as const}, {duration:60,pourTo:383,valve:'open' as const}] }
  const plan = repeatPlanFromLog(full)!
  const next = makeTrial(plan, 21.8, 'preview', 0, 'doseOnlyG')!
  const prior = recorded({ ...full, ...next, id: 'prior', createdAt: full.createdAt + 1000, startedAt: full.startedAt + 1000, recipeId:'prior-r' })
  linkSource('prior-r', full)
  expect(triedCups(next, full, [full, prior])).toEqual([prior])
  const scaled = makeTrial(plan, 21.8, 's', 0, 'doseG')!
  for (const other of [{...prior,doseG:21.9}, {...prior,waterG:382,steps: prior.steps.map(step=>({...step,pourTo:382}))}, {...prior,waterG:scaled.waterG,steps:scaled.steps}])
    expect(triedCups(next, full, [full, other])).toEqual([])
})

it('rejects name-only or damaged water and unknown planned water, even on both sides', () => {
  for (const patch of [{waterPlan:undefined},{waterSnapshot:{name:'Своя'}},{waterSnapshot:{name:'Своя',gh:60,alkalinity:40,mix:{wrong:true}}}] as unknown as Partial<BrewLog>[]) {
    const source={...base,...patch}, child=brewed(source,'b',14.3)
    expect(match(child,[source,child])).toEqual([])
    localStorage.removeItem('brewmate.trial-source.v1.r-b')
  }
})

it('invalid, missing or cross-lot intermediate parent is never a new family root', () => {
  const b=brewed(base,'b',14.3)
  const c=brewed(b,'c',15)
  expect(match(b,[b,c])).toEqual([])
  expect(match(b,[base,b,{...c,reference:{sourceLogId:'missing',sourceRating:5}}])).toEqual(['a'])
  const foreign={...b,beanRoastDate:'2026-10-01'}
  expect(match(foreign,[base,foreign,c])).toEqual([])
})

it('requires known volume TDS, distinguishes zero from absent, and refuses unknown plan provenance',()=>{
  const b=brewed(base,'b',14.3)
  for(const patch of [
    {waterSnapshot:{name:'Своя',gh:60,alkalinity:40}},
    {waterPlan:{name:'Своя',gh:60,alkalinity:40}},
    {provenance:undefined}, {provenance:{version:2}}, {provenance:{version:1,fields:{doseG:{kind:'recipe_snapshot',recipeId:'wrong',capturedAtMs:1}}}}
  ] as unknown as Partial<BrewLog>[]) {
    expect(match(b,[{...base,...patch},b])).toEqual([])
  }
  const both={...base,waterSnapshot:{name:'Своя',gh:0,alkalinity:0,tds:0},waterPlan:{name:'Своя',gh:0,alkalinity:0,tds:0}}
  localStorage.removeItem('brewmate.trial-source.v1.r-b')
  const other=brewed(both,'b',14.3)
  expect(match(other,[both,other])).toEqual(['a'])
  expect(match(other,[{...both,waterSnapshot:{name:'Своя',gh:0,alkalinity:0}},other])).toEqual([])
})
it('legacy reference alone cannot supply an exact historical link',()=>{
  const b=brewed(base,'b',14.3)
  localStorage.removeItem('brewmate.trial-source.v1.r-b')
  expect(match({...b,reference:{sourceLogId:'a',sourceRating:5}},[base,{...b,reference:{sourceLogId:'a',sourceRating:5}}])).toEqual([])
})

it('historical pour matching requires exact retained steps and no extra water target', () => {
  const next=makeTrial(repeatPlanFromLog(base)!,'more','r-pour',456,'pourSteps')!
  expect(linkSource(next.id,base)).toBeTypeOf('function')
  const prior=recorded({...base,...next,id:'pour',recipeId:next.id,createdAt:base.createdAt+1000})
  expect(triedCups(next,base,[base,prior])).toEqual([prior])
  for (const other of [
    {...prior,steps:prior.steps.map((step,i)=>i===1?{...step,futureInstruction:'opaque'}:step)},
    {...prior,waterTrialTarget:prior.waterPlan},
  ]) expect.soft(triedCups(next,base,[base,other]), JSON.stringify(other)).toEqual([])
})

it('historical water experiment remains recognized when the same recorded target is retained', () => {
  const target={name:'Другая вода',gh:70,alkalinity:40,tds:120}
  const next=makeTrial(repeatPlanFromLog(base)!,target,'r-water',456,'waterPlan',undefined,base.waterSnapshot)!
  expect(linkSource(next.id,base)).toBeTypeOf('function')
  const prior=recorded({...base,...next,id:'water',recipeId:next.id,createdAt:base.createdAt+1000})
  expect(triedCups(next,base,[base,prior])).toEqual([prior])
  expect(triedCups(next,base,[base,{...prior,waterTrialTarget:undefined}])).toEqual([])
})

it('historical equivalence refuses opaque water fields instead of normalizing them away', () => {
  const next=makeTrial(repeatPlanFromLog(base)!,'more','r-pour',456,'pourSteps')!
  expect(linkSource(next.id,base)).toBeTypeOf('function')
  const prior=recorded({...base,...next,id:'pour',recipeId:next.id,createdAt:base.createdAt+1000})
  expect(triedCups(next,base,[base,prior])).toEqual([prior])
  const opaque={...base.waterPlan!,futureMixInstruction:123}
  for (const other of [{...prior,waterPlan:opaque},{...prior,waterSnapshot:opaque}])
    expect.soft(triedCups(next,base,[base,other]), JSON.stringify(other)).toEqual([])
  const opaqueSource={...base,waterSnapshot:opaque}
  expect.soft(triedCups(next,opaqueSource,[opaqueSource,prior])).toEqual([])
  // An explicit legacy volume marker is the same known representation, not an opaque instruction.
  const legacy={...prior,waterPlan:{...base.waterPlan!,unit:'volume'},waterSnapshot:{...base.waterSnapshot!,unit:'volume'}} as unknown as BrewLog
  expect(triedCups(next,base,[base,legacy])).toEqual([legacy])
  const target={name:'Другая вода',gh:70,alkalinity:40,tds:120}
  const waterNext=makeTrial(repeatPlanFromLog(base)!,target,'r-water',456,'waterPlan',undefined,base.waterSnapshot)!
  expect(linkSource(waterNext.id,base)).toBeTypeOf('function')
  const waterPrior=recorded({...base,...waterNext,id:'water',recipeId:waterNext.id,createdAt:base.createdAt+1000})
  expect(triedCups(waterNext,base,[base,waterPrior])).toEqual([waterPrior])
  const opaqueTarget={...target,futureMixInstruction:123}
  expect.soft(triedCups({...waterNext,waterTrialTarget:opaqueTarget},base,[base,{...waterPrior,waterTrialTarget:opaqueTarget}])).toEqual([])
})


it('reviews only the same V60 bitterness goal and a single comparable temperature change', () => {
  const child = recorded({ ...base, id: 'b', recipeId: 'cooler', tempC: 92,
    startedAt: base.createdAt + 1000, createdAt: base.createdAt + 166000 })
  localStorage.setItem('brewmate.grinder.v1', JSON.stringify({ grinder, calibration: {} }))
  localStorage.setItem('brewmate.logs.v1', JSON.stringify([base, child]))
  linkSource('cooler', base)
  const check = (cup: BrewLog) => temperatureReview(cup, [base, cup], 'bitter', { flow: 'normal' })?.kind
  expect(check(child)).toBe('confirm')
  const candidate = temperatureReview(child, [base, child], 'bitter', { flow: 'normal' })
  expect(candidate?.kind).toBe('confirm')
  if (candidate?.kind !== 'confirm') throw new Error('Expected confirmation')
  expect(temperatureReview(child, [base, child], 'bitter', { flow: 'normal' }, candidate.witness)?.kind).toBe('compare')
  expect(temperatureReview(child, [base, child], 'bitter', { flow: 'unknown' }, candidate.witness)?.kind).toBe('unavailable')
  localStorage.setItem('brewmate.decision.v1.' + JSON.stringify([base.id, base.createdAt]), 'Повторить')
  expect(temperatureReview(child, [base, child], 'bitter', { flow: 'normal' }, candidate.witness)?.kind).toBe('confirm')
  localStorage.removeItem('brewmate.decision.v1.' + JSON.stringify([base.id, base.createdAt]))
  const reportKey = brewObservationKey(base)!
  const report = { version: 1, source: 'user_reported', recordedAtMs: base.createdAt,
    cup: { logId: base.id, createdAt: base.createdAt, startedAt: base.startedAt },
    context: { method: 'v60', recipeId: base.recipeId, durationS: base.durationS, durationSource: base.provenance?.fields?.durationS ?? null },
    answers: { flow: 'unknown' } }
  localStorage.setItem(reportKey, JSON.stringify(report))
  expect(temperatureReview(child, [base, child], 'bitter', { flow: 'normal' }, candidate.witness)?.kind).toBe('unavailable')
  localStorage.setItem(reportKey, JSON.stringify({ ...report, answers: { flow: 'slow' } }))
  expect(temperatureReview(child, [base, child], 'bitter', { flow: 'normal' }, candidate.witness)?.kind).toBe('unavailable')
  localStorage.setItem(reportKey, JSON.stringify({ ...report, answers: { flow: 'normal' } }))
  expect(temperatureReview(child, [base, child], 'bitter', { flow: 'normal' }, candidate.witness)?.kind).toBe('confirm')
  const plannedPours = analyzeBrewEvidence(base).plan!.additionWindows
  localStorage.setItem(reportKey, JSON.stringify({ ...report, answers: { flow: 'normal', pourCount: plannedPours + 2 } }))
  expect(temperatureReview(child, [base, child], 'bitter', { flow: 'normal', pourCount: plannedPours + 2 })?.kind).toBe('unavailable')
  localStorage.removeItem(reportKey)
  expect(temperatureReview(child, [base, child], 'bitter', { flow: 'normal', pourCount: plannedPours + 2 })?.kind).toBe('unavailable')
  expect(temperatureReview(child, [base, child], 'bitter', { flow: 'normal', pourCount: plannedPours })?.kind).toBe('confirm')
  localStorage.setItem('brewmate.decision.v1.' + JSON.stringify([child.id, child.createdAt]), 'Не повторять')
  expect(temperatureReview(child, [base, child], 'bitter', { flow: 'normal' }, candidate.witness)?.kind).toBe('unavailable')
  localStorage.removeItem('brewmate.decision.v1.' + JSON.stringify([child.id, child.createdAt]))
  expect(temperatureReview(child, [base, child], 'sour', { flow: 'normal' })?.kind).toBe('other')
  expect(temperatureReview(child, [base, child], 'bitter', { flow: 'slow' })?.kind).toBe('unavailable')
  for (const change of [{ doseG: 16 }, { beanId: 'other' }, { durationS: 30 },
    { waterSnapshot: { ...base.waterSnapshot!, gh: 80 } }, { grind: { grinder, setting: '23' } }]) {
    expect(check({ ...child, ...change })).toBe('unavailable')
  }
  localStorage.setItem('brewmate.deleted.v1', JSON.stringify({ a: base.createdAt }))
  expect(check(child)).toBe('unavailable')
})


it('reviews only an exact linked V60 dose reduction and honest normal-flow observations',()=>{
  const child=recorded({...base,id:'strength-child',recipeId:'strength-recipe',doseG:14.3,createdAt:base.createdAt+166000})
  localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder,calibration:{}}))
  localStorage.setItem('brewmate.logs.v1',JSON.stringify([base,child]))
  const key='brewmate.trial-source.v1.'+child.recipeId
  linkSource(child.recipeId!,base)
  const checks=()=>strengthDoseReview(child,[base,child],{flow:'normal'})
  expect(checks()).toBeUndefined()
  const report={version:1,source:'user_reported',recordedAtMs:base.createdAt,
    cup:{logId:base.id,createdAt:base.createdAt,startedAt:base.startedAt},
    context:{method:'v60',recipeId:base.recipeId,durationS:base.durationS,durationSource:base.provenance?.fields?.durationS??null},
    answers:{flow:'normal'}}
  localStorage.setItem(brewObservationKey(base)!,JSON.stringify(report))
  const first=checks()
  expect(first?.kind).toBe('confirm')
  if(first?.kind!=='confirm')throw Error('Missing comparable dose review')
  expect(strengthDoseReview(child,[base,child],{})?.kind).toBe('flow')
  expect(temperatureReview(child,[base,child],'bitter',{flow:'normal'})).toBeUndefined()
  const changedSource={...base,notes:'New raw note'}
  localStorage.setItem('brewmate.logs.v1',JSON.stringify([changedSource,child]))
  const changed=strengthDoseReview(child,[changedSource,child],{flow:'normal'})
  expect(changed?.kind).toBe('confirm')
  expect(changed?.kind==='confirm'&&changed.witness).not.toBe(first.witness)
  localStorage.setItem('brewmate.logs.v1',JSON.stringify([base,child]))
  for(const patch of [{waterSnapshot:{...base.waterSnapshot!,gh:80}},{tempC:92},{doseG:14},{beanId:'other'},{durationS:30}] satisfies Partial<BrewLog>[]){
    const altered={...child,...patch}
    localStorage.setItem('brewmate.logs.v1',JSON.stringify([base,altered]))
    expect(strengthDoseReview(altered,[base,altered],{flow:'normal'})).toBeUndefined()
  }
  localStorage.setItem('brewmate.logs.v1',JSON.stringify([base,child]))
  expect(strengthDoseReview(child,[base,child],{flow:'slow'})).toBeUndefined()
  localStorage.setItem(brewObservationKey(base)!,JSON.stringify({...report,answers:{flow:'normal',pourCount:5}}))
  expect(checks()).toBeUndefined()
  localStorage.setItem(brewObservationKey(base)!,JSON.stringify(report))
  localStorage.setItem(key,JSON.stringify([base.id,base.createdAt,'repeat']))
  expect(checks()).toBeUndefined()
  localStorage.removeItem(key)
  expect(checks()).toBeUndefined()
})

it('sweetness compares only an exact +1°C linked V60 after fresh explicit conditions, with no durable verdict',()=>{
  const child=recorded({...base,id:'sweet-child',recipeId:'sweet-recipe',tempC:94,createdAt:base.createdAt+166000})
  const profile={grinder,calibration:{}}
  localStorage.setItem('brewmate.grinder.v1',JSON.stringify(profile))
  localStorage.setItem('brewmate.logs.v1',JSON.stringify([base,child]))
  const key='brewmate.trial-source.v1.'+child.recipeId
  linkSource(child.recipeId!,base)
  const check=()=>sweetnessTemperatureReview(child,[base,child],{flow:'normal'})
  expect(sweetnessTemperatureReview(child,[base,child],{})?.kind).toBe('flow')
  const first=check()
  expect(first?.kind).toBe('confirm')
  if(first?.kind!=='confirm')throw Error('Missing comparable sweetness review')
  expect(temperatureReview(child,[base,child],'bitter',{flow:'normal'})?.kind).not.toBe('compare')
  // An absent source report isn't evidence; still requires explicit conditions.
  const report={version:1,source:'user_reported',recordedAtMs:base.createdAt,
    cup:{logId:base.id,createdAt:base.createdAt,startedAt:base.startedAt},
    context:{method:'v60',recipeId:base.recipeId,durationS:base.durationS,durationSource:base.provenance?.fields?.durationS??null},
    answers:{flow:'slow'}}
  localStorage.setItem(brewObservationKey(base)!,JSON.stringify(report))
  expect(check()).toBeUndefined()
  localStorage.removeItem(brewObservationKey(base)!)
  localStorage.setItem('brewmate.grinder.v1',JSON.stringify({...profile,other:'changed raw'}))
  const changed=check()
  expect(changed?.kind).toBe('confirm')
  expect(changed?.kind==='confirm'&&changed.witness).not.toBe(first.witness)
  localStorage.setItem('brewmate.grinder.v1',JSON.stringify(profile))
  for(const patch of [{waterSnapshot:{...base.waterSnapshot!,gh:80}},{tempC:95},{doseG:16},{beanId:'other'},{durationS:30}] satisfies Partial<BrewLog>[]){
    const altered={...child,...patch}
    localStorage.setItem('brewmate.logs.v1',JSON.stringify([base,altered]))
    expect(sweetnessTemperatureReview(altered,[base,altered],{flow:'normal'})).toBeUndefined()
  }
  localStorage.setItem('brewmate.logs.v1',JSON.stringify([base,child]))
  expect(sweetnessTemperatureReview(child,[base,child],{flow:'unknown'})).toBeUndefined()
  localStorage.setItem(key,JSON.stringify([base.id,base.createdAt,'repeat']))
  expect(check()).toBeUndefined()
  localStorage.removeItem(key)
  expect(check()).toBeUndefined()
})


it('finds an earlier completed cup despite equivalent division spelling', () => {
  const profile={...grinder,id:'eureka-drogheria'}
  const root=recorded({...base,grind:{grinder:profile,setting:'6.1'}})
  const b=brewed(root,'b',14.3)
  const next=makeTrial(repeatPlanFromLog(b)!,15,'p',0,'doseG')!
  const equivalent={...next,grind:{...next.grind,setting:'6,10'}}
  expect(triedCups(equivalent,b,[root,b])).toEqual([root])
  for(const setting of ['6.2','6.1 мкм','≈6.1'])
    expect(triedCups({...next,grind:{...next.grind,setting}},b,[root,b])).toEqual([])
})
