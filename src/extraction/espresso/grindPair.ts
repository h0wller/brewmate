import {sameGrinderProfile} from '../../grinders/grind'
import {stableJson} from '../../sync/merge'
import {parseActualSetting} from '../../grind/setting'
import {getGrinderScale} from '../../grinders/presets'
import {formatReported} from './format'
import {completeShotContext} from './shotOutcome'
import type {EspressoShotV1} from './shotJournal'
import {pairGoals,preserveChoices,type GoalVerdict,type PairGoal,type PreserveChoice,type PreservedResult} from './goalPair'

const preserveNames:Record<PreserveChoice,string> = {
  none:'',
  sweetness:'сладость',
  'low-bitterness':'низкая горечь',
  pleasant:'приятные свойства',
  strength:'крепость на вкус',
}

// Eligibility check of two recorded shots where only the recorded grind
// setting changed. Never writes journal/outcome observations or a recipe.
export type GrindPairState =
  |{kind:'pick'}
  |{kind:'order'}
  |{kind:'incomplete'}
  |{kind:'changed-conditions'}
  |{kind:'same-setting'}
  |{kind:'changed-output'}
  |{kind:'ready'}

function withoutSetting(shot:EspressoShotV1){
  const c=shot.context!
  if(!c.grind)return c
  const {setting:_setting,...grind}=c.grind
  return {...c,grind}
}

export function recordedGrindPairState(source:EspressoShotV1|null,child:EspressoShotV1):GrindPairState {
  if(!source)return {kind:'pick'}
  if(source.id===child.id||source.recordedAt>=child.recordedAt)return {kind:'order'}
  if(!completeShotContext(source.context)||!completeShotContext(child.context))return {kind:'incomplete'}
  // Same lot, water, physical grinder/profile, machine, basket, temperature,
  // pressure and dose; only the recorded grind setting may differ.
  if(source.doseG!==child.doseG||stableJson(withoutSetting(source))!==stableJson(withoutSetting(child)))return {kind:'changed-conditions'}
  if(!sameGrinderProfile(source.context!.grind!.grinder,child.context!.grind!.grinder))return {kind:'incomplete'}
  const scale=getGrinderScale(source.context!.grind!.grinder.id)
  const before=parseActualSetting(source.context!.grind!.setting,scale)
  const after=parseActualSetting(child.context!.grind!.setting,scale)
  if(before===null||after===null)return {kind:'incomplete'}
  if(before===after)return {kind:'same-setting'}
  if(source.beverageG!==child.beverageG)return {kind:'changed-output'}
  return {kind:'ready'}
}

export function grindPairMessage(state:GrindPairState):string {
  if(state.kind==='pick')return 'Выбери более раннюю исходную чашку.'
  if(state.kind==='order')return 'Исходная чашка должна быть записана раньше сравниваемой.'
  if(state.kind==='incomplete')return 'Нужны подтверждённые условия обеих чашек: известная физическая кофемолка с настройкой, лот, вода, машина, корзина, температура и давление. Дай профилю кофемолки личное имя. Одного названия модели недостаточно.'
  if(state.kind==='changed-conditions')return 'Условия различаются: другой лот, вода, физическая кофемолка, машина, корзина, температура, давление или доза. Это не проба одного помола.'
  if(state.kind==='same-setting')return 'Настройка помола не изменилась — это не проба помола.'
  if(state.kind==='changed-output')return 'Вместе с помолом изменился выход — это две переменные, не проба одного помола. Для пробы одного помола нужен одинаковый фактический выход.'
  return 'Записи совпадают по условиям, кроме настройки помола. Время и TDS — измеренные результаты, а не изменённые условия. Это ручная пара по помолу, а не доказательство причины.'
}

export function grindPairFacts(source:EspressoShotV1,current:EspressoShotV1){
  const setting=`Помол: ${source.context?.grind?.setting??'не указано'} → ${current.context?.grind?.setting??'не указано'}`
  const range=(label:string,a:number|null,b:number|null,unit:string,digits:number)=>{
    if(a===null&&b===null)return `${label}: не указано`
    return `${label}: ${a===null?'не указано':formatReported(a,digits)} → ${b===null?'не указано':formatReported(b,digits)} ${unit}`
  }
  return `${setting} · ${range('Время',source.seconds,current.seconds,'с',1)} · ${range('TDS',source.tdsPercent,current.tdsPercent,'%',2)}`
}

export interface GrindComparisonInput {
  pair:GrindPairState
  goal:PairGoal|''
  preserve:PreserveChoice|''
  preserved:PreservedResult
  verdict:GoalVerdict
  confirmed:boolean
}

export function grindComparisonCheck(input:GrindComparisonInput):string {
  if(input.pair.kind!=='ready')return grindPairMessage(input.pair)
  if(!input.goal)return `${grindPairMessage(input.pair)} Выбери цель сравнения.`
  if(!input.preserve)return 'Выбери, что сохранить: важное свойство или «Не оценивать сохранение».'
  if(!preserveChoices(input.goal).includes(input.preserve))return 'Это свойство совпадает с целью. Выбери другое свойство для сохранения или «Не оценивать сохранение».'
  if(!input.verdict)return 'Оцени результат по выбранной цели: лучше, так же, хуже или не знаю?'
  if(input.preserve==='strength'&&!input.preserved)return 'Крепость на вкус сохранилась, изменилась или не знаешь? Оцени её отдельно от показаний TDS.'
  if(input.preserve!=='none'&&!input.preserved)return `Оцени, сохранилось ли свойство «${preserveNames[input.preserve]}»: сохранилось, ухудшилось или не знаю?`
  if(!input.confirmed)return 'Подтверди одинаковую подготовку, что изменился только помол и чашки сравнивались при похожей температуре.'
  if(input.verdict==='unknown')return 'Результат по выбранной цели отмечен как «Не знаю». Вывод о паре не делаем; параметры не меняй.'
  if(input.preserve!=='none'&&input.preserved==='unknown')return 'Сохранение свойства отмечено как «Не знаю». Вывод о паре не делаем; параметры не меняй.'
  const goal=pairGoals.find(([value])=>value===input.goal)
  if(!goal)return 'Выбери цель сравнения.'
  const goalLabel=goal[1]
  const keep=input.preserve==='none'?null:preserveNames[input.preserve]
  const lost=input.preserve==='strength'?'Крепость на вкус изменилась.':`Свойство «${keep}» ухудшилось.`
  const kept=input.preserve==='strength'?'Крепость на вкус сохранилась.':`Свойство «${keep}» не ухудшилось.`
  if(input.verdict==='better'){
    if(keep&&input.preserved==='lost')return `По цели «${goalLabel}» стало лучше. ${lost} Пару нельзя считать подтверждённым успехом; не меняй параметры по ней.`
    return `По цели «${goalLabel}» стало лучше.${keep?` ${kept}`:''} Это наблюдение по одной ручной паре, а не доказательство причины и не рекомендация Enso.`
  }
  if(input.verdict==='worse'){
    if(keep&&input.preserved==='lost')return `По цели «${goalLabel}» стало хуже. ${lost} Не повторяй это изменение как рекомендацию; параметры не меняй.`
    return `По цели «${goalLabel}» стало хуже.${keep&&input.preserved==='preserved'?` ${kept} Это не меняет отрицательный результат.`:''} Не повторяй это изменение как рекомендацию; вернись к проверенным условиям, если они нравились больше.`
  }
  if(keep&&input.preserved==='lost')return `По цели «${goalLabel}» заметной разницы нет. ${lost} Пара не доказывает эффективность изменения помола; параметры не меняй.`
  return `По цели «${goalLabel}» заметной разницы нет.${keep?` ${kept}`:''} Пара не доказывает эффективность изменения помола; параметры не меняй.`
}
