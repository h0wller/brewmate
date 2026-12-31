import {expect,it} from 'vitest'
import {goalComparisonCheck,pairGoals,preserveChoices,preserveLabels,recordedPairState,type GoalComparisonInput} from './goalPair'
import type {EspressoShotV1} from './shotJournal'

const context={version:1 as const,lot:{id:'lot',name:'Тест',createdAt:1,roastDate:'2025-02-01'},
  water:{id:'water',name:'Вода',gh:70},machine:'M',basket:'B',temperatureC:92,pressureBar:9,
  grind:{grinder:{id:'eureka-drogheria',label:'Моя',profileId:'01234567-1234-4321-8123-456789abcdef'},setting:'5.1'}}
const base:EspressoShotV1={id:'base',recordedAt:100,source:'user_reported',doseG:18,beverageG:36,seconds:28,tdsPercent:9,context}
const decrease:EspressoShotV1={...base,id:'decrease',recordedAt:200,beverageG:34}
const ready={kind:'ready',direction:'decrease'} as const
const input=(over:Partial<GoalComparisonInput>={}):GoalComparisonInput=>({pair:ready,goal:'bitter',preserve:'none',preserved:'',verdict:'better',confirmed:true,...over})

it('requires complete immutable anchors and only changes output amount',()=>{
  expect(recordedPairState(null,base)).toEqual({kind:'pick'})
  expect(recordedPairState(decrease,base)).toEqual({kind:'order'})
  expect(recordedPairState(base,decrease)).toEqual({kind:'ready',direction:'decrease'})
  expect(recordedPairState(base,{...base,id:'same'})).toEqual({kind:'order'})
  expect(recordedPairState(base,{...decrease,context:undefined})).toEqual({kind:'incomplete'})
  for(const changed of [
    {...base,context:{...context,water:{...context.water,gh:80}}},
    {...base,context:{...context,lot:{...context.lot,roastDate:'2025-03-01'}}},
    {...base,context:{...context,grind:{...context.grind,setting:'5.2'}}},
    {...base,context:{...context,grind:{...context.grind,grinder:{...context.grind.grinder,id:'other-profile'}}}},
    {...base,context:{...context,grind:{...context.grind,grinder:{...context.grind.grinder,profileId:'other-profile-id'}}}},
    {...base,context:{...context,machine:'M2'}},
    {...base,context:{...context,basket:'B2'}},
    {...base,context:{...context,temperatureC:93}},
    {...base,context:{...context,pressureBar:10}},
    {...base,doseG:19},
  ])expect(recordedPairState(changed,decrease)).toEqual({kind:'changed-conditions'})
  expect(recordedPairState(base,{...decrease,beverageG:36})).toEqual({kind:'same-output'})
  expect(recordedPairState(base,{...decrease,beverageG:38})).toEqual({kind:'ready',direction:'increase'})
})

it('calls smaller output a manual trial, never a confirmed Enso recommendation',()=>{
  const msg=goalComparisonCheck({pair:ready,goal:'',preserve:'',preserved:'',verdict:'',confirmed:false})
  expect(msg).toContain('Условия совпадают по записям')
  expect(msg).toContain('он меньше')
  expect(msg).toContain('ручная проба')
  expect(msg).toContain('не подтверждённая рекомендация Enso')
})

it('keeps blockers ahead of any verdict and never equates unknown with same',()=>{
  for(const pair of [{kind:'pick'},{kind:'order'},{kind:'incomplete'},{kind:'changed-conditions'},{kind:'same-output'}] as const)
    expect(goalComparisonCheck(input({pair,confirmed:true}))).toBe(goalComparisonCheck(input({pair,goal:'',verdict:''})))
  expect(goalComparisonCheck(input({goal:'',preserve:''}))).toContain('Выбери цель')
  expect(goalComparisonCheck(input({confirmed:false}))).toContain('Подтверди')
  expect(goalComparisonCheck(input({confirmed:false}))).not.toContain('Меньше горечи')
  const unknown=goalComparisonCheck(input({verdict:'unknown'}))
  const same=goalComparisonCheck(input({verdict:'same'}))
  expect(unknown).toContain('Вывод о паре не делаем')
  expect(unknown).not.toBe(same)
  expect(goalComparisonCheck(input({verdict:'unknown',confirmed:false}))).toContain('Подтверди')
})

it('separates goal from preserved property and rejects a property equal to the goal',()=>{
  expect(pairGoals.map(([value])=>value)).toEqual(['bitter','dry','sweetness'])
  for(const [goal] of pairGoals)
    for(const choice of preserveChoices(goal)){
      expect(choice==='none'||preserveLabels[choice]).toBeTruthy()
      expect(choice).not.toBe(goal)
    }
  expect(preserveChoices('bitter')).not.toContain('low-bitterness')
  expect(preserveChoices('sweetness')).not.toContain('sweetness')
  expect(preserveChoices('dry')).toContain('low-bitterness')
  const clash=input({goal:'sweetness',preserve:'sweetness'})
  expect(goalComparisonCheck(clash)).toContain('совпадает с целью')
  expect(goalComparisonCheck(clash)).not.toContain('стало лучше')
})

it('reports only the user answer by the chosen goal, without digits or causality',()=>{
  for(const [goal,label] of pairGoals)
    for(const verdict of ['better','same','worse'] as const){
      const msg=goalComparisonCheck(input({goal,verdict}))
      expect(msg).toContain(label)
      expect(msg).not.toMatch(/\d/)
      expect(msg).not.toBe(goalComparisonCheck(input({goal,verdict,confirmed:false})))
    }
  for(const [verdict,marker] of [['better','не доказательство'],['same','не доказывает'],['worse','Не повторяй']] as const){
    const msg=goalComparisonCheck(input({verdict}))
    expect(msg).toContain(marker)
    expect(msg).not.toContain('успех')
  }
  const lost=goalComparisonCheck(input({goal:'bitter',preserve:'sweetness',preserved:'lost'}))
  expect(lost).toContain('Сохранить сладость')
  expect(lost).toContain('ухудшилось')
  expect(lost).toContain('нельзя считать подтверждённым успехом')
  const preserved=goalComparisonCheck(input({goal:'dry',verdict:'worse',preserve:'pleasant',preserved:'preserved'}))
  expect(preserved).toContain('стало хуже')
  expect(preserved).toContain('отрицательный результат')
  const unknownPreserved=goalComparisonCheck(input({goal:'bitter',preserve:'sweetness',preserved:'unknown'}))
  expect(unknownPreserved).toContain('Вывод о паре не делаем')
})

it('keeps perceived strength as an explicit preservation constraint, not a TDS inference',()=>{
  for(const [goal] of pairGoals)expect(preserveChoices(goal)).toContain('strength')
  const strength='strength' as GoalComparisonInput['preserve']
  expect(goalComparisonCheck(input({preserve:strength,preserved:''}))).toContain('Крепость на вкус')
  expect(goalComparisonCheck(input({preserve:strength,preserved:'preserved'}))).toContain('Крепость на вкус сохранилась')
  for(const verdict of ['better','same','worse'] as const){
    const changed=goalComparisonCheck(input({preserve:strength,preserved:'lost',verdict}))
    expect(changed).toContain('Крепость на вкус изменилась')
    expect(changed).not.toContain('Крепость на вкус сохранилась')
    expect(changed).not.toMatch(/\d/)
    if(verdict==='better')expect(changed).toContain('нельзя считать подтверждённым успехом')
  }
  expect(goalComparisonCheck(input({preserve:strength,preserved:'unknown'}))).toContain('Вывод о паре не делаем')
})
