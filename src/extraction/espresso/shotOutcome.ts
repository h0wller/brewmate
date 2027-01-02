import {parseActualSetting} from '../../grind/setting'
import {getGrinderScale} from '../../grinders/presets'
import {validRoastDate} from '../../brewlog/triedTrials'
import {stableJson} from '../../sync/merge'
import type {EspressoShotV1} from './shotJournal'
import type {EspressoTrialInput} from './comparison'

export type ShotOutcome={
  version:1; childId:string; pair:string; goal:'sharp'
  preparationAndTastingConfirmed:true; onlyOutputChanged:true
  sharpness:'less'|'same'|'more'; pleasant:'preserved'|'lost'
}

// Keep V3 wire validation stable. Older journals accepted any nonempty
// dial string; reading the original verdict does not grant reuse.
function recordedContext(c:EspressoShotV1['context']){
  return !!(c?.lot&&validRoastDate(c.lot.roastDate)&&!c.lot.roastDate?.startsWith('0000')&&
    c.water&&c.grind?.grinder.profileId&&c.grind.grinder.id!=='custom'&&c.grind.setting&&
    c.machine&&c.basket&&c.temperatureC&&c.pressureBar)
}

// Only entire labels denote missing equipment. Preserve the original strings
// for exact comparisons, storage and export.
const unknownEquipment=new Set([
  'не знаю','не помню','неизвестно','неизвестна','неизвестная','не указано','не указана','нет данных',
  'unknown','not known','not specified','i don’t know',"i don't know","don't know",'n/a','?','-','—',
])
const identified=(label:string|undefined)=>!!label?.trim()&&!unknownEquipment.has(label.trim().toLowerCase().replace(/\s+/gu,' '))

export function completeShotContext(c:EspressoShotV1['context']){
  return identified(c?.machine)&&identified(c?.basket)&&readableV4Context(c)
}

// Frozen V4 reader. Old observations still require their original dial checks.
export function readableV4Context(c:EspressoShotV1['context']){
  if(!recordedContext(c)||!c?.grind?.setting)return false
  const {setting,grinder}=c.grind
  const scale=getGrinderScale(grinder.id)
  // Match sameLotPlan's exact-setting rule. Without a scale the general
  // parser accepts unrelated units; only Drogheria has manual divisions.
  if(!scale){
    const literal=grinder.id==='eureka-drogheria'
      ? /^(?:\d+(?:[.,]\d+)?|[.,]\d+)\s*(?:дел\.?|делени(?:е|я|й))?$/iu
      : /^(?:\d+(?:[.,]\d+)?|[.,]\d+)$/u
    if(!literal.test(setting.trim()))return false
  }
  const value=parseActualSetting(setting,scale)
  return value!==null&&value>=0
}

function recordedPair(a:EspressoShotV1,b:EspressoShotV1){
  const link=b.trialOf
  if(!link||link.shotId!==a.id||link.recordedAt!==a.recordedAt||a.doseG!==b.doseG||
    b.beverageG<=a.beverageG||b.beverageG>link.expectedOutputG||b.beverageG-a.beverageG>2+1e-8||
    !recordedContext(a.context)||stableJson(a.context)!==stableJson(b.context))return null
  return stableJson([a,b])
}

export function pairWitness(a:EspressoShotV1,b:EspressoShotV1){
  return completeShotContext(a.context)?recordedPair(a,b):null
}

export function outcomeDraft(a:EspressoShotV1,b:EspressoShotV1,{sharpness,pleasant,conditions}:Omit<EspressoTrialInput,'now'>){
  const pair=pairWitness(a,b)
  if(!pair||!conditions||!sharpness||sharpness==='unknown'||!pleasant||pleasant==='unknown')return null
  return {childId:b.id,pair,sharpness,pleasant}
}

export function validateOutcomes(shots:EspressoShotV1[],entries:unknown[],mode:'read'|'save'='save'):ShotOutcome[]{
  const rows=new Map(shots.map(s=>[s.id,s])),seen=new Set<string>()
  const invalid=()=>Error('Результат сравнения эспрессо не соответствует сохранённым чашкам.')
  if(entries.length>shots.length)throw invalid()
  return entries.map(entry=>{
    const item=entry as ShotOutcome
    const child=rows.get(item?.childId),source=child?.trialOf&&rows.get(child.trialOf.shotId)
    if(!source||!child||seen.has(child.id)||!['less','same','more'].includes(item.sharpness)||
       !['preserved','lost'].includes(item.pleasant))throw invalid()
    const pair=mode==='read'?recordedPair(source,child):pairWitness(source,child)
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
  if(pleasant==='lost')return 'Если исходная чашка нравилась больше, вернись к её условиям. Пока не увеличивай выход. При похожей температуре сравни: стало меньше резкости? И вернулся ли приятный вкус?'
  if(sharpness!=='less')return 'Резкость не уменьшилась. Пока не увеличивай выход. При похожей температуре сравни: стало меньше резкости? И сохранился приятный вкус?'
  return 'Если повторишь эту пробу в тех же условиях, сравни при похожей температуре: снова меньше резкости? И сохранился приятный вкус? Одна пара не доказывает причину.'
}
