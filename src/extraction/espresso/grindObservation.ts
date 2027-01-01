import {stableJson} from '../../sync/merge'
import {parseActualSetting} from '../../grind/setting'
import {getGrinderScale} from '../../grinders/presets'
import {sameGrinderProfile} from '../../grinders/grind'
import {completeShotContext} from './shotOutcome'
import {preserveChoices,type GoalVerdict,type PairGoal,type PreserveChoice,type PreservedResult} from './goalPair'
import type {EspressoShotV1} from './shotJournal'

export type GrindObservation = {
  version:1; sourceId:string; childId:string; pair:string; changed:'grind';
  goal:PairGoal; preserve:PreserveChoice; verdict:Exclude<GoalVerdict,''>;
  preserved:Exclude<PreservedResult,''>|null; preparationAndTastingConfirmed:true;
}
const invalid=()=>Error('Несовместимый результат сравнения эспрессо по помолу; исходные данные сохранены.')
const conflict=()=>Error('Для этой пары и цели уже сохранён другой результат.')
const record=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x)
export const grindObservationKey=(entry:GrindObservation)=>stableJson([entry.sourceId,entry.childId,entry.goal,entry.preserve])
const cap=10000

function withoutSetting(shot:EspressoShotV1){
  const c=shot.context!
  const {setting:_setting,...grind}=c.grind!
  return {...c,grind}
}

// V5 freezes the documented R8 single-grind comparison rules. Later
// recommendation changes must not silently reinterpret stored observations.
function validGrindPair(source:EspressoShotV1,child:EspressoShotV1){
  if(source.id===child.id||source.recordedAt>=child.recordedAt)return false
  if(!completeShotContext(source.context)||!completeShotContext(child.context))return false
  if(source.doseG!==child.doseG||source.beverageG!==child.beverageG)return false
  if(stableJson(withoutSetting(source))!==stableJson(withoutSetting(child)))return false
  const grinder=source.context!.grind!.grinder
  // Durable observations need an identified physical profile, not only a catalogue label or an unknown model ID.
  if(!sameGrinderProfile(grinder,child.context!.grind!.grinder))return false
  const scale=getGrinderScale(grinder.id)
  const before=parseActualSetting(source.context!.grind!.setting,scale)
  const after=parseActualSetting(child.context!.grind!.setting,scale)
  return before!==null&&after!==null&&before!==after
}

export function validateGrindObservations(shots:EspressoShotV1[],entries:unknown[]):GrindObservation[]{
  if(entries.length>cap)throw invalid()
  const rows=new Map(shots.map(row=>[row.id,row])),seen=new Set<string>()
  return entries.map(item=>{
    if(!record(item)||typeof item.sourceId!=='string'||typeof item.childId!=='string')throw invalid()
    const source=rows.get(item.sourceId),child=rows.get(item.childId)
    if(!source||!child||!validGrindPair(source,child))throw invalid()
    const goal=item.goal
    if(goal!=='bitter'&&goal!=='dry'&&goal!=='sweetness')throw invalid()
    const preserve=item.preserve as PreserveChoice
    if(!preserveChoices(goal).includes(preserve))throw invalid()
    const verdict=item.verdict
    if(verdict!=='better'&&verdict!=='same'&&verdict!=='worse'&&verdict!=='unknown')throw invalid()
    const preserved=item.preserved
    if(preserve==='none'?preserved!==null:preserved!=='preserved'&&preserved!=='lost'&&preserved!=='unknown')throw invalid()
    const value:GrindObservation={version:1,sourceId:source.id,childId:child.id,pair:stableJson([source,child]),changed:'grind',
      goal,preserve,verdict,preserved:preserved as GrindObservation['preserved'],preparationAndTastingConfirmed:true}
    if(stableJson(value)!==stableJson(item)||seen.has(grindObservationKey(value)))throw invalid()
    seen.add(grindObservationKey(value));return value
  })
}

// An identical observation can be restored twice; a conflicting one is never overwritten.
export function combineGrindObservations(local:GrindObservation[],incoming:GrindObservation[]){
  const all=new Map(local.map(o=>[grindObservationKey(o),o]))
  for(const item of incoming){
    const old=all.get(grindObservationKey(item))
    if(old&&stableJson(old)!==stableJson(item))throw conflict()
    all.set(grindObservationKey(item),item)
  }
  if(all.size>cap)throw invalid()
  return [...all.values()]
}
