import type {BrewLog,Grind} from '../types'
import {GRINDER_KEY,loadProfile} from '../grinders/profile'
import {migrateGrind,sameGrinderProfile} from '../grinders/grind'
import {getGrinderScale} from '../grinders/presets'
import {parseActualSetting} from '../grind/setting'
import {stableJson} from '../sync/merge'
import {canOpenGuidedTrial,decisionKey,readDecision,sourceKey,switchTrialField,trialSource} from './cupDecision'
import {exactSwitchStrengthPlan,exactSwitchStrengthSetting} from './moccamasterStrengthReview'
import {hasSwitchWaterSelection} from './provenance'
import {repeatPlanFromLog} from './repeatPlan'
import {knownWater} from './triedTrials'

type IO={read:(key:string)=>string|null;grinder:()=>Grind['grinder'];taste:(key:string)=>string|null}
const browser:IO={read:key=>localStorage.getItem(key),grinder:()=>loadProfile().grinder,taste:key=>sessionStorage.getItem(key)}
const unavailable={kind:'unavailable'} as const

// The trial link identifies the source, never its goal. Re-read the same
// evidence at every answer, including the optional aroma assessment.
export function switchSweetnessReview(log:BrewLog,history:BrewLog[],io:IO=browser){
  if(log.method!=='hario-switch'||!log.recipeId)return
  try{
    const link=io.read(sourceKey(log.recipeId))
    if(!link)return
    const source=trialSource(log,history,()=>link)
    if(!source||link!==JSON.stringify([source.id,source.createdAt])||source.recipeId===log.recipeId)return
    const children=history.filter(row=>row.id===log.id)
    const child=children[0]
    if(children.length!==1||history.filter(row=>row.id===source.id).length!==1||
      stableJson(migrateGrind(child))!==stableJson(log)||source.createdAt>=child.startedAt)return unavailable
    const before=repeatPlanFromLog(source),after=repeatPlanFromLog(child)
    if(!before||!after||switchTrialField(before,after)!=='grind')return
    const taste=io.taste('brewmate.taste-trial.v1.'+JSON.stringify([source.id,source.createdAt]))
    if(taste!==null){
      const prior=JSON.parse(taste)
      if(!prior||typeof prior!=='object'||Array.isArray(prior))return unavailable
      if(prior.improve!==undefined&&prior.improve!=='low-sweetness')return
    }
    const a=knownWater(source.waterSnapshot),b=knownWater(child.waterSnapshot)
    const scale=getGrinderScale(source.grind?.grinder?.id)
    // Use only an explicit numeric dial range, never the suggested grind presets.
    const range=scale?.dialRange?.match(/^(\d+(?:\.\d+)?)\s*[–-]\s*(\d+(?:\.\d+)?)(?=\s|$)/)
    const settings=[source,child].map(row=>parseActualSetting(row.grind?.setting,scale))
    if(settings.some(n=>n===null||range&&(n<Number(range[1])||n>Number(range[2])))||settings[0]===settings[1])return unavailable
    if(!exactSwitchStrengthPlan(source)||!exactSwitchStrengthPlan(child)||
      !canOpenGuidedTrial(readDecision(source,io.read))||!canOpenGuidedTrial(readDecision(child,io.read))||
      !hasSwitchWaterSelection(source)||!hasSwitchWaterSelection(child)||!a||!b||stableJson(a)!==stableJson(b)||
      !sameGrinderProfile(source.grind?.grinder,child.grind?.grinder)||!sameGrinderProfile(child.grind?.grinder,io.grinder())||
      !exactSwitchStrengthSetting(source)||!exactSwitchStrengthSetting(child))return unavailable
    return {kind:'confirm' as const,source,witness:stableJson(['switch-grind-sweetness',source,child,link,taste,
      io.read(GRINDER_KEY),io.read(decisionKey(source)),io.read(decisionKey(child))])}
  }catch{return unavailable}
}
