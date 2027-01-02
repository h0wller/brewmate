import {stableJson} from '../../sync/merge'
import {recordedPairState,preserveChoices,type PairGoal,type PreserveChoice,type GoalVerdict,type PreservedResult,type GoalComparisonInput} from './goalPair'
import type {EspressoShotV1} from './shotJournal'

export type GoalObservation = {
  version:1; sourceId:string; childId:string; pair:string; goal:PairGoal; preserve:PreserveChoice;
  verdict:Exclude<GoalVerdict,''>; preserved:Exclude<PreservedResult,''>|null;
  preparationAndTastingConfirmed:true; onlyOutputChanged:true;
}
const invalid=()=>Error('Несовместимый результат сравнения эспрессо; исходные данные сохранены.')
const conflict=()=>Error('Для этой пары и цели уже сохранён другой результат.')
const record=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x)
export const goalObservationKey=(entry:GoalObservation)=>stableJson([entry.sourceId,entry.childId,entry.goal,entry.preserve])
const cap=10000
export function validateGoalObservations(shots:EspressoShotV1[], entries:unknown[],mode:'read'|'compare'='compare'):GoalObservation[]{
  if(entries.length>cap)throw invalid()
  const rows=new Map(shots.map(row=>[row.id,row])),seen=new Set<string>()
  return entries.map(item=>{
    if(!record(item)||typeof item.sourceId!=='string'||typeof item.childId!=='string')throw invalid()
    const source=rows.get(item.sourceId),child=rows.get(item.childId)
    if(!source||!child||recordedPairState(source,child,mode).kind!=='ready')throw invalid()
    if(item.goal!=='bitter'&&item.goal!=='dry'&&item.goal!=='sweetness')throw invalid()
    const goal=item.goal,preserve=item.preserve as PreserveChoice
    if(!preserveChoices(goal).includes(preserve))throw invalid()
    const verdict=item.verdict
    if(verdict!=='better'&&verdict!=='same'&&verdict!=='worse'&&verdict!=='unknown')throw invalid()
    const preserved=item.preserved
    if(preserve==='none'?preserved!==null:preserved!=='preserved'&&preserved!=='lost'&&preserved!=='unknown')throw invalid()
    const value:GoalObservation={version:1,sourceId:source.id,childId:child.id,pair:stableJson([source,child]),goal,preserve,verdict,
      preserved:preserved as GoalObservation['preserved'],preparationAndTastingConfirmed:true,onlyOutputChanged:true}
    if(stableJson(value)!==stableJson(item)||seen.has(goalObservationKey(value)))throw invalid()
    seen.add(goalObservationKey(value));return value
  })
}

// An identical observation can be restored twice; a conflicting one is never overwritten.
export function combineGoalObservations(local:GoalObservation[],incoming:GoalObservation[]){
  const all=new Map(local.map(o=>[goalObservationKey(o),o]))
  for(const item of incoming){
    const old=all.get(goalObservationKey(item))
    if(old&&stableJson(old)!==stableJson(item))throw conflict()
    all.set(goalObservationKey(item),item)
  }
  if(all.size>cap)throw invalid()
  return [...all.values()]
}

/** The form supplies explicit choices and confirmation; no TDS-derived taste. */
export function goalObservationDraft(source:EspressoShotV1|null,child:EspressoShotV1,input:Omit<GoalComparisonInput,'pair'>):GoalObservation|null{
  const {goal,preserve,preserved,verdict,confirmed}=input
  if(!source||!confirmed||recordedPairState(source,child).kind!=='ready'||!goal||!preserve||!verdict||
    !preserveChoices(goal).includes(preserve)||(preserve!=='none'&&!preserved))return null
  return {version:1,sourceId:source.id,childId:child.id,pair:stableJson([source,child]),goal,preserve,verdict,
    preserved:preserve==='none'?null:preserved as Exclude<PreservedResult,''>,preparationAndTastingConfirmed:true,onlyOutputChanged:true}
}
