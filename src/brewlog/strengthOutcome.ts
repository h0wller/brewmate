import type { BrewLog } from '../types'
import { inspectRawJsonFidelity } from '../rawJsonInspection'
import { stableJson, wouldDiscardOpaqueCurveEvidence } from '../sync/merge'
import { sanitizeProfile } from '../grinders/profile'
import { migrateGrind } from '../grinders/grind'
import { brewObservationKey, readBrewObservation } from './brewObservation'
import { decisionKey, sourceKey } from './cupDecision'
import { repeatPlanFromLog } from './repeatPlan'
import { strengthDoseReview } from './temperatureReview'
import { outcomeDigest } from './temperatureOutcome'

/** Inert inner V3 kernel. No storage/lifecycle writer or backup registration.
 * The snapshot is a caller-provided, freshly captured read-only projection.
 * A caller must confirm the returned comparison witness and later recheck
 * it under the journal mutation lock before any durable write. */
type Anchor={logId:string;createdAt:number;startedAt:number}
export type StrengthPair={source:Anchor;child:Anchor;axis:'doseG';goal:'too-strong'}
type Answers={flow:'normal';finish:'with-timer'|null;pourCount:number|null;pouringDurationS:number|null}
type Verdict='better'|'worse'|'same'|'unknown'
type RecordV3={version:3;source:'user_reported';pair:StrengthPair;confirmed:true;result:Verdict;recordedAt:number;answers:Answers;
  witness:{algorithm:'SHA-256';schema:3;digest:string}}
type Snapshot=ReadonlyMap<string,string>
const PREFIX='brewmate.temperature-outcome.v3.'
const LIMIT=1024*1024
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&[Object.prototype,null].includes(Object.getPrototypeOf(v))
const exact=(v:Record<string,unknown>,keys:string[])=>Reflect.ownKeys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k))
const time=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0
const id=(v:unknown):v is string=>typeof v==='string'&&v.length<=256&&!!v.trim()&&!Object.hasOwn(Object.prototype,v)
const positive=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>0
const digest=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v)
const anchor=(v:unknown):v is Anchor=>object(v)&&exact(v,['logId','createdAt','startedAt'])&&id(v.logId)&&time(v.createdAt)&&time(v.startedAt)&&v.startedAt<=v.createdAt
const validPair=(v:unknown):v is StrengthPair=>object(v)&&exact(v,['source','child','axis','goal'])&&anchor(v.source)&&anchor(v.child)&&
  v.source.logId!==v.child.logId&&v.source.createdAt<v.child.startedAt&&v.axis==='doseG'&&v.goal==='too-strong'
const validAnswers=(v:unknown):v is Answers=>object(v)&&exact(v,['flow','finish','pourCount','pouringDurationS'])&&v.flow==='normal'&&
  (v.finish===null||v.finish==='with-timer')&&(v.pourCount===null||(positive(v.pourCount)&&Number.isSafeInteger(v.pourCount)))&&
  (v.pouringDurationS===null||positive(v.pouringDurationS))
const validResult=(v:unknown):v is Verdict=>v==='better'||v==='worse'||v==='same'||v==='unknown'
const sameAnchor=(row:BrewLog,a:Anchor)=>row.id===a.logId&&row.createdAt===a.createdAt&&row.startedAt===a.startedAt
const json=(raw:unknown,limit=LIMIT):unknown=>{
  if(typeof raw!=='string'||raw.length>limit||new TextEncoder().encode(raw).length>limit||inspectRawJsonFidelity(raw)!=='ok')throw Error('Unconfirmed JSON')
  return JSON.parse(raw)
}
export function strengthOutcomeKey(pair:unknown){
  if(!validPair(pair))return
  const tuple=(a:Anchor)=>[a.logId,a.createdAt,a.startedAt]
  return PREFIX+JSON.stringify([tuple(pair.source),tuple(pair.child),pair.axis,pair.goal])
}
export function parseStrengthOutcome(raw:string,key:string):RecordV3|null{
  try{
    const v=json(raw,4096)
    if(!object(v)||!exact(v,['version','source','pair','confirmed','result','recordedAt','answers','witness'])||
      v.version!==3||v.source!=='user_reported'||!validPair(v.pair)||strengthOutcomeKey(v.pair)!==key||
      v.confirmed!==true||!validResult(v.result)||!time(v.recordedAt)||v.recordedAt<v.pair.child.createdAt||!validAnswers(v.answers)||
      !object(v.witness)||!exact(v.witness,['algorithm','schema','digest'])||v.witness.algorithm!=='SHA-256'||v.witness.schema!==3||!digest(v.witness.digest))return null
    return v as RecordV3
  }catch{return null}
}
/** Reuse the accepted comparable dose review instead of deriving eligibility
 * from a successful digest or a nominal recipe. Raw sidecars are literal. */
export function freshStrengthOutcome(pair:StrengthPair,answers:Answers,snapshot:Snapshot){
  try{
    const key=strengthOutcomeKey(pair)
    if(!key||!validAnswers(answers))return
    const get=(k:string)=>snapshot.get(k)??null
    const rawLogs=json(get('brewmate.logs.v1')),deleted=json(get('brewmate.deleted.v1')??'{}'),profile=json(get('brewmate.grinder.v1'))
    if(!Array.isArray(rawLogs)||!object(deleted)||Object.entries(deleted).some(([k,v])=>!id(k)||!time(v))||
      rawLogs.some(row=>!object(row)||!id(row.id)||!time(row.createdAt)||!time(row.startedAt)||row.startedAt>row.createdAt||
        (row.updatedAt!==undefined&&!time(row.updatedAt)))||new Set(rawLogs.map(row=>row.id)).size!==rawLogs.length||
      wouldDiscardOpaqueCurveEvidence({logs:rawLogs}) )return
    const normalized=sanitizeProfile(profile)
    if(!object(profile)||stableJson(profile)!==stableJson(normalized)||!normalized.grinder)return
    const logs=rawLogs as BrewLog[]
    const live=logs.filter(row=>!Object.hasOwn(deleted,row.id)||
      (deleted[row.id] as number)<row.createdAt&&(deleted[row.id] as number)<(row.updatedAt??0))
    const source=live.find(row=>sameAnchor(row,pair.source)),child=live.find(row=>sameAnchor(row,pair.child))
    if(!source||!child||!child.recipeId)return
    const report={flow:answers.flow,...(answers.finish===null?{}:{finish:answers.finish}),
      ...(answers.pourCount===null?{}:{pourCount:answers.pourCount}),
      ...(answers.pouringDurationS===null?{}:{pouringDurationS:answers.pouringDurationS})}
    const observation=(row:BrewLog)=>readBrewObservation(row,{store:{getItem:get},readLogs:()=>logs,readDeleted:()=>deleted as Record<string,number>})
    const review=strengthDoseReview(migrateGrind(child),live,report,{read:get,observation,grinder:()=>normalized.grinder})
    if(review?.kind!=='confirm'||!sameAnchor(review.source,pair.source))return
    const before=repeatPlanFromLog(source),after=repeatPlanFromLog(child)
    const a=brewObservationKey(source),b=brewObservationKey(child)
    const exactLink=get(sourceKey(child.recipeId))
    if(!before||!after||!a||!b||exactLink!==JSON.stringify([source.id,source.createdAt]))return
    const canonical=JSON.stringify(['brewmate.dose-strength-outcome-witness',3,key,stableJson(source),stableJson(child),
      stableJson(before),stableJson(after),exactLink,get(decisionKey(source)),get(decisionKey(child)),get(a),get(b),
      [answers.flow,answers.finish,answers.pourCount,answers.pouringDurationS]])
    if(new TextEncoder().encode(canonical).length>LIMIT)return
    return {key,canonical,confirmation:review.witness}
  }catch{return undefined}
}
type Request={pair:StrengthPair;answers:Answers;confirmation:string;confirmed:boolean;result:Verdict|'skip';recordedAt:number;expectedRaw:string|null}
type Prepared={kind:'write'|'unchanged';key:string;canonical:string;confirmation:string;expectedRaw:string|null;raw:string;pair:StrengthPair;answers:Answers}
type Plan=Prepared|{kind:'skip'|'reject'}
export async function planStrengthOutcomeSave(req:Request,snapshot:Snapshot,subtle:SubtleCrypto):Promise<Plan>{
  if(req.result==='skip')return {kind:'skip'}
  if(req.confirmed!==true||!validResult(req.result)||!time(req.recordedAt)||!validPair(req.pair)||req.recordedAt<req.pair.child.createdAt)return {kind:'reject'}
  const fresh=freshStrengthOutcome(req.pair,req.answers,snapshot)
  if(!fresh||fresh.confirmation!==req.confirmation||(snapshot.get(fresh.key)??null)!==req.expectedRaw)return {kind:'reject'}
  const {result,recordedAt,expectedRaw,confirmation}=req
  const pair=JSON.parse(JSON.stringify(req.pair)) as StrengthPair,answers=JSON.parse(JSON.stringify(req.answers)) as Answers
  const hash=await outcomeDigest(fresh.canonical,subtle).catch(()=>undefined)
  const check=freshStrengthOutcome(req.pair,req.answers,snapshot)
  if(!hash||check?.canonical!==fresh.canonical||check.confirmation!==confirmation||(snapshot.get(fresh.key)??null)!==expectedRaw)return {kind:'reject'}
  const prepared={key:fresh.key,canonical:fresh.canonical,confirmation,expectedRaw,pair,answers}
  if(expectedRaw!==null){
    const old=parseStrengthOutcome(expectedRaw,fresh.key)
    return old&&old.witness.digest===hash&&old.result===result&&stableJson(old.answers)===stableJson(answers)
      ?{kind:'unchanged',...prepared,raw:expectedRaw}:{kind:'reject'}
  }
  const raw=JSON.stringify({version:3,source:'user_reported',pair,confirmed:true,result,recordedAt,answers,
    witness:{algorithm:'SHA-256',schema:3,digest:hash}})
  return parseStrengthOutcome(raw,fresh.key)?{kind:'write',...prepared,raw}:{kind:'reject'}
}
/** This is a pure preflight check, not a transaction or actual write. */
export function guardStrengthOutcomeWrite(plan:Prepared,snapshot:Snapshot,raw:string|null):boolean{
  const fresh=freshStrengthOutcome(plan.pair,plan.answers,snapshot)
  return fresh?.key===plan.key&&fresh.canonical===plan.canonical&&fresh.confirmation===plan.confirmation&&
    raw===plan.expectedRaw&&(snapshot.get(plan.key)??null)===raw
}
export async function verifyStrengthOutcome(raw:string,key:string,snapshot:Snapshot,subtle:SubtleCrypto):Promise<boolean>{
  const record=parseStrengthOutcome(raw,key)
  if(!record)return false
  const fresh=freshStrengthOutcome(record.pair,record.answers,snapshot)
  if(!fresh)return false
  const hash=await outcomeDigest(fresh.canonical,subtle).catch(()=>undefined)
  return hash===record.witness.digest&&freshStrengthOutcome(record.pair,record.answers,snapshot)?.canonical===fresh.canonical
}
