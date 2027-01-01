import {expect,it} from 'vitest'
import {grindComparisonCheck,grindPairFacts,grindPairMessage,recordedGrindPairState,type GrindComparisonInput,type GrindPairState} from './grindPair'
import {pairGoals,preserveChoices,type PairGoal} from './goalPair'
import type {EspressoShotV1} from './shotJournal'

const context={version:1 as const,lot:{id:'lot',name:'Тест',createdAt:1,roastDate:'2025-02-01'},
  water:{id:'water',name:'Вода',gh:70},machine:'M',basket:'B',temperatureC:92,pressureBar:9,
  grind:{grinder:{id:'eureka-drogheria',label:'Моя',profileId:'01234567-1234-4321-8123-456789abcdef'},setting:'5.1'}}
const base:EspressoShotV1={id:'base',recordedAt:100,source:'user_reported',doseG:18,beverageG:36,seconds:28,tdsPercent:9,context}
const ctx=(over:Record<string,unknown>={},setting='5.2',grindOver:Record<string,unknown>={})=>{
  const grind={...(over.grind as typeof context.grind|undefined??context.grind),setting,...grindOver}
  return {...context,...over,grind}
}
const child=(over:Partial<EspressoShotV1>={},contextOver:Record<string,unknown>={},setting='5.2',grindOver:Record<string,unknown>={}):EspressoShotV1=>({
  ...base,id:'child',recordedAt:200,seconds:26,tdsPercent:9.5,context:ctx(contextOver,setting,grindOver),...over})
const ready={kind:'ready'} as const
const input=(over:Partial<GrindComparisonInput>={}):GrindComparisonInput=>({pair:ready,goal:'bitter',preserve:'none',preserved:'',verdict:'better',confirmed:true,...over})

it('requires only the grind setting to differ, with same dose and output and other conditions',()=>{
  expect(recordedGrindPairState(null,base)).toEqual({kind:'pick'})
  expect(recordedGrindPairState(base,{...base,id:'same-time',recordedAt:100,context:ctx()})).toEqual({kind:'order'})
  expect(recordedGrindPairState(child(),base)).toEqual({kind:'order'})
  // Measured time and TDS may differ; they are results, not changed parameters.
  expect(recordedGrindPairState(base,child())).toEqual({kind:'ready'})
  expect(recordedGrindPairState(base,child({seconds:null,tdsPercent:null}))).toEqual({kind:'ready'})
  for(const changed of [
    child({}, {machine:'M2'}),
    child({}, {basket:'B2'}),
    child({}, {water:{...context.water,gh:80}}),
    child({}, {lot:{...context.lot,roastDate:'2025-03-01'}}),
    child({}, {}, '5.2', {grinder:{...context.grind.grinder,profileId:'11111111-2222-4333-8444-555555555555'}}),
    child({}, {}, '5.2', {grinder:{...context.grind.grinder,id:'other'}}),
    child({}, {}, '5.2', {redClix:true}),
    child({}, {temperatureC:93}),
    child({}, {pressureBar:10}),
    child({doseG:19}),
  ])expect(recordedGrindPairState(base,changed)).toEqual({kind:'changed-conditions'})
  expect(recordedGrindPairState(base,child({beverageG:35}))).toEqual({kind:'changed-output'})
  expect(recordedGrindPairState(base,child({}, {}, '5.1'))).toEqual({kind:'same-setting'})
  // Same numeric setting in a different spelling is still no grind trial.
  for(const spelling of ['5,1',' 5.1 ','5.10'])expect(recordedGrindPairState(base,child({}, {}, spelling))).toEqual({kind:'same-setting'})
  const zp6={id:'1zpresso-zp6',label:'ZP6',profileId:'01234567-1234-4321-8123-456789abcdef'}
  const dialBase={...base,context:{...context,grind:{grinder:zp6,setting:'1-4-5'}}}
  const dialChild={...child(),context:{...context,grind:{grinder:zp6,setting:'135'}}}
  expect(recordedGrindPairState(dialBase,dialChild)).toEqual({kind:'same-setting'})
  expect(recordedGrindPairState(dialBase,{...dialChild,context:{...context,grind:{grinder:zp6,setting:'1-4-6'}}})).toEqual({kind:'ready'})
  expect(recordedGrindPairState(base,child({}, {}, '5.1', {grinder:{...context.grind.grinder,profileId:'11111111-2222-4333-8444-555555555555'}}))).toEqual({kind:'changed-conditions'})
})

it('refuses unknown or incomplete settings and contexts',()=>{
  const unknownSetting={...base,id:'no-setting',recordedAt:200,context:{...context,grind:{grinder:context.grind.grinder}}}
  expect(recordedGrindPairState(base,unknownSetting)).toEqual({kind:'incomplete'})
  expect(recordedGrindPairState(base,child({}, {machine:'не знаю'}))).toEqual({kind:'incomplete'})
  expect(recordedGrindPairState(base,child({}, {grind:{grinder:{...context.grind.grinder,id:'custom'},setting:'5.2'}}))).toEqual({kind:'incomplete'})
  expect(recordedGrindPairState(base,{...base,id:'later',recordedAt:200,context:undefined})).toEqual({kind:'incomplete'})
  expect(grindPairMessage({kind:'incomplete'})).toContain('Нужны подтверждённые условия')
})

it('describes controls without recommending a change and never prints digits or microns',()=>{
  for(const state of [
    {kind:'pick'},{kind:'order'},{kind:'incomplete'},{kind:'changed-conditions'},
    {kind:'same-setting'},{kind:'changed-output'},{kind:'ready'},
  ] as GrindPairState[]){
    const msg=grindPairMessage(state)
    expect(msg).not.toMatch(/\d/)
    expect(msg).not.toMatch(/микрон|micron/i)
    expect(grindComparisonCheck(input({pair:state,goal:'',verdict:'',confirmed:false}))).toContain(msg.split('.')[0])
  }
  expect(grindPairMessage({kind:'changed-output'})).toContain('две переменные')
  expect(grindPairMessage({kind:'same-setting'})).toContain('не проба помола')
  expect(grindPairMessage({kind:'ready'})).toContain('измеренные результаты')
})

it('shows the factual grind setting and measured differences as recorded',()=>{
  expect(grindPairFacts(base,child())).toBe('Помол: 5.1 → 5.2 · Время: 28,0 → 26,0 с · TDS: 9,00 → 9,50 %')
  const missing=child({seconds:null,tdsPercent:null})
  expect(grindPairFacts(base,missing)).toContain('Время: 28,0 → не указано с')
  expect(grindPairFacts(base,missing)).toContain('TDS: 9,00 → не указано %')
})

it('requires explicit confirmation and keeps unknown distinct from same',()=>{
  expect(grindComparisonCheck(input({goal:'',preserve:''}))).toContain('Выбери цель')
  expect(grindComparisonCheck(input({confirmed:false}))).toContain('Подтверди одинаковую подготовку')
  expect(grindComparisonCheck(input({confirmed:false}))).not.toContain('Меньше горечи')
  const unknown=grindComparisonCheck(input({verdict:'unknown'}))
  const same=grindComparisonCheck(input({verdict:'same'}))
  expect(unknown).toContain('Вывод о паре не делаем')
  expect(unknown).not.toBe(same)
  expect(grindComparisonCheck(input({verdict:'unknown',confirmed:false}))).toContain('Подтверди одинаковую подготовку')
  expect(grindComparisonCheck(input({preserve:'sweetness',preserved:'unknown'}))).toContain('Вывод о паре не делаем')
})

it('separates the chosen goal from the preserved quality',()=>{
  for(const goal of pairGoals.map(([value])=>value) as PairGoal[]){
    expect(preserveChoices(goal)).not.toContain(goal)
    expect(grindComparisonCheck(input({goal,preserve:goal as GrindComparisonInput['preserve']}))).toContain('совпадает с целью')
  }
  expect(grindComparisonCheck(input({goal:'bitter',preserve:'low-bitterness'}))).toContain('совпадает с целью')
  expect(grindComparisonCheck(input({goal:'dry',preserve:'sweetness'}))).toContain('свойство «сладость»')
  expect(grindComparisonCheck(input({goal:'dry',preserve:'sweetness',preserved:'preserved'}))).toContain('Свойство «сладость» не ухудшилось')
})

it('reports only the user verdict by the chosen goal without causality or numeric plan',()=>{
  for(const [goal,label] of pairGoals){
    expect(label).toBeTruthy()
    for(const verdict of ['better','same','worse'] as const){
      const msg=grindComparisonCheck(input({goal,verdict}))
      expect(msg).toContain(label)
      expect(msg).not.toMatch(/\d/)
      expect(msg).not.toMatch(/микрон|micron/i)
      expect(msg).not.toBe(grindComparisonCheck(input({goal,verdict,confirmed:false})))
    }
  }
  expect(grindComparisonCheck(input({verdict:'better'}))).toContain('не доказательство причины')
  expect(grindComparisonCheck(input({verdict:'better'}))).toContain('не рекомендация Enso')
  expect(grindComparisonCheck(input({verdict:'same'}))).toContain('эффективность изменения помола')
  expect(grindComparisonCheck(input({verdict:'worse'}))).toContain('Не повторяй')
  expect(grindComparisonCheck(input({preserve:'sweetness',preserved:'lost'}))).toContain('нельзя считать подтверждённым успехом')
  for(const verdict of ['better','same','worse'] as const){
    const msg=grindComparisonCheck(input({preserve:'strength',preserved:'lost',verdict}))
    expect(msg).toContain('Крепость на вкус изменилась')
    expect(msg).not.toMatch(/\d/)
  }
})

it('requires a personal grinder name even with matching physical profile IDs',()=>{
  const grinder={...context.grind.grinder,label:'eureka-drogheria'}
  const a={...base,context:ctx({},'5.1',{grinder})}
  const b=child({}, {},'5.2',{grinder})
  expect(recordedGrindPairState(a,b)).toEqual({kind:'incomplete'})
  expect(recordedGrindPairState(a,child())).toEqual({kind:'changed-conditions'})
  expect(recordedGrindPairState(base,child())).toEqual({kind:'ready'})
})
