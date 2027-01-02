import type { BrewLog, Grind } from '../types'
import { hasHiddenGrindFieldsInObject, migrateGrind, sameGrinderProfile } from '../grinders/grind'
import { GRINDER_KEY, loadProfile } from '../grinders/profile'
import { stableJson } from '../sync/merge'
import { assessTasteTiming, canOpenGuidedTrial, decisionKey, readDecision, sourceKey, trialSource, switchTrialField } from './cupDecision'
import { repeatPlanFromLog } from './repeatPlan'
import { actualCupWater } from './actualWater'
import { knownWater, knownProvenance, validRoastDate } from './triedTrials'
import { hasSwitchWaterSelection } from './provenance'
import { parseActualSetting } from '../grind/setting'
import { getGrinderScale } from '../grinders/presets'

type IO = {read:(key:string)=>string|null;grinder:()=>Grind['grinder'];taste?:(key:string)=>string|null}
const defaultIO: IO = {read:key=>localStorage.getItem(key),grinder:()=>loadProfile().grinder,taste:key=>sessionStorage.getItem(key)}
const unavailable={kind:'unavailable'} as const
const plannedFields=['method','doseG','waterG','tempC','grind','steps','beanId','beanRoastDate'] as const

type DoseOnlyMethod='moccamaster'|'hario-switch'
function exactDoseOnlyStrengthPlan(cup:BrewLog,method:DoseOnlyMethod,automaticMachine=false) {
  const plan=repeatPlanFromLog(cup)
  if(!plan||cup.method!==method||!cup.recipeId||!cup.id||
    !Number.isFinite(cup.startedAt)||!Number.isFinite(cup.createdAt)||cup.createdAt<=cup.startedAt||
    (cup.updatedAt!==undefined&&cup.updatedAt!==cup.createdAt)||
    !cup.beanId?.trim()||!validRoastDate(cup.beanRoastDate)||plan.tempC<0||(!automaticMachine&&plan.tempC===0)||plan.tempC>100||
    !plan.grind?.setting||hasHiddenGrindFieldsInObject(cup.grind)||
    !knownWater(cup.waterPlan)||cup.waterTrialTarget!==undefined||
    stableJson(cup.steps)!==stableJson(plan.steps)||plan.steps.at(-1)?.pourTo!==plan.waterG||
    (method==='hario-switch'&&plan.steps.some(step=>!step.valve))||
    !knownProvenance(cup)||plannedFields.some(field=>cup.provenance?.fields?.[field]?.kind!=='recipe_snapshot')||
    cup.provenance?.fields?.durationS?.kind!=='timer'||assessTasteTiming(cup,plan).kind!=='ordinary'||
    cup.trial!==undefined||cup.reference!==undefined) return
  const {title:_title,doseG:_dose,...other}=plan
  return other
}

export function exactMoccamasterStrengthPlan(cup:BrewLog){return exactDoseOnlyStrengthPlan(cup,'moccamaster')}
// V8 uses the exact machine plan but allows the explicit automatic-temperature sentinel.
export function exactMoccamasterSweetnessPlan(cup:BrewLog){return exactDoseOnlyStrengthPlan(cup,'moccamaster',true)}
export function exactSwitchStrengthPlan(cup:BrewLog){return exactDoseOnlyStrengthPlan(cup,'hario-switch')}

/** A durable Switch record needs a literal setting in the model's own unit.
 * Preset points are not measurements; use only the declared unit/notation. */
export function exactSwitchStrengthSetting(cup:BrewLog):boolean{
  const grind=cup.grind,grinder=grind?.grinder,setting=grind?.setting
  if(!grinder?.profileId||!setting||grinder.id==='custom')return false
  const scale=getGrinderScale(grinder.id)
  if(!scale&&(grinder.id!=='eureka-drogheria'||! /^(?:\d+(?:[.,]\d+)?|[.,]\d+)\s*(?:дел\.?|делени(?:е|я|й))?$/iu.test(setting.trim())))return false
  const value=parseActualSetting(setting,scale)
  return value!==null&&value>=0&&(scale?.unit!=='кл.'||Number.isSafeInteger(value))
}


// This narrow transient comparison concerns a planned dose-only pair. The
// A matching plan is not a measured condition, and the previous goal is
// not part of the link. Legacy unknown water requires explicit attestation.
function doseOnlyStrengthReview(log:BrewLog, history:BrewLog[], method:DoseOnlyMethod, io:IO, sweetness=false) {
  if(log.method!==method)return
  try {
    if(!log.recipeId)return log.trial!==undefined||log.reference!==undefined?unavailable:undefined
    const link=io.read(sourceKey(log.recipeId))
    if(link===null)return log.trial!==undefined||log.reference!==undefined?unavailable:undefined
    const source=trialSource(log,history,()=>link)
    if(!source||history.filter(cup=>cup.id===source.id).length!==1)return unavailable
    const children=history.filter(cup=>cup.id===log.id)
    const child=children[0]
    if(children.length!==1||!child||stableJson(migrateGrind(child))!==stableJson(log)||
      source.recipeId===child.recipeId||source.createdAt>=child.startedAt)return unavailable
    let sourceTaste:string|null=null
    if(sweetness){
      // A current-session answer may veto a known different goal, never prove
      // historical intent. Absence still requires an explicit confirmation.
      sourceTaste=io.taste?.('brewmate.taste-trial.v1.'+JSON.stringify([source.id,source.createdAt]))??null
      if(sourceTaste!==null){
        const value:unknown=JSON.parse(sourceTaste)
        if(!value||typeof value!=='object'||Array.isArray(value))return unavailable
        const goal=(value as {improve?:unknown}).improve
        if(goal!==undefined&&goal!=='low-sweetness')return
      }
    }
    const before=exactDoseOnlyStrengthPlan(source,method,sweetness),after=exactDoseOnlyStrengthPlan(child,method,sweetness)
    if(!before||!after||
      !canOpenGuidedTrial(readDecision(source,io.read))||!canOpenGuidedTrial(readDecision(child,io.read)))return unavailable
    if(link===JSON.stringify([source.id,source.createdAt,'repeat']))
      return source.doseG===child.doseG&&stableJson(before)===stableJson(after)?undefined:unavailable
    if(link!==JSON.stringify([source.id,source.createdAt]))return unavailable
    const recorded=source.waterSnapshot!==undefined||child.waterSnapshot!==undefined
    if(recorded){
      const a=knownWater(method==='hario-switch'?source.waterSnapshot:actualCupWater(source)),b=knownWater(method==='hario-switch'?child.waterSnapshot:actualCupWater(child))
      if(!a||!b||stableJson(a)!==stableJson(b))return unavailable
    }
    if(sweetness){
      if(source.doseG===child.doseG)return
      // Never promote unrecorded actual water or ambiguous dial to a matched pair.
      if(!recorded)return // unknown/unknown is not a comparable sweetness pair
      if(!exactSwitchStrengthSetting(source)||!exactSwitchStrengthSetting(child))return unavailable
    }else if(Math.round(source.doseG*0.95*10)/10!==child.doseG||source.doseG<=child.doseG)return
    if(method==='hario-switch'&&switchTrialField(repeatPlanFromLog(source)!,repeatPlanFromLog(child)!)!=='doseOnlyG')return unavailable
    if(stableJson(before)!==stableJson(after)||
      !sameGrinderProfile(source.grind?.grinder,child.grind?.grinder)||
      !sameGrinderProfile(child.grind?.grinder,io.grinder()))return unavailable
    return {kind:'confirm' as const,source,actualWaterRecorded:recorded,witness:stableJson([source,child,link,io.read(GRINDER_KEY),
      io.read(decisionKey(source)),io.read(decisionKey(child)),...(sweetness?['low-sweetness',sourceTaste]:[])])}
  } catch{return unavailable}
}

export function moccamasterStrengthReview(log:BrewLog,history:BrewLog[],io:IO=defaultIO){
  return doseOnlyStrengthReview(log,history,'moccamaster',io)
}

// Legacy complete snapshots permit a transient comparison, not durable V5.
export function switchStrengthReview(log:BrewLog,history:BrewLog[],io:IO=defaultIO){
  const review=doseOnlyStrengthReview(log,history,'hario-switch',io)
  return review?.kind==='confirm'?{...review,durableWaterRecorded:review.actualWaterRecorded&&hasSwitchWaterSelection(review.source)&&hasSwitchWaterSelection(log),exactSettingRecorded:exactSwitchStrengthSetting(review.source)&&exactSwitchStrengthSetting(log)}:review
}

/** Explicit manual dose comparison for machine sweetness only. No durable
 * outcome or repeat recommendation is implied by matching recorded plans. */
export function moccamasterSweetnessDoseReview(log:BrewLog,history:BrewLog[],io:IO=defaultIO){
  return doseOnlyStrengthReview(log,history,'moccamaster',io,true)
}
