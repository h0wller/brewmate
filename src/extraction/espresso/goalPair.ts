import {stableJson} from '../../sync/merge'
import type {EspressoShotV1} from './shotJournal'
import {completeShotContext,readableV4Context} from './shotOutcome'

// Transient comparison of two recorded shots by a chosen goal. This never
// writes journal/outcome records and never derives recipe values from TDS/EY.
export type PairGoal = 'bitter'|'dry'|'sweetness'
export type PreserveChoice = 'none'|'sweetness'|'low-bitterness'|'pleasant'|'strength'
export type GoalVerdict = ''|'better'|'same'|'worse'|'unknown'
export type PreservedResult = ''|'preserved'|'lost'|'unknown'

export const pairGoals:ReadonlyArray<[PairGoal,string]> = [
  ['bitter','Меньше горечи'],
  ['dry','Меньше сухости'],
  ['sweetness','Больше сладости'],
]
export const preserveLabels:Record<PreserveChoice,string> = {
  none:'Не оценивать сохранение',
  sweetness:'Сохранить сладость',
  'low-bitterness':'Сохранить низкую горечь',
  pleasant:'Сохранить приятные свойства',
  strength:'Сохранить крепость на вкус',
}
export function preserveChoices(goal:PairGoal):PreserveChoice[] {
  const excluded = goal==='sweetness'?'sweetness':goal==='bitter'?'low-bitterness':undefined
  return (['none','sweetness','low-bitterness','pleasant','strength'] as PreserveChoice[])
    .filter(choice=>choice!==excluded)
}

export type PairState =
  |{kind:'pick'}
  |{kind:'order'}
  |{kind:'incomplete'}
  |{kind:'changed-conditions'}
  |{kind:'same-output'}
  |{kind:'ready';direction:'increase'|'decrease'}

export function recordedPairState(source:EspressoShotV1|null,child:EspressoShotV1,mode:'read'|'compare'='compare'):PairState {
  if(!source)return {kind:'pick'}
  if(source.id===child.id||source.recordedAt>=child.recordedAt)return {kind:'order'}
  const eligible=mode==='read'?readableV4Context:completeShotContext
  if(!eligible(source.context)||!eligible(child.context))return {kind:'incomplete'}
  // Exact saved snapshot equality proves same lot, water, physical grinder and
  // setting, machine, basket, temperature and pressure; dose is checked apart.
  if(stableJson(source.context)!==stableJson(child.context)||source.doseG!==child.doseG)return {kind:'changed-conditions'}
  if(source.beverageG===child.beverageG)return {kind:'same-output'}
  return {kind:'ready',direction:child.beverageG>source.beverageG?'increase':'decrease'}
}

export function pairMessage(state:PairState):string {
  if(state.kind==='pick')return 'Выбери более раннюю исходную чашку.'
  if(state.kind==='order')return 'Исходная чашка должна быть записана раньше сравниваемой.'
  if(state.kind==='incomplete')return 'Для сравнения нужны полные условия обеих чашек: лот, вода, физическая кофемолка с настройкой, машина, корзина, температура и давление.'
  if(state.kind==='changed-conditions')return 'Условия различаются: другой лот, вода, помол, оборудование, температура, давление, доза или изменено несколько параметров. Пара не доказывает эффективность.'
  if(state.kind==='same-output')return 'Выход не изменился — это не проба одного параметра.'
  if(state.direction==='decrease')return 'Условия совпадают по записям; изменился выход — он меньше. Это отдельная ручная проба, а не подтверждённая рекомендация Enso.'
  return 'Условия совпадают по записям; изменился выход — он больше. Это наблюдение по ручной паре, а не доказательство причины.'
}

export interface GoalComparisonInput {
  pair:PairState
  goal:PairGoal|''
  preserve:PreserveChoice|''
  preserved:PreservedResult
  verdict:GoalVerdict
  confirmed:boolean
}

export function goalComparisonCheck(input:GoalComparisonInput):string {
  if(input.pair.kind!=='ready')return pairMessage(input.pair)
  if(!input.goal)return `${pairMessage(input.pair)} Выбери цель сравнения.`
  if(!input.preserve)return `${pairMessage(input.pair)} Выбери, что сохранить: важное свойство или «Не оценивать сохранение».`
  if(!preserveChoices(input.goal).includes(input.preserve))return 'Это свойство совпадает с целью. Выбери другое свойство для сохранения или «Не оценивать сохранение».'
  if(!input.verdict)return 'Оцени результат по выбранной цели: лучше, так же, хуже или не знаю?'
  if(input.preserve==='strength'&&!input.preserved)return 'Крепость на вкус сохранилась, изменилась или не знаешь? Оцени её отдельно от показаний TDS.'
  if(input.preserve!=='none'&&!input.preserved)return `Оцени, сохранилось ли свойство «${preserveLabels[input.preserve]}»: сохранилось, ухудшилось или не знаю?`
  if(!input.confirmed)return 'Подтверди одинаковую подготовку, изменение только выхода и сравнение чашек при похожей температуре.'
  if(input.verdict==='unknown')return 'Результат по выбранной цели отмечен как «Не знаю». Вывод о паре не делаем; параметры не меняй.'
  if(input.preserve!=='none'&&input.preserved==='unknown')return 'Сохранение свойства отмечено как «Не знаю». Вывод о паре не делаем; параметры не меняй.'
  const goal=pairGoals.find(([value])=>value===input.goal)
  if(!goal)return 'Выбери цель сравнения.'
  const goalLabel=goal[1]
  const keep=input.preserve==='none'?null:preserveLabels[input.preserve]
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
  if(keep&&input.preserved==='lost')return `По цели «${goalLabel}» заметной разницы нет. ${lost} Пара не доказывает эффективность изменения; параметры не меняй.`
  return `По цели «${goalLabel}» заметной разницы нет.${keep?` ${kept}`:''} Пара не доказывает эффективность изменения выхода; параметры не меняй.`
}
