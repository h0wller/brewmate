import {validRoastDate} from '../../brewlog/triedTrials'
import {formatReported} from './format'
import {espressoMasses} from './review'
import {completeShotContext} from './shotOutcome'
import type {ShotContext} from './shotContext'

export type KeepGoal='keep'|'pleasant'
export type RepeatContextState='unknown'|'partial'|'known'
export type MissingMass='dose'|'beverage'|'both'|null
export interface KeepRepeatCue {
  dose:number|null
  beverage:number|null
  missingMass:MissingMass
  plan:string
  missingMassHint:string|null
  criterion:string
  contextState:RepeatContextState
  unconfirmed:string
  missingContext:string[]
  toCheck:string[]
}

const conditionChecks:ReadonlyArray<{label:string;present:(c:ShotContext)=>boolean}>=[
  {label:'лот зерна',present:c=>!!c.lot&&validRoastDate(c.lot.roastDate)},
  {label:'вода',present:c=>!!c.water},
  {label:'кофемолка и настройка помола',present:c=>!!c.grind?.grinder&&!!c.grind?.setting},
  {label:'машина',present:c=>!!c.machine?.trim()},
  {label:'корзина',present:c=>!!c.basket?.trim()},
  {label:'температура',present:c=>c.temperatureC!==undefined},
  {label:'давление',present:c=>c.pressureBar!==undefined},
]
const allToCheck=[...conditionChecks.map(check=>check.label),'подготовка таблетки']

const finiteMass=(value:number|null)=>value!==null&&Number.isFinite(value)&&value>0?value:null

// Transient comparison plan for keep/pleasant: no ratio, EY, TDS or recipe target.
export function keepRepeatCue(input:{dose:string;beverage:string;goal:KeepGoal;context?:ShotContext}):KeepRepeatCue {
  const masses=espressoMasses(input.dose,input.beverage)
  const dose=finiteMass(masses.dose),beverage=finiteMass(masses.beverage)
  const missingMass:MissingMass=dose!==null&&beverage!==null?null:dose===null&&beverage===null?'both':dose===null?'dose':'beverage'
  const plan=dose!==null&&beverage!==null
    ?`План следующего сравнения: ${formatReported(dose)} г → ${formatReported(beverage)} г.`
    :dose!==null?`План следующего сравнения: ${formatReported(dose)} г → выход не указан.`
    :beverage!==null?`План следующего сравнения: доза не указана → ${formatReported(beverage)} г.`
    :'План следующего сравнения: доза и выход не указаны.'
  const missingMassHint=missingMass==='beverage'?'Укажи только массу напитка, чтобы точно повторить сравнение.'
    :missingMass==='dose'?'Укажи только фактическую дозу, чтобы точно повторить сравнение.'
    :missingMass==='both'?'Укажи фактические дозу и выход, чтобы точно повторить сравнение.':null
  const criterion=input.goal==='pleasant'
    ?'Проверь приятную кислотность при похожей температуре.'
    :'Сравни вкус при похожей температуре.'
  const c=input.context
  const hasAny=!!c&&Object.keys(c).some(key=>key!=='version'&&c[key as keyof ShotContext]!==undefined)
  const contextState:RepeatContextState=completeShotContext(c)?'known':hasAny?'partial':'unknown'
  const missingContext=contextState==='known'?[]:conditionChecks.filter(check=>!c||!check.present(c)).map(check=>check.label)
  if(contextState==='partial'&&!missingContext.length)missingContext.push('подробности условий')
  const unconfirmed=contextState==='known'
    ?'Сопоставимость условий не подтверждена: даже записанные условия не гарантируют повтор.'
    :contextState==='partial'
    ?'Сопоставимость условий не подтверждена: указана только часть условий.'
    :'Сопоставимость условий не подтверждена: условия повтора не указаны.'
  return {dose,beverage,missingMass,plan,missingMassHint,criterion,contextState,unconfirmed,missingContext,toCheck:allToCheck}
}
