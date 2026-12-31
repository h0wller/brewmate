import {validRoastDate} from '../../brewlog/triedTrials'
import {stableJson} from '../../sync/merge'
import type {EspressoShotV1} from './shotJournal'
import type {EspressoTrialInput} from './comparison'

export type ShotOutcome={
  version:1; childId:string; pair:string; goal:'sharp'
  preparationAndTastingConfirmed:true; onlyOutputChanged:true
  sharpness:'less'|'same'|'more'; pleasant:'preserved'|'lost'
}

// The witness includes both complete canonical records, including the original
// offer and anchors. It is never interpreted as a third-cup recommendation.
export function pairWitness(a:EspressoShotV1,b:EspressoShotV1){
  const c=a.context,link=b.trialOf
  if(!link||link.shotId!==a.id||link.recordedAt!==a.recordedAt||a.doseG!==b.doseG||
    b.beverageG<=a.beverageG||b.beverageG>link.expectedOutputG||b.beverageG-a.beverageG>2+1e-8||
    !c?.lot||!validRoastDate(c.lot.roastDate)||c.lot.roastDate?.startsWith('0000')||!c.water||!c.grind?.grinder.profileId||c.grind.grinder.id==='custom'||
    !c.grind.setting||!c.machine||!c.basket||!c.temperatureC||!c.pressureBar||
    stableJson(c)!==stableJson(b.context))return null
  return stableJson([a,b])
}

export function outcomeDraft(a:EspressoShotV1,b:EspressoShotV1,{sharpness,pleasant,conditions}:Omit<EspressoTrialInput,'now'>){
  const pair=pairWitness(a,b)
  if(!pair||!conditions||!sharpness||sharpness==='unknown'||!pleasant||pleasant==='unknown')return null
  return {childId:b.id,pair,sharpness,pleasant}
}

export function validateOutcomes(shots:EspressoShotV1[],entries:unknown[]):ShotOutcome[]{
  const rows=new Map(shots.map(s=>[s.id,s])),seen=new Set<string>()
  const invalid=()=>Error('Результат сравнения эспрессо не соответствует сохранённым чашкам.')
  if(entries.length>shots.length)throw invalid()
  return entries.map(entry=>{
    const item=entry as ShotOutcome
    const child=rows.get(item?.childId),source=child?.trialOf&&rows.get(child.trialOf.shotId)
    if(!source||!child||seen.has(child.id)||!['less','same','more'].includes(item.sharpness)||
       !['preserved','lost'].includes(item.pleasant))throw invalid()
    const pair=pairWitness(source,child)
    if(!pair)throw invalid()
    const checked:ShotOutcome={version:1,childId:child.id,pair,goal:'sharp',preparationAndTastingConfirmed:true,
      onlyOutputChanged:true,sharpness:item.sharpness,pleasant:item.pleasant}
    if(stableJson(checked)!==stableJson(item))throw invalid()
    seen.add(child.id)
    return checked
  })
}

// A check of this recorded comparison only. Selecting a target for a new
// shot still requires the separate live context and history checks.
export function trialCheck({sharpness,pleasant}:Pick<ShotOutcome,'sharpness'|'pleasant'>){
  if(pleasant==='lost')return 'Приятные свойства стали хуже. Если исходная чашка нравилась больше, вернись к её условиям и проверь, вернулся ли приятный вкус. Пока не увеличивай выход.'
  if(sharpness!=='less')return 'Резкость не уменьшилась. Пока не увеличивай выход. Сравни чашки ещё раз при одинаковой температуре: какая приятнее?'
  return 'Если повторишь эту пробу в тех же условиях, сравни при похожей температуре: снова меньше резкости и сохранился приятный вкус? Одна пара не доказывает причину.'
}
