import {switchSweetnessProof,moccaSweetnessProof} from './backupTemperatureOutcomes'
import type { BrewLog } from '../types'
import { migrateGrind } from '../grinders/grind'
import { stableJson } from '../sync/merge'
import { inspectRawJsonFidelity } from '../rawJsonInspection'
import { captureOutcomeSnapshot, freshOutcomeComparison, outcomeSnapshotsMatch, protectedRecordFor, type Snapshot } from './backupTemperatureOutcomes'
import { canonicalOutcomeWitness, outcomeDigest } from './temperatureOutcome'
import { freshStrengthOutcome } from './strengthOutcome'
import { outcomeAnchor } from './temperatureOutcomeStorage'
import { readBrewObservation } from './brewObservation'
import { analyzeBrewEvidence, type BrewOperatorObservation } from './brewEvidence'
import { assessTasteTiming, canOpenGuidedTrial, makeTrial, readDecision, sourceKey, trialSource, type TasteImprove } from './cupDecision'
import { repeatPlanFromLog, type RepeatPlan } from './repeatPlan'
import { knownWater, triedCups, triedWitness } from './triedTrials'
import { sameWaterRecord } from './waterTrial'
import { freshMoccaOutcome } from './moccamasterStrengthOutcome'
import { freshSweetnessOutcome, exactSweetnessPlan } from './sweetnessOutcome'
import { freshSwitchOutcome } from './switchStrengthOutcome'
import { hasSwitchWaterSelection } from './provenance'
import { exactMoccamasterStrengthPlan, exactMoccamasterSweetnessPlan, exactSwitchStrengthPlan, exactSwitchStrengthSetting } from './moccamasterStrengthReview'
import { actualCupWater } from './actualWater'

import { EXTRACTION_RECORDS_KEY, parseExtractionSnapshot } from '../extraction/storedHistoryReader'
import { planDosesComparable } from './repeatDose'

const PREFIX='brewmate.temperature-outcome.'
const EXTRA=['brewmate.recipes.v1','brewmate.beans.v1','brewmate.water-profiles.v1',EXTRACTION_RECORDS_KEY]
type StoredRecord=NonNullable<ReturnType<typeof protectedRecordFor>>
type MemoryRecord=Exclude<StoredRecord['record'],{version:4|5|7|8}>
const legacyEntry=(entry:{key:string;stored:StoredRecord|undefined}):entry is {key:string;stored:StoredRecord & {record:MemoryRecord}}=>!!entry.stored&&entry.stored.record.version!==4&&entry.stored.record.version!==5&&entry.stored.record.version!==7&&entry.stored.record.version!==8
const sameAnchor=(row:BrewLog,a:MemoryRecord['pair']['source'])=>row.id===a.logId&&row.createdAt===a.createdAt&&row.startedAt===a.startedAt
const samePlan=(a:RepeatPlan,b:RepeatPlan)=>stableJson({...a,title:b.title})===stableJson(b)
const none={kind:'none'} as const, blocked={kind:'blocked'} as const, conflict={kind:'conflict'} as const, waiting={kind:'waiting'} as const, otherGoal={kind:'other-goal'} as const
const parse=(raw:string)=>{if(inspectRawJsonFidelity(raw)!=='ok')throw Error('Unconfirmed raw data');return JSON.parse(raw)}
type OtherGoalProof={key:string;canonical:string;digest:string}
type MemoryCandidate={kind:'candidate';otherGoalProofs:readonly OtherGoalProof[];snapshot:Snapshot;key:string;record:StoredRecord['record'];source:BrewLog;child:BrewLog;current:BrewLog;canonical:string;seen:string;operatorWitness:string}
export type TemperatureMemory=typeof none|typeof blocked|typeof conflict|typeof waiting|typeof otherGoal|MemoryCandidate

/** Transient exact capture. Additional recipe/lot/profile bytes are used only
 * for this live reaffirmation; no copies are persisted. */
export function captureTemperatureMemory(store:Pick<Storage,'length'|'key'|'getItem'>):Map<string,string>{
  const extra=EXTRA.map(key=>[key,store.getItem(key)] as const)
  const snapshot=captureOutcomeSnapshot(store)
  for(const [key,raw] of extra){if(store.getItem(key)!==raw)throw Error('Changed data');if(raw!==null)snapshot.set(key,raw)}
  return snapshot
}

function canonicalFor(record:MemoryRecord,snapshot:Snapshot){
  if(record.version===6)return freshSweetnessOutcome(record.pair,record.answers,snapshot)?.canonical
  if(record.version===3)return freshStrengthOutcome(record.pair,record.answers,snapshot)?.canonical
  const comparison=freshOutcomeComparison(record.pair,record.answers,snapshot)
  return comparison&&canonicalOutcomeWitness(comparison.basis)
}
const memoryGoal=(goal:TasteImprove|undefined)=>goal==='bitter'||goal==='astringent'||goal==='too-strong'||goal==='low-sweetness'

/** Separate machine lane: verified prior dose or Switch grind comparison, authentic repeat,
 * identical recorded actual water, exact plan and fresh user re-attestation.
 * It never consults V60 flow reports or their outcome history. */
function prepareMachineMemory(log:BrewLog,goal:TasteImprove|undefined,observation:BrewOperatorObservation,snapshot:Snapshot):TemperatureMemory{
  const isSwitch=log.method==='hario-switch',version=goal==='low-sweetness'?(isSwitch?7:8):isSwitch?5:4
  if((log.method!=='moccamaster'&&!isSwitch)||(goal!=='low-sweetness'&&goal!=='too-strong')||!log.recipeId)return none
  const get=(k:string)=>snapshot.get(k)??null
  try{
    const linkRaw=get(sourceKey(log.recipeId))
    if(linkRaw===null)return none
    const link=parse(linkRaw)
    if(!Array.isArray(link)||link.length!==3||link[2]!=='repeat')return none
    const entries=[...snapshot].filter(([key])=>key.startsWith(PREFIX))
    if(!entries.length)return none
    const parsed=entries.map(([key,raw])=>({key,stored:protectedRecordFor({key,raw})}))
    if(parsed.some(item=>!item.stored))return blocked
    const matched=parsed.filter(item=>item.stored?.record.version===version&&item.stored.record.pair.source.logId===link[0]&&item.stored.record.pair.source.createdAt===link[1])
    if(!matched.length)return none
    if(observation.finish==='timer-left-running'||observation.flow==='slow'||observation.flow==='fast')return blocked
    if(matched.length!==1)return conflict
    const {key,stored}=matched[0],record=stored?.record
    if((record?.version!==4&&record?.version!==5&&record?.version!==7&&record?.version!==8)||record.version!==version||stored?.lifecycle!=='active')return blocked
    const fresh=(record.version===7||record.version===8)?(()=>{
      let canonical:string|undefined
      if(record.version===7){const {witness:_witness,...facts}=record;canonical=switchSweetnessProof(facts,key,snapshot)}
      else {const {witness:_witness,...facts}=record;canonical=moccaSweetnessProof(facts,key,snapshot)}
      return canonical?{canonical}:undefined
    })():record.version===5?freshSwitchOutcome(record.pair,record.attestation,snapshot):freshMoccaOutcome(record.pair,record.attestation,snapshot)
    if(!fresh)return blocked
    const rows=parse(get('brewmate.logs.v1')??'[]') as BrewLog[],deleted=parse(get('brewmate.deleted.v1')??'{}') as Record<string,number>
    const live=rows.filter(row=>!Object.hasOwn(deleted,row.id)||deleted[row.id]<row.createdAt&&deleted[row.id]<(row.updatedAt??0))
    const find=(anchor:MemoryRecord['pair']['source'])=>live.find(row=>sameAnchor(row,anchor))
    const source=find(record.pair.source),child=find(record.pair.child),current=find(outcomeAnchor(log))
    if(!source||!child||!current||source.id===current.id||child.id===current.id||child.createdAt>=current.startedAt||record.recordedAt>=current.startedAt||
      stableJson(migrateGrind(current))!==stableJson(log)||trialSource(current,live,get)?.id!==source.id||linkRaw!==JSON.stringify([source.id,source.createdAt,'repeat'])||!canOpenGuidedTrial(readDecision(current,get)))return blocked
    if(!planDosesComparable(parseExtractionSnapshot(get(EXTRACTION_RECORDS_KEY)),source,child,current))return blocked
    const n=repeatPlanFromLog(current),s=repeatPlanFromLog(source),c=repeatPlanFromLog(child)
    if(!n||!s||!c||!(isSwitch?exactSwitchStrengthPlan(current):record.version===8?exactMoccamasterSweetnessPlan(current):exactMoccamasterStrengthPlan(current))||!samePlan(n,s)||assessTasteTiming(current,n).kind!=='ordinary'||current.waterTrialTarget)return blocked
    if(isSwitch&&(!hasSwitchWaterSelection(current)||!exactSwitchStrengthSetting(current)))return blocked
    if(record.version===8&&!exactSwitchStrengthSetting(current))return blocked
    const actual=knownWater(isSwitch?current.waterSnapshot:actualCupWater(current)),prior=knownWater(isSwitch?source.waterSnapshot:actualCupWater(source))
    if(actual&&prior&&!sameWaterRecord(actual,prior))return none
    if(!actual||!prior||!sameWaterRecord(actual,prior)||!sameWaterRecord(current.waterPlan,actual)||!sameWaterRecord(source.waterPlan,prior))return blocked
    const beans=parse(get('brewmate.beans.v1')??'[]')
    if(!Array.isArray(beans)||!n.beanId||Object.hasOwn(deleted,n.beanId))return blocked
    const lot=beans.filter(item=>item&&item.id===n.beanId)
    if(lot.length!==1||lot[0].roastDate!==n.beanRoastDate)return blocked
    if(record.version===7||record.version===8){
      if(record.result!=='better'||record.aroma!=='preserved')return blocked
      // Never choose between competing observations for the same physical baseline.
      for(const item of parsed){
        const other=item.stored?.record
        if(other?.version!==record.version||item.key===key)continue
        const baseline=find(other.pair.source)
        if(!baseline){
          if(deleted[other.pair.source.logId]>=other.pair.source.createdAt)continue
          return blocked
        }
        const plan=repeatPlanFromLog(baseline)
        if(plan&&samePlan(plan,s)&&sameWaterRecord(baseline.waterSnapshot,prior))return conflict
      }
    }
    const proposed=record.version===7?makeTrial(n,child.grind!.setting!,'preview',0,'grind',n.grind?.grinder,actual):makeTrial(n,child.doseG,'preview',0,isSwitch?'doseOnlyG':'doseG',n.grind?.grinder,actual)
    const proposedPlan=proposed&&repeatPlanFromLog(proposed)
    if(!proposedPlan||!samePlan(proposedPlan,c))return blocked
    // Existing triedCups intentionally excludes Moccamaster. The strict S/C/N
    // anchors above establish this machine-specific lineage; retain the
    // existing recipe writer's actual duplicate witness instead of inventing it.
    return {kind:'candidate',otherGoalProofs:[],snapshot,key,record,source,child,current,canonical:fresh.canonical,operatorWitness:stableJson([current,linkRaw,observation]),seen:triedWitness(triedCups(proposedPlan,current,live,get))}
  }catch{return blocked}
}

/** A single genuine repeat lineage; never search for an unrelated winner or
 * count old outcomes as current sensory/physical evidence. */
export function prepareTemperatureMemory(log:BrewLog,goal:TasteImprove|undefined,observation:BrewOperatorObservation,snapshot:Snapshot):TemperatureMemory{
  if(log.method==='moccamaster'||log.method==='hario-switch')return prepareMachineMemory(log,goal,observation,snapshot)
  if(log.method!=='v60'||!memoryGoal(goal)||!log.recipeId)return none
  const version=goal==='bitter'?1:goal==='astringent'?2:goal==='low-sweetness'?6:3
  const get=(key:string)=>snapshot.get(key)??null
  try{
    const linkRaw=get(sourceKey(log.recipeId))
    if(linkRaw===null)return none
    const link=parse(linkRaw)
    if(!Array.isArray(link)||link.length!==3||link[2]!=='repeat')return none
    const linkedOutcomes=[...snapshot].filter(([key])=>key.startsWith(PREFIX))
    if(!linkedOutcomes.length)return none
    const allParsed=linkedOutcomes.map(([key,raw])=>({key,stored:protectedRecordFor({key,raw})}))
    if(allParsed.some(item=>!item.stored))return blocked
    // Recognized machine/Switch records are not V60 history. Malformed outcomes still block.
    const parsed=allParsed.filter(legacyEntry)
    // All opaque records still block. Another goal is never a candidate;
    // preserve its separate canonical/digest proof when using requested history.
    const otherGoalProofs:OtherGoalProof[]=[]
    for(const {key,stored} of parsed){
      if(stored!.record.version===version)continue
      const record=stored!.record
      const canonical=stored!.lifecycle==='active'&&canonicalFor(record,snapshot)
      if(!canonical)return blocked
      otherGoalProofs.push({key,canonical,digest:record.witness.digest})
    }
    const linked=parsed.filter(item=>item.stored!.record.pair.source.logId===link[0]&&item.stored!.record.pair.source.createdAt===link[1])
    const matched=linked.filter(item=>item.stored!.record.version===version)
    // A known other-goal-only lineage cannot silently turn into a dry numeric
    // trial. This is abstention, not a claim that the other taste is dryness.
    // Preserve the established bitter absence path exactly.
    if(!matched.length)return goal==='astringent'&&linked.length?otherGoal:none
    if(matched.length!==1)return version===3?conflict:blocked
    const {key,stored}=matched[0]
    const record=stored!.record
    if(record.version!==version||record.pair.goal!==goal||stored!.lifecycle!=='active'||
       (goal==='bitter'&&record.result!=='better'&&record.result!=='worse'))return blocked
    const canonical=canonicalFor(record,snapshot)
    if(!canonical)return blocked
    // The shared fresh comparison validated the complete raw parent set,
    // tombstones and old exact plan/sidecar shape before returning its basis.
    const rows=parse(get('brewmate.logs.v1')??'[]') as BrewLog[]
    const deleted=parse(get('brewmate.deleted.v1')??'{}') as Record<string,number>
    const covered=(row:BrewLog)=>Object.hasOwn(deleted,row.id)&&deleted[row.id]>=row.createdAt
    const live=rows.filter(row=>!covered(row))
    const find=(anchor:MemoryRecord['pair']['source'])=>live.find(row=>sameAnchor(row,anchor))
    const source=find(record.pair.source),child=find(record.pair.child),current=find(outcomeAnchor(log))
    if(!source||!child||!current||source.id===current.id||child.id===current.id||child.createdAt>current.startedAt||record.recordedAt>current.startedAt||(goal==='astringent'&&record.recordedAt===current.startedAt)||(version===3&&(child.createdAt===current.startedAt||record.recordedAt===current.startedAt))||
       stableJson(migrateGrind(current))!==stableJson(log)||trialSource(current,live,get)?.id!==source.id||
       linkRaw!==JSON.stringify([source.id,source.createdAt,'repeat'])||!canOpenGuidedTrial(readDecision(current,get)))return blocked
    if(!planDosesComparable(parseExtractionSnapshot(get(EXTRACTION_RECORDS_KEY)),source,child,current))return blocked
    const n=repeatPlanFromLog(current),s=repeatPlanFromLog(source),c=repeatPlanFromLog(child)
    if(!n||!s||!c||!samePlan(n,s)||assessTasteTiming(current,n).kind!=='ordinary'||current.waterTrialTarget)return blocked
    // An initially different, fully known actual water record is a new
    // context, not a negative result from the old strength experiment.
    if(version===3&&knownWater(current.waterSnapshot)&&knownWater(source.waterSnapshot)&&
       !sameWaterRecord(current.waterSnapshot,source.waterSnapshot))return none
    if(!sameWaterRecord(current.waterPlan,current.waterSnapshot))return blocked
    if(version===6&&(!exactSweetnessPlan(current)||record.recordedAt>=current.startedAt||child.createdAt>=current.startedAt))return blocked
    // Do not infer the lot from a matching name or resurrect a deleted lot.
    const beans=parse(get('brewmate.beans.v1')??'[]')
    if(!Array.isArray(beans)||!n.beanId||Object.hasOwn(deleted,n.beanId))return blocked
    const beanMatches=beans.filter(item=>item&&item.id===n.beanId)
    if(beanMatches.length!==1||beanMatches[0].roastDate!==n.beanRoastDate)return blocked
    const compare=(plan:RepeatPlan,row:BrewLog)=>triedCups(plan,current,live,get).some(match=>sameAnchor(match,outcomeAnchor(row)))
    if(!compare(n,source)||!compare(c,child))return blocked
    const proposed=makeTrial(n,version===3?child.doseG:child.tempC,'preview',0,version===3?'doseG':'tempC',n.grind?.grinder,current.waterSnapshot)
    const proposedPlan=proposed&&repeatPlanFromLog(proposed)
    if(!proposedPlan||!samePlan(proposedPlan,c))return blocked
    const saved=readBrewObservation(current,{store:{getItem:get},readLogs:()=>rows,readDeleted:()=>deleted})
    if(saved.kind==='unavailable')return blocked
    const actual=saved.kind==='saved'?saved.record.answers:null
    const compatible=(answers:typeof actual)=>!answers||(!answers.flow||answers.flow==='normal')&&(!answers.finish||answers.finish==='with-timer')&&
      (answers.pourCount===undefined||observation.pourCount===undefined||answers.pourCount===observation.pourCount)&&
      (answers.pouringDurationS===undefined||observation.pouringDurationS===undefined||answers.pouringDurationS===observation.pouringDurationS)
    // An unsaved blank draft is not an explicit correction or clearance of
    // a known retained report. Test both independent evidence layers.
    if(!compatible(actual)||analyzeBrewEvidence(current,{observation}).pourCountMismatch||
       (actual&&analyzeBrewEvidence(current,{observation:actual}).pourCountMismatch)||
       (observation.finish&&observation.finish!=='with-timer')||
       (record.answers.pourCount!==null&&[observation.pourCount,actual?.pourCount].some(value=>value!==undefined&&value!==record.answers.pourCount))||
       (record.answers.pouringDurationS!==null&&[observation.pouringDurationS,actual?.pouringDurationS].some(value=>value!==undefined&&value!==record.answers.pouringDurationS)))return blocked
    if(observation.flow===undefined)return waiting
    if(observation.flow!=='normal')return blocked
    return {kind:'candidate',otherGoalProofs,snapshot,key,record,source,child,current,canonical,operatorWitness:stableJson(observation),seen:triedWitness(triedCups(proposedPlan,current,live,get))}
  }catch{return blocked}
}

export function readTemperatureMemory(log:BrewLog,goal:TasteImprove|undefined,observation:BrewOperatorObservation):TemperatureMemory{
  if(!log.recipeId||((log.method==='moccamaster'||log.method==='hario-switch')?goal!=='too-strong'&&goal!=='low-sweetness':log.method!=='v60'||!memoryGoal(goal)))return none
  try{const raw=localStorage.getItem(sourceKey(log.recipeId));if(raw===null)return none
    const link=parse(raw);if(!Array.isArray(link)||link.length!==3||link[2]!=='repeat')return none
    return prepareTemperatureMemory(log,goal,observation,captureTemperatureMemory(localStorage))
  }catch{return blocked}
}

/** A digest is checked outside the mutation gate. Recheck all raw bytes and
 * actual comparator under the gate again before confirmation or action. */
const verifiedCandidates=new WeakMap<MemoryCandidate,{canonical:string;digest:string;otherGoalProofs:string}>()
export async function verifyTemperatureMemory(candidate:MemoryCandidate,subtle:SubtleCrypto):Promise<boolean>{
  const canonical=candidate.canonical,digest=candidate.record.witness.digest
  const others=candidate.otherGoalProofs.map(proof=>({...proof})),otherGoalProofs=stableJson(others)
  verifiedCandidates.delete(candidate)
  try{
    const verifiedOthers=await Promise.all(others.map(async proof=>await outcomeDigest(proof.canonical,subtle)===proof.digest))
    const valid=verifiedOthers.every(Boolean)&&await outcomeDigest(canonical,subtle)===digest&&candidate.canonical===canonical&&candidate.record.witness.digest===digest&&stableJson(candidate.otherGoalProofs)===otherGoalProofs
    if(valid)verifiedCandidates.set(candidate,{canonical,digest,otherGoalProofs})
    return valid
  }catch{return false}
}
export function temperatureMemoryStillCurrent(candidate:MemoryCandidate,log:BrewLog,goal:TasteImprove|undefined,
  observation:BrewOperatorObservation,snapshot:Snapshot):boolean{
  const proof=verifiedCandidates.get(candidate)
  if(!proof||proof.canonical!==candidate.canonical||proof.digest!==candidate.record.witness.digest||proof.otherGoalProofs!==stableJson(candidate.otherGoalProofs)||!outcomeSnapshotsMatch(candidate.snapshot,snapshot))return false
  const current=prepareTemperatureMemory(log,goal,observation,snapshot)
  return current.kind==='candidate'&&current.key===candidate.key&&current.canonical===candidate.canonical&&stableJson(current.otherGoalProofs)===proof.otherGoalProofs&&current.seen===candidate.seen&&current.operatorWitness===candidate.operatorWitness&&
    stableJson(current.current)===stableJson(candidate.current)&&stableJson(current.record)===stableJson(candidate.record)
}
