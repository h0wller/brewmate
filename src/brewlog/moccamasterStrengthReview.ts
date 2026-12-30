import type { BrewLog, Grind } from '../types'
import { hasHiddenGrindFieldsInObject, migrateGrind, sameGrinderProfile } from '../grinders/grind'
import { GRINDER_KEY, loadProfile } from '../grinders/profile'
import { stableJson } from '../sync/merge'
import { assessTasteTiming, canOpenGuidedTrial, decisionKey, readDecision, sourceKey, trialSource } from './cupDecision'
import { repeatPlanFromLog } from './repeatPlan'
import { actualCupWater } from './actualWater'
import { knownWater, knownProvenance, validRoastDate } from './triedTrials'

type IO = {read:(key:string)=>string|null;grinder:()=>Grind['grinder']}
const defaultIO: IO = {read:key=>localStorage.getItem(key),grinder:()=>loadProfile().grinder}
const unavailable={kind:'unavailable'} as const
const plannedFields=['method','doseG','waterG','tempC','grind','steps','beanId','beanRoastDate'] as const

export function exactMoccamasterStrengthPlan(cup:BrewLog) {
  const plan=repeatPlanFromLog(cup)
  if(!plan||cup.method!=='moccamaster'||!cup.recipeId||!cup.id||
    !Number.isFinite(cup.startedAt)||!Number.isFinite(cup.createdAt)||cup.createdAt<=cup.startedAt||
    (cup.updatedAt!==undefined&&cup.updatedAt!==cup.createdAt)||
    !cup.beanId?.trim()||!validRoastDate(cup.beanRoastDate)||plan.tempC<=0||plan.tempC>100||
    !plan.grind?.setting||hasHiddenGrindFieldsInObject(cup.grind)||
    !knownWater(cup.waterPlan)||cup.waterTrialTarget!==undefined||
    stableJson(cup.steps)!==stableJson(plan.steps)||plan.steps.at(-1)?.pourTo!==plan.waterG||
    !knownProvenance(cup)||plannedFields.some(field=>cup.provenance?.fields?.[field]?.kind!=='recipe_snapshot')||
    cup.provenance?.fields?.durationS?.kind!=='timer'||assessTasteTiming(cup,plan).kind!=='ordinary'||
    cup.trial!==undefined||cup.reference!==undefined) return
  const {title:_title,doseG:_dose,...other}=plan
  return other
}

// This narrow transient comparison concerns a planned dose-only pair. The
// A matching plan is not a measured condition, and the previous goal is
// not part of the link. Legacy unknown water requires explicit attestation.
export function moccamasterStrengthReview(log:BrewLog, history:BrewLog[], io:IO=defaultIO) {
  if(log.method!=='moccamaster')return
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
    const before=exactMoccamasterStrengthPlan(source),after=exactMoccamasterStrengthPlan(child)
    if(!before||!after||
      !canOpenGuidedTrial(readDecision(source,io.read))||!canOpenGuidedTrial(readDecision(child,io.read)))return unavailable
    if(link===JSON.stringify([source.id,source.createdAt,'repeat']))
      return source.doseG===child.doseG&&stableJson(before)===stableJson(after)?undefined:unavailable
    if(link!==JSON.stringify([source.id,source.createdAt]))return unavailable
    const recorded=source.waterSnapshot!==undefined||child.waterSnapshot!==undefined
    if(recorded){
      const a=knownWater(actualCupWater(source)),b=knownWater(actualCupWater(child))
      if(!a||!b||stableJson(a)!==stableJson(b))return unavailable
    }
    if(Math.round(source.doseG*0.95*10)/10!==child.doseG||source.doseG<=child.doseG)return
    if(stableJson(before)!==stableJson(after)||
      !sameGrinderProfile(source.grind?.grinder,child.grind?.grinder)||
      !sameGrinderProfile(child.grind?.grinder,io.grinder()))return unavailable
    return {kind:'confirm' as const,source,actualWaterRecorded:recorded,witness:stableJson([source,child,link,io.read(GRINDER_KEY),
      io.read(decisionKey(source)),io.read(decisionKey(child))])}
  } catch{return unavailable}
}
