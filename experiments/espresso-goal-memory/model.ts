// R5 migration experiment only. Not imported by the application runtime.
import {inspectRawJsonFidelity} from '../../src/rawJsonInspection'
import {stableJson} from '../../src/sync/merge'
import {recordedPairState,preserveChoices,type PairGoal,type PreserveChoice,type GoalVerdict,type PreservedResult} from '../../src/extraction/espresso/goalPair'
import {readJournal,mergeShotJournals,appendShot,appendOutcome,type EspressoShotV1} from '../../src/extraction/espresso/shotJournal'
import type {ShotOutcome} from '../../src/extraction/espresso/shotOutcome'
import {parseEspressoBackup} from '../../src/extraction/espresso/shotBackup'

export type GoalObservation = {
  version:1; sourceId:string; childId:string; pair:string; goal:PairGoal; preserve:PreserveChoice;
  verdict:Exclude<GoalVerdict,''>; preserved:Exclude<PreservedResult,''>|null;
  preparationAndTastingConfirmed:true; onlyOutputChanged:true;
}
type Journal = ReturnType<typeof readJournal> & {goalObservations:GoalObservation[]}
const invalid=()=>Error('Несовместимый результат сравнения эспрессо; исходные данные сохранены.')
const conflict=()=>Error('Для этой пары и цели уже сохранён другой результат.')
const record=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x)
const checked=(raw:string):unknown=>{if(inspectRawJsonFidelity(raw)!=='ok')throw invalid();return JSON.parse(raw)}
const key=(entry:GoalObservation)=>stableJson([entry.sourceId,entry.childId,entry.goal,entry.preserve])
const cap=10000
function checkObservations(shots:EspressoShotV1[], entries:unknown[]):GoalObservation[]{
  if(entries.length>cap)throw invalid()
  const rows=new Map(shots.map(row=>[row.id,row])),seen=new Set<string>()
  return entries.map(item=>{
    if(!record(item)||typeof item.sourceId!=='string'||typeof item.childId!=='string')throw invalid()
    const source=rows.get(item.sourceId),child=rows.get(item.childId)
    if(!source||!child||recordedPairState(source,child).kind!=='ready')throw invalid()
    if(item.goal!=='bitter'&&item.goal!=='dry'&&item.goal!=='sweetness')throw invalid()
    const goal=item.goal,preserve=item.preserve as PreserveChoice
    if(!preserveChoices(goal).includes(preserve))throw invalid()
    const verdict=item.verdict
    if(verdict!=='better'&&verdict!=='same'&&verdict!=='worse'&&verdict!=='unknown')throw invalid()
    const preserved=item.preserved
    if(preserve==='none'?preserved!==null:preserved!=='preserved'&&preserved!=='lost'&&preserved!=='unknown')throw invalid()
    const value:GoalObservation={version:1,sourceId:source.id,childId:child.id,pair:stableJson([source,child]),goal,preserve,verdict,
      preserved:preserved as GoalObservation['preserved'],preparationAndTastingConfirmed:true,onlyOutputChanged:true}
    if(stableJson(value)!==stableJson(item)||seen.has(key(value)))throw invalid()
    seen.add(key(value));return value
  })
}
function legacyRaw(value:Pick<Journal,'shots'|'outcomes'>):string{
  return JSON.stringify(value.outcomes.length?{version:3,shots:value.shots,outcomes:value.outcomes}:
    {version:value.shots.some(s=>s.context)?2:1,shots:value.shots})
}
export function readCandidate(raw:string|null):Journal{
  const value=raw===null?null:checked(raw)
  if(!record(value)||value.version!==4)return {...readJournal(raw),goalObservations:[]}
  if(Object.keys(value).sort().join(',')!=='goalObservations,outcomes,shots,version'||!Array.isArray(value.shots)||!Array.isArray(value.outcomes)||!Array.isArray(value.goalObservations)||!value.goalObservations.length)throw invalid()
  const legacy=readJournal(legacyRaw({shots:value.shots,outcomes:value.outcomes}))
  return {...legacy,goalObservations:checkObservations(legacy.shots,value.goalObservations)}
}
function encode(value:Journal):string{
  return value.goalObservations.length?JSON.stringify({version:4,shots:value.shots,outcomes:value.outcomes,goalObservations:value.goalObservations}):legacyRaw(value)
}
function combine(local:GoalObservation[],incoming:GoalObservation[]){
  const all=new Map(local.map(o=>[key(o),o]))
  for(const item of incoming){const old=all.get(key(item));if(old&&stableJson(old)!==stableJson(item))throw conflict();all.set(key(item),item)}
  return [...all.values()]
}
export function appendObservation(raw:string|null,entry:GoalObservation):string{
  const journal=readCandidate(raw),next=combine(journal.goalObservations,checkObservations(journal.shots,[entry]))
  if(next.length===journal.goalObservations.length)return raw!
  return encode({...journal,goalObservations:checkObservations(journal.shots,next)})
}
export function mergeCandidate(localRaw:string|null,incomingRaw:string|null):string|null{
  const local=readCandidate(localRaw)
  if(incomingRaw===null)return localRaw
  const incoming=readCandidate(incomingRaw)
  const base=mergeShotJournals(localRaw===null?null:legacyRaw(local),legacyRaw(incoming))
  const merged=readJournal(base),goalObservations=checkObservations(merged.shots,combine(local.goalObservations,incoming.goalObservations))
  const result={...merged,goalObservations}
  if(stableJson(result)===stableJson(local))return localRaw
  if(localRaw===null)return incomingRaw
  return encode(result)
}
export function appendCandidateShot(raw:string|null,shot:EspressoShotV1):string{
  const old=readCandidate(raw),base=raw===null?null:legacyRaw(old),next=appendShot(base,shot)
  return next===base?raw!:encode({...readJournal(next),goalObservations:old.goalObservations})
}
export function appendCandidateOutcome(raw:string|null,outcome:ShotOutcome):string{
  const old=readCandidate(raw),base=raw===null?null:legacyRaw(old),next=appendOutcome(base,outcome)
  return next===base?raw!:encode({...readJournal(next),goalObservations:old.goalObservations})
}
// Evaluate the existing outer V5/V6 invariants on a validated legacy projection.
// This is a migration test oracle, NOT a permissive production import path.
export function readCandidateBackup(raw:string){
  const root=checked(raw)
  if(!record(root)||root.app!=='brewmate-measurements-backup'||(root.version!==5&&root.version!==6)||typeof root.espressoShots!=='string')return parseEspressoBackup(raw)
  const nested=readCandidate(root.espressoShots)
  if(!nested.goalObservations.length)return parseEspressoBackup(raw)
  const validated=parseEspressoBackup(JSON.stringify({...root,espressoShots:legacyRaw(nested)}))
  return {...validated,espressoShots:root.espressoShots}
}
