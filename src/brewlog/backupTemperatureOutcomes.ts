import {parseMoccaSweetnessOutcome,verifyMoccaSweetnessOutcome,moccaSweetnessCanonical,type MoccaSweetnessOutcome} from './moccamasterSweetnessOutcome'
import {switchSweetnessCanonical,type SwitchSweetnessOutcome,parseSwitchSweetnessOutcome,verifySwitchSweetnessOutcome} from './switchSweetnessOutcome'
import { parseBackupJson, MAX_BACKUP_FILE_BYTES } from '../backup'
import { readPersonalBackup, planPersonalRestore } from '../backupPersonal'
import { readObservationImport } from './backupObservations'
import { inspectRawJsonFidelity, RAW_JSON_MAX_LENGTH } from '../rawJsonInspection'
import type { BrewLog, GrinderProfile, Recipe } from '../types'
import { migrateGrind } from '../grinders/grind'
import { sanitizeProfile } from '../grinders/profile'
import { stableJson, sanitizeData, wouldDiscardOpaqueCurveEvidence } from '../sync/merge'
import { logForStorage } from './grindSource'
import { retainsOpaqueCupFields } from './opaqueFields'
import { brewObservationKey, readBrewObservation } from './brewObservation'
import { decisionKey, decisions, sourceKey } from './cupDecision'
import { repeatPlanFromLog } from './repeatPlan'
import { dryTemperatureReview, temperatureReview } from './temperatureReview'
import { canonicalOutcomeWitness, outcomeDigest, outcomeKey, parseGoalTemperatureOutcome, type AnyTemperatureOutcome, type TemperatureOutcome,
  type OutcomeBasis } from './temperatureOutcome'
import { parseStrengthOutcome, verifyStrengthOutcome } from './strengthOutcome'
import { parseMoccaOutcome, verifyMoccaOutcome } from './moccamasterStrengthOutcome'
import { parseSweetnessOutcome, verifySweetnessOutcome } from './sweetnessOutcome'
import { parseSwitchOutcome, verifySwitchOutcome } from './switchStrengthOutcome'

/** Inert Stage 2 adapter. The ordinary backup UI is NOT wired to this. */
const FIELD='temperatureOutcomes'
const APP='brewmate-measurements-backup'
const LOGS='brewmate.logs.v1', DELETED='brewmate.deleted.v1', GRINDER='brewmate.grinder.v1'
const PREFIX='brewmate.temperature-outcome.'
const DEPENDENCIES=['brewmate.decision.v1.','brewmate.trial-source.v1.','brewmate.observation.']
const ENTRY_LIMIT=16*1024, SECTION_LIMIT=1024*1024
type Lifecycle='active'|'dormant'|'archived'
type RawEntry={key:string;raw:string}
export type OutcomeSection={version:1;active:RawEntry[];archived:RawEntry[];recovery:RawEntry[]}
export type Snapshot=ReadonlyMap<string,string>
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&[Object.prototype,null].includes(Object.getPrototypeOf(v))
const exact=(v:Record<string,unknown>,keys:string[])=>Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k))
const time=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&!Object.is(v,-0)
const id=(v:unknown):v is string=>typeof v==='string'&&!!v.trim()&&!Object.hasOwn(Object.prototype,v)
const read=(snapshot:Snapshot,key:string)=>snapshot.get(key)??null
const fail=()=>new Error('Результаты сравнения Enso или их исходные данные не подтверждены. Импорт остановлен; сохраните файл.')
const size=(s:string)=>new TextEncoder().encode(s).length
const json=(s:string)=>{if(inspectRawJsonFidelity(s)!=='ok')throw fail();return JSON.parse(s) as unknown}
const isDependency=(key:string)=>[LOGS,DELETED,GRINDER].includes(key)||DEPENDENCIES.some(prefix=>key.startsWith(prefix))
const relevant=(key:string)=>isDependency(key)||key.startsWith(PREFIX)
const rawEntries=(snapshot:Snapshot)=>[...snapshot].filter(([key])=>key.startsWith(PREFIX)).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([key,raw])=>({key,raw}))
const sameSnapshot=(a:Snapshot,b:Snapshot)=>a.size===b.size&&[...a].every(([key,raw])=>b.get(key)===raw)

/** Single local blob: original kernel raw enclosed with immutable version and
 * monotone lifecycle. No separate marker write or unanchored local record. */
export function storedOutcomeRaw(recordRaw:string,lifecycle:Lifecycle):string {
  const raw=JSON.stringify({version:1,lifecycle,recordRaw})
  if(!parseStoredOutcome(raw))throw fail()
  return raw
}
function parseStoredEnvelope(raw:string):{lifecycle:Lifecycle;recordRaw:string}|undefined {
  try {
    if(size(raw)>ENTRY_LIMIT)return
    const v=json(raw)
    if(!object(v)||!exact(v,['version','lifecycle','recordRaw'])||v.version!==1||
      (v.lifecycle!=='active'&&v.lifecycle!=='dormant'&&v.lifecycle!=='archived')||typeof v.recordRaw!=='string')return
    return {lifecycle:v.lifecycle,recordRaw:v.recordRaw}
  } catch {return undefined}
}
function parseStoredOutcome(raw:string):{lifecycle:Lifecycle;record:AnyTemperatureOutcome;recordRaw:string}|undefined {
  const envelope=parseStoredEnvelope(raw)
  const record=envelope&&parseGoalTemperatureOutcome(envelope.recordRaw)
  if(envelope&&record)return {...envelope,record}
}
export function recordFor(entry:RawEntry){
  const value=parseStoredOutcome(entry.raw)
  return value&&outcomeKey(value.record.pair)===entry.key?value:undefined
}
// The old goal-specific recordFor remains deliberately unchanged for all
// legacy historical/save consumers. The protected backup and memory boundaries
// recognize the strict inner V3 wire, never a markerless record.
export function protectedRecordFor(entry:RawEntry){
  const legacy=recordFor(entry)
  if(legacy)return legacy
  const envelope=parseStoredEnvelope(entry.raw)
  const record=envelope&&(parseStrengthOutcome(envelope.recordRaw,entry.key)??parseMoccaOutcome(envelope.recordRaw,entry.key)??parseSwitchOutcome(envelope.recordRaw,entry.key)??parseSweetnessOutcome(envelope.recordRaw,entry.key)??parseSwitchSweetnessOutcome(envelope.recordRaw,entry.key)??parseMoccaSweetnessOutcome(envelope.recordRaw,entry.key))
  if(envelope&&record)return {...envelope,record}
}
type Parents={logs:BrewLog[];deleted:Record<string,number>;grinder:GrinderProfile['grinder']}
function parents(snapshot:Snapshot):Parents {
  const logs=json(read(snapshot,LOGS)??'[]'),deleted=json(read(snapshot,DELETED)??'{}')
  const profile=json(read(snapshot,GRINDER)??'null')
  if(!Array.isArray(logs)||logs.some(row=>!object(row)||!id(row.id)||!time(row.createdAt)||!time(row.startedAt)||
      (row.updatedAt!==undefined&&!time(row.updatedAt)))||new Set(logs.map(row=>row.id)).size!==logs.length||
      !object(deleted)||Object.entries(deleted).some(([key,value])=>!id(key)||!time(value))||wouldDiscardOpaqueCurveEvidence({logs}))throw fail()
  for(const entry of logs){
    if(retainsOpaqueCupFields(entry,undefined))continue
    const [projected]=sanitizeData({logs:[entry]}).logs
    if(!retainsOpaqueCupFields(entry,projected?logForStorage(projected):undefined))throw fail()
  }
  const normalized=sanitizeProfile(profile)
  // Never infer a usable grinder from a malformed projection.
  const grinder=object(profile)&&stableJson(profile)===stableJson(normalized)?normalized.grinder:undefined
  return {logs,deleted:deleted as Record<string,number>,grinder}
}
export function moccaSweetnessProof(facts:Omit<MoccaSweetnessOutcome,'witness'>,key:string,snapshot:Snapshot){
  return moccaSweetnessCanonical(facts,key,snapshot,parents(snapshot))
}
export function switchSweetnessProof(facts:Omit<SwitchSweetnessOutcome,'witness'>,key:string,snapshot:Snapshot){
  return switchSweetnessCanonical(facts,key,snapshot,parents(snapshot))
}
const covered=(p:Parents,a:TemperatureOutcome['pair']['source'])=>Object.hasOwn(p.deleted,a.logId)&&p.deleted[a.logId]>=a.createdAt
function archiveTombstoneProof(entry:RawEntry,snapshot:Snapshot):boolean{
  try {
    const record=protectedRecordFor(entry)?.record
    if(!record)return false
    const p=parents(snapshot)
    return covered(p,record.pair.source)||covered(p,record.pair.child)
  }catch{return false}
}
function comparisonFor(pair:AnyTemperatureOutcome['pair'],answers:OutcomeBasis['answers'],snapshot:Snapshot,p:Parents){
  const byAnchor=(a:TemperatureOutcome['pair']['source'])=>p.logs.find(row=>row.id===a.logId&&row.createdAt===a.createdAt&&row.startedAt===a.startedAt)
  const source=byAnchor(pair.source),child=byAnchor(pair.child)
  if(!source||!child||!child.recipeId||covered(p,pair.source)||covered(p,pair.child))return
  const live=p.logs.filter(row=>!Object.hasOwn(p.deleted,row.id)||p.deleted[row.id]<row.createdAt&&p.deleted[row.id]<(row.updatedAt??0))
  const get=(key:string)=>read(snapshot,key)
  const observation=(row:BrewLog)=>readBrewObservation(row,{store:{getItem:get},readLogs:()=>p.logs,readDeleted:()=>p.deleted})
  const report={flow:answers.flow,...(answers.finish===null?{}:{finish:answers.finish}),
    ...(answers.pourCount===null?{}:{pourCount:answers.pourCount}),...(answers.pouringDurationS===null?{}:{pouringDurationS:answers.pouringDurationS})}
  const io={read:get,observation,grinder:()=>p.grinder}
  const review=pair.goal==='astringent'
    ?dryTemperatureReview(migrateGrind(child),live,report,io)
    :temperatureReview(migrateGrind(child),live,pair.goal,report,undefined,io)
  if(review?.kind!=='confirm'||review.source.id!==source.id||review.source.createdAt!==source.createdAt||review.source.startedAt!==source.startedAt)return
  const before=repeatPlanFromLog(source),after=repeatPlanFromLog(child)
  const a=brewObservationKey(source),b=brewObservationKey(child),link=get(sourceKey(child.recipeId))
  if(!before||!after||!a||!b||link===null)return
  const basis:OutcomeBasis={pair,answers,sourceRow:JSON.stringify(source),childRow:JSON.stringify(child),sourcePlan:JSON.stringify(before),childPlan:JSON.stringify(after),
    link,sourceDecision:get(decisionKey(source)),childDecision:get(decisionKey(child)),sourceObservation:get(a),childObservation:get(b)}
  return {basis,confirmation:review.witness}
}
function basisFor(record:AnyTemperatureOutcome,snapshot:Snapshot,p:Parents){
  return comparisonFor(record.pair,record.answers,snapshot,p)?.basis
}
export function freshOutcomeComparison(pair:AnyTemperatureOutcome['pair'],answers:OutcomeBasis['answers'],snapshot:Snapshot){
  try{return comparisonFor(pair,answers,snapshot,parents(snapshot))}catch{return undefined}
}
export function findTemperatureOutcomeForChild(snapshot:Snapshot,child:TemperatureOutcome['pair']['child']){
  const found=rawEntries(snapshot).flatMap(entry=>{
    const stored=recordFor(entry), a=stored?.record.pair.child
    return stored?.record.version===1&&a?.logId===child.logId&&a.createdAt===child.createdAt&&a.startedAt===child.startedAt?[stored.record]:[]
  })
  return found.length===1?found[0]:undefined
}
export async function classifyOutcomeEntry(entry:RawEntry,snapshot:Snapshot,subtle:SubtleCrypto):Promise<'active'|'archived'|'recovery'>{
  try {
    const stored=protectedRecordFor(entry)
    if(!stored)return 'recovery'
    if(stored.lifecycle==='archived')return 'archived'
    const p=parents(snapshot),record=stored.record
    if(covered(p,record.pair.source)||covered(p,record.pair.child))return 'archived'
    if(stored.lifecycle==='dormant')return 'recovery'
    if(record.version===8)return await verifyMoccaSweetnessOutcome(record,entry.key,snapshot,p,subtle)?'active':'recovery'
    if(record.version===7)return await verifySwitchSweetnessOutcome(record,entry.key,snapshot,p,subtle)?'active':'recovery'
    if(record.version===6)return await verifySweetnessOutcome(stored.recordRaw,entry.key,snapshot,subtle)?'active':'recovery'
    if(record.version===5)return await verifySwitchOutcome(stored.recordRaw,entry.key,snapshot,subtle)?'active':'recovery'
    if(record.version===4)return await verifyMoccaOutcome(stored.recordRaw,entry.key,snapshot,subtle)?'active':'recovery'
    if(record.version===3)return await verifyStrengthOutcome(stored.recordRaw,entry.key,snapshot,subtle)?'active':'recovery'
    const basis=basisFor(record,snapshot,p),canonical=basis&&canonicalOutcomeWitness(basis)
    return canonical&&await outcomeDigest(canonical,subtle)===record.witness.digest?'active':'recovery'
  }catch{return 'recovery'}
}
/** Exact relevant key snapshot; no storage writes. Caller re-captures after
 * asynchronous hashing and under lock before any writes. */
function captureOutcomeBytes(store:Pick<Storage,'length'|'key'|'getItem'>,recoveryOnly:boolean):Map<string,string>{
  const result=new Map<string,string>()
  const enumerate=()=>{
    const length=store.length,keys=new Set<string>()
    if(!Number.isSafeInteger(length)||length<0)throw fail()
    for(let i=0;i<length;i++){
      const key=store.key(i)
      if(typeof key!=='string'||keys.has(key))throw fail()
      keys.add(key)
    }
    if(store.length!==length)throw fail()
    return keys
  }
  const keys=enumerate()
  for(const key of keys){
    if(recoveryOnly?!key.startsWith(PREFIX):!relevant(key))continue
    const raw=store.getItem(key)
    if(typeof raw!=='string')throw fail()
    result.set(key,raw)
  }
  const after=enumerate()
  if(keys.size!==after.size||[...keys].some(key=>!after.has(key))||
    [...result].some(([key,raw])=>store.getItem(key)!==raw)||
    (!recoveryOnly&&[LOGS,DELETED,GRINDER].some(key=>store.getItem(key)!==(result.get(key)??null))))throw fail()
  return result
}
export function captureOutcomeSnapshot(store:Pick<Storage,'length'|'key'|'getItem'>):Map<string,string>{
  return captureOutcomeBytes(store,false)
}
/** An emergency memory copy cannot authenticate dependencies. Preserve only
 * raw outcome bytes for manual recovery; never use this for ordinary restore. */
export function captureOutcomeRecoverySnapshot(store:Pick<Storage,'length'|'key'|'getItem'>):Map<string,string>{
  return captureOutcomeBytes(store,true)
}
/** Overlay actual final core/sidecar plan writes, never file values which lost
 * to local raw values. Caller supplies already validated projected core and
 * actual plan writes (not personal source arrays). */
export function projectOutcomeDependencies(local:Snapshot,projected:{logs:readonly BrewLog[];deleted:Record<string,number>;grinderRaw:string|null},
  personalWrites:Readonly<Record<string,string>>,observationWrites:readonly RawEntry[]):Map<string,string>{
  const result=new Map(local)
  result.set(LOGS,JSON.stringify(projected.logs.map(logForStorage)));result.set(DELETED,JSON.stringify(projected.deleted))
  if(projected.grinderRaw===null)result.delete(GRINDER);else result.set(GRINDER,projected.grinderRaw)
  const overlay=(key:string,raw:string)=>{
    const prior=result.get(key)
    if(prior!==undefined&&prior!==raw)throw fail()
    result.set(key,raw)
  }
  for(const [key,raw] of Object.entries(personalWrites)){
    if(!DEPENDENCIES.slice(0,2).some(prefix=>key.startsWith(prefix)))throw fail()
    overlay(key,raw)
  }
  for(const entry of observationWrites){
    if(!entry.key.startsWith('brewmate.observation.'))throw fail()
    overlay(entry.key,entry.raw)
  }
  parents(result)
  return result
}
function section(value:unknown):OutcomeSection {
  if(!object(value)||!exact(value,['version','active','archived','recovery'])||value.version!==1)throw fail()
  const seen=new Set<string>()
  let total=0
  const list=(v:unknown,kind:'active'|'archived'|'recovery'):RawEntry[]=>{
    if(!Array.isArray(v))throw fail()
    return v.map(item=>{
      if(!object(item)||!exact(item,['key','raw'])||typeof item.key!=='string'||!item.key.startsWith(PREFIX)||
        typeof item.raw!=='string'||seen.has(item.key))throw fail()
      seen.add(item.key);total+=size(item.key)+size(item.raw)
      if(total>SECTION_LIMIT)throw fail()
      const stored=protectedRecordFor({key:item.key,raw:item.raw})
      if(kind!=='recovery'&&(!stored||(kind==='active'&&stored.lifecycle!=='active')))throw fail()
      return {key:item.key,raw:item.raw}
    })
  }
  const result:OutcomeSection={version:1,active:list(value.active,'active'),archived:list(value.archived,'archived'),recovery:list(value.recovery,'recovery')}
  if(!seen.size)throw fail()
  return result
}
export async function captureOutcomeSection(local:Snapshot,projected:Snapshot,subtle:SubtleCrypto,fromMemory=false):Promise<OutcomeSection|undefined>{
  const baseline=new Map(local),expected=new Map(projected)
  const output:OutcomeSection={version:1,active:[],archived:[],recovery:[]}
  for(const entry of rawEntries(baseline)){
    if(fromMemory){output.recovery.push(entry);continue}
    const a=await classifyOutcomeEntry(entry,baseline,subtle),b=await classifyOutcomeEntry(entry,expected,subtle)
    const importableArchive=a==='archived'&&b==='archived'&&archiveTombstoneProof(entry,baseline)&&archiveTombstoneProof(entry,expected)
    output[a==='active'&&b==='active'?'active':importableArchive?'archived':'recovery'].push(entry)
  }
  return output.active.length+output.archived.length+output.recovery.length?section(output):undefined
}
/** Existing exact reader must reject V3. V1/V2 with an outcome field are NOT
 * accepted via the new reader, even if an old reader ignored the field. */
export function parseOutcomeBackupJson(text:string):{core:unknown;outcomes?:OutcomeSection}{
  // Preserve the original parser's exact bounded/fidelity error contract
  // on malformed legacy files (it also rejects invalid V3 JSON before data).
  if(inspectRawJsonFidelity(text)!=='ok')return {core:parseBackupJson(text)}
  const root=JSON.parse(text) as unknown
  if(!object(root))return {core:parseBackupJson(text)}
  if(root.app===APP&&root.version===3){
    if(!exact(root,['app','version','data'])||!object(root.data)||!Object.hasOwn(root.data,FIELD))throw fail()
    const outcomes=section(root.data[FIELD])
    if(outcomes.recovery.length)throw fail()
    const {[FIELD]:_outcomes,...core}=root.data
    // Reuse existing V1/V2 strict core parser; V3 may contain observations or not.
    return {core:parseBackupJson(JSON.stringify({app:APP,version:Object.hasOwn(core,'brewObservations')?2:1,data:core})),outcomes}
  }
  if(Object.hasOwn(root,FIELD)||(object(root.data)&&Object.hasOwn(root.data,FIELD)))throw fail()
  return {core:parseBackupJson(text)}
}
/** Export and import deliberately have separate validation paths. A valid
 * protected legacy V2 recovery file is exportable, never ordinary-importable.
 * Validate the existing export wire, preserve recovery strings verbatim, then
 * validate the non-recovery core with the exact legacy parser. */
function legacyExportCore(text:string):Record<string,unknown>{
  const root=json(text)
  if(!object(root)||Object.hasOwn(root,FIELD)||(object(root.data)&&Object.hasOwn(root.data,FIELD)))throw fail()
  if(root.app!==APP||root.version!==2){
    const {core,outcomes}=parseOutcomeBackupJson(text)
    if(outcomes||!object(core))throw fail()
    return core
  }
  if(!exact(root,['app','version','data'])||!object(root.data))throw fail()
  const core=root.data,observations=core.brewObservations
  if(!object(observations)||!exact(observations,['version','active','archived','recovery'])||observations.version!==1)throw fail()
  const keys=new Set<string>()
  const list=(value:unknown)=>{
    if(!Array.isArray(value))throw fail()
    return value.map(entry=>{
      if(!object(entry)||!exact(entry,['key','raw'])||typeof entry.key!=='string'||
        !entry.key.startsWith('brewmate.observation.')||typeof entry.raw!=='string'||keys.has(entry.key))throw fail()
      keys.add(entry.key)
      return {key:entry.key,raw:entry.raw}
    })
  }
  const active=list(observations.active),archived=list(observations.archived)
  const recovery=list(observations.recovery)
  if(!keys.size)throw fail()
  if(!recovery.length){
    parseBackupJson(text)
    return core
  }
  const {brewObservations:_original,...rest}=core
  // Only for validation; never use the sanitized/stripped object for export.
  const verified=active.length||archived.length?{...rest,brewObservations:{version:1,active,archived,recovery:[]}}:rest
  parseBackupJson(JSON.stringify({app:APP,version:active.length||archived.length?2:1,data:verified}))
  return core
}
export function wrapOutcomeBackupJson(legacyText:string,outcomes:OutcomeSection|undefined):string{
  const core=legacyExportCore(legacyText)
  if(!outcomes)return legacyText
  const text=JSON.stringify({app:APP,version:3,data:{...core,[FIELD]:section(outcomes)}},null,2)
  if(text.length>RAW_JSON_MAX_LENGTH||size(text)>50*1024*1024)throw fail()
  return text
}
type RestorePlan={baseline:Snapshot;projected:Snapshot;writes:RawEntry[]}
const sealedRestorePlans=new WeakMap<RestorePlan,RestorePlan>()
function checkedRestorePlan(plan:RestorePlan):RestorePlan|undefined{
  const sealed=sealedRestorePlans.get(plan)
  if(!sealed)return
  try{
    if(!sameSnapshot(plan.baseline,sealed.baseline)||!sameSnapshot(plan.projected,sealed.projected)||
      plan.writes.length!==sealed.writes.length||plan.writes.some((entry,i)=>entry.key!==sealed.writes[i].key||entry.raw!==sealed.writes[i].raw))return
    return sealed
  }catch{return undefined}
}
/** Pure async preflight. Existing active/recovery/archived bytes cannot be
 * rebound or invalidated through ordinary V1/V2/V3 import. No implicit
 * lifecycle marker mutation: delete/archive policy is a separate explicit
 * operation. Incoming archived/recovery is not installed from a file. */
export async function planTemperatureOutcomeRestore(local:Snapshot,projected:Snapshot,incoming:OutcomeSection|undefined,
  subtle:SubtleCrypto,incomingSource?:Snapshot):Promise<RestorePlan>{
  const baseline=new Map(local),expected=new Map(projected),source=incomingSource&&new Map(incomingSource)
  const checked=incoming&&section(incoming)
  parents(baseline);parents(expected)
  if(!sameSnapshot(new Map([...baseline].filter(([key])=>key.startsWith(PREFIX))),new Map([...expected].filter(([key])=>key.startsWith(PREFIX)))))throw fail()
  for(const entry of rawEntries(baseline)){
    const was=await classifyOutcomeEntry(entry,baseline,subtle),next=await classifyOutcomeEntry(entry,expected,subtle)
    if(was!==next)throw fail()
  }
  const writes:RawEntry[]=[]
  if(checked){
    if(checked.recovery.length||!source)throw fail()
    for(const entry of [...checked.active,...checked.archived]){
      const prior=baseline.get(entry.key)
      if(prior!==undefined&&prior!==entry.raw)throw fail()
    }
    for(const entry of checked.archived){
      // A file-only archive must leave durable anti-resurrection evidence on
      // the destination. An archived lifecycle without a covering tombstone
      // isn't safely importable until the explicit lifecycle writer exists.
      if(!archiveTombstoneProof(entry,source)||!archiveTombstoneProof(entry,expected))throw fail()
    }
    for(const entry of checked.active){
      if(await classifyOutcomeEntry(entry,source,subtle)!=='active'||await classifyOutcomeEntry(entry,expected,subtle)!=='active')throw fail()
      if(!baseline.has(entry.key))writes.push(entry)
    }
  }
  const plan={baseline,projected:expected,writes:writes.sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0)}
  sealedRestorePlans.set(plan,{baseline:new Map(baseline),projected:new Map(expected),writes:plan.writes.map(entry=>({...entry}))})
  return plan
}
export function outcomeRestoreBaselineMatches(plan:RestorePlan,actual:Snapshot):boolean{const sealed=checkedRestorePlan(plan);return !!sealed&&sameSnapshot(sealed.baseline,actual)}
/** Last phase only, under cooperative lock after core/personal/observation
 * writes confirmed. Compare full expected dependencies + outcome raw baseline
 * before each write; no async hashing inside lock and no blind rollback. */
export function commitTemperatureOutcomeRestore(plan:RestorePlan,store:Pick<Storage,'length'|'key'|'getItem'|'setItem'>){
  let written=0
  const sealed=checkedRestorePlan(plan)
  if(!sealed)return {ok:false,written:0,total:0}
  const total=sealed.writes.length,failResult=()=>({ok:false,written,total})
  try{
    const expected=new Map(sealed.projected)
    const unchanged=()=>sameSnapshot(expected,captureOutcomeSnapshot(store))
    if(!unchanged())return failResult()
    for(const entry of sealed.writes){
      if(!unchanged()||store.getItem(entry.key)!==null)return failResult()
      try{store.setItem(entry.key,entry.raw)}catch{/* independently confirm */}
      if(store.getItem(entry.key)!==entry.raw)return failResult()
      written++;expected.set(entry.key,entry.raw)
    }
    return {ok:unchanged(),written,total}
  }catch{return failResult()}
}
/** Build incoming file proof from its actual validated raw core + ordinary
 * personal and observation sections, not from local values after merging. */
export function outcomeFileSnapshot(core:unknown):Snapshot{
  if(!object(core))throw fail()
  const result=new Map<string,string>([[LOGS,JSON.stringify(core.logs??[])],[DELETED,JSON.stringify(core.deleted??{})]])
  if(Object.hasOwn(core,'grinderProfile'))result.set(GRINDER,JSON.stringify(core.grinderProfile))
  const p=parents(result)
  const personal=readPersonalBackup(core.personal)
  if(core.personal!==undefined&&!personal)throw fail()
  if(personal){
    // The older personal reader intentionally deduplicates identical entries
    // and gives explicit clears priority. In V3 proof, no dependency can be
    // ambiguously projected or contain ignored unknown fields.
    const raw=core.personal
    if(!object(raw))throw fail()
    const seen=new Set<string>()
    const add=(identity:string)=>{if(seen.has(identity))throw fail();seen.add(identity)}
    for(const entry of Array.isArray(raw.decisions)?raw.decisions:[]){
      if(!object(entry)||!exact(entry,['logId','logCreatedAt','decision'])||!decisions.some(value=>value===entry.decision))throw fail()
      add(JSON.stringify(['decision',entry.logId,entry.logCreatedAt]))
    }
    for(const entry of Array.isArray(raw.clearedDecisions)?raw.clearedDecisions:[]){
      if(!object(entry)||!exact(entry,['logId','logCreatedAt']))throw fail()
      add(JSON.stringify(['decision',entry.logId,entry.logCreatedAt]))
    }
    for(const entry of Array.isArray(raw.trialSources)?raw.trialSources:[]){
      if(!object(entry)||!(exact(entry,['recipeId','logId','logCreatedAt'])||exact(entry,['recipeId','logId','logCreatedAt','repeat'])))throw fail()
      add(JSON.stringify(['source',entry.recipeId]))
    }
    if(!Array.isArray(core.recipes))throw fail()
    const plan=planPersonalRestore(personal,{decisions:new Map(),trialSources:new Map(),cva:[]},
      {logs:p.logs,deleted:p.deleted,recipes:core.recipes as Recipe[]})
    for(const writes of [plan.decisions.write,plan.trialSources.write,plan.cleared.write])
      for(const [key,raw] of Object.entries(writes))result.set(key,raw)
  }
  for(const entry of readObservationImport(core)?.active??[])result.set(entry.key,entry.raw)
  return result
}

/** Actual file entry point; retain original readBackupFile/parser unchanged. */
export async function readTemperatureOutcomeBackupFile(file:Pick<File,'size'|'arrayBuffer'>){
  if(file.size>MAX_BACKUP_FILE_BYTES)throw new Error('Файл слишком большой. Импорт остановлен. Исходный файл не изменён.')
  const buffer=await file.arrayBuffer()
  let text:string
  try{text=new TextDecoder('utf-8',{fatal:true}).decode(buffer)}
  catch{throw new Error('Файл не является корректным UTF-8. Исходный файл не изменён.')}
  return parseOutcomeBackupJson(text)
}
export function hasTemperatureOutcomeBytes(snapshot:Snapshot):boolean{return rawEntries(snapshot).length>0}
export function outcomeSnapshotsMatch(a:Snapshot,b:Snapshot):boolean{return sameSnapshot(a,b)}
/** Export uses the existing file's real dependency projection. Recovery or
 * unreadable dependencies must remain recovery, never a falsely active result. */
export async function addOutcomeBackupSection<T extends {text:string;filename:string;notice:string;recovery:boolean;incomplete?:boolean}>(
  file:T,local:Snapshot,subtle:SubtleCrypto):Promise<T>{
  if(!hasTemperatureOutcomeBytes(local))return file
  if(file.recovery)return {...file,notice:file.notice+' Результаты сравнения Enso не включены в этот отдельный файл восстановления. Скачайте отдельную копию из памяти.'}
  let projected:Snapshot=local,fromMemory=!!file.incomplete
  if(!fromMemory)try{projected=outcomeFileSnapshot(legacyExportCore(file.text))}catch{fromMemory=true}
  const outcomes=await captureOutcomeSection(local,projected,subtle,fromMemory)
  if(!outcomes)throw fail()
  return {...file,text:wrapOutcomeBackupJson(file.text,outcomes),filename:file.filename.replace(/^(brewmate[^-]*)(?:-[a-z]+)*-([0-9]{4}-[0-9]{2}-[0-9]{2})\.json$/,'$1-outcomes-$2.json'),
    notice:file.notice+(outcomes.recovery.length?' Результаты сравнения Enso включены только для восстановления; обычный импорт недоступен. Сохраните файл.':
      outcomes.archived.length?' Архивные результаты сравнения Enso останутся в файле и не применяются при импорте.':' Результаты сравнения Enso включены.')}
}
export function outcomeRestoreProjectionMatches(plan:RestorePlan,actual:Snapshot):boolean{const sealed=checkedRestorePlan(plan);return !!sealed&&sameSnapshot(sealed.projected,actual)}

/** Core/observation writes must be confirmed before personal writes, and
 * the raw personal baseline (including absent keys) must still be exact. */
export function outcomeRestoreBeforePersonalMatches(plan:RestorePlan,actual:Snapshot):boolean{
  const sealed=checkedRestorePlan(plan)
  if(!sealed)return false
  const expected=new Map(sealed.projected)
  const personalKey=(key:string)=>DEPENDENCIES.slice(0,2).some(prefix=>key.startsWith(prefix))
  for(const key of expected.keys())if(personalKey(key))expected.delete(key)
  for(const [key,raw] of sealed.baseline)if(personalKey(key))expected.set(key,raw)
  return sameSnapshot(expected,actual)
}
