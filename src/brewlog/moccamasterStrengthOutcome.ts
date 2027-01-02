import type { BrewLog } from '../types'
import { inspectRawJsonFidelity } from '../rawJsonInspection'
import { stableJson, wouldDiscardOpaqueCurveEvidence } from '../sync/merge'
import { sanitizeProfile } from '../grinders/profile'
import { migrateGrind } from '../grinders/grind'
import { decisionKey, sourceKey } from './cupDecision'
import { repeatPlanFromLog } from './repeatPlan'
import { moccamasterStrengthReview } from './moccamasterStrengthReview'
import { outcomeDigest } from './temperatureOutcome'

/** Separate machine-specific inner wire. No V60 flow evidence is fabricated. */
export const MOCCA_OUTCOME_PREFIX='brewmate.temperature-outcome.v4.'
type Anchor={logId:string;createdAt:number;startedAt:number}
export type MoccaStrengthPair={source:Anchor;child:Anchor;method:'moccamaster';axis:'doseG';goal:'too-strong'}
export type MoccaAttestation={sourceGoalConfirmed:true;samePreparationConfirmed:true}
export type MoccaResult='better'|'worse'|'same'|'unknown'
export type MoccaOutcome={version:4;source:'user_reported';pair:MoccaStrengthPair;confirmed:true;result:MoccaResult;recordedAt:number;attestation:MoccaAttestation;witness:{algorithm:'SHA-256';schema:4;digest:string}}
type Snapshot=ReadonlyMap<string,string>
const LIMIT=1024*1024
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&[Object.prototype,null].includes(Object.getPrototypeOf(v))
const exact=(v:Record<string,unknown>,keys:string[])=>Reflect.ownKeys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k))
const time=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0
const id=(v:unknown):v is string=>typeof v==='string'&&v.length<=256&&!!v.trim()&&!Object.hasOwn(Object.prototype,v)
const digest=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v)
const anchor=(v:unknown):v is Anchor=>object(v)&&exact(v,['logId','createdAt','startedAt'])&&id(v.logId)&&time(v.createdAt)&&time(v.startedAt)&&v.startedAt<=v.createdAt
const validPair=(v:unknown):v is MoccaStrengthPair=>object(v)&&exact(v,['source','child','method','axis','goal'])&&anchor(v.source)&&anchor(v.child)&&v.source.logId!==v.child.logId&&v.source.createdAt<v.child.startedAt&&v.method==='moccamaster'&&v.axis==='doseG'&&v.goal==='too-strong'
const attested=(v:unknown):v is MoccaAttestation=>object(v)&&exact(v,['sourceGoalConfirmed','samePreparationConfirmed'])&&v.sourceGoalConfirmed===true&&v.samePreparationConfirmed===true
const validResult=(v:unknown):v is MoccaResult=>v==='better'||v==='worse'||v==='same'||v==='unknown'
const sameAnchor=(row:BrewLog,a:Anchor)=>row.id===a.logId&&row.createdAt===a.createdAt&&row.startedAt===a.startedAt
const json=(raw:unknown,limit=LIMIT):unknown=>{
  if(typeof raw!=='string'||raw.length>limit||new TextEncoder().encode(raw).length>limit||inspectRawJsonFidelity(raw)!=='ok')throw Error('Unconfirmed JSON')
  return JSON.parse(raw)
}
export function moccaOutcomeKey(pair:unknown){
  if(!validPair(pair))return
  const tuple=(a:Anchor)=>[a.logId,a.createdAt,a.startedAt]
  return MOCCA_OUTCOME_PREFIX+JSON.stringify([tuple(pair.source),tuple(pair.child),pair.method,pair.axis,pair.goal])
}
export function parseMoccaOutcome(raw:string,key:string):MoccaOutcome|null{
  try{
    const v=json(raw,4096)
    if(!object(v)||!exact(v,['version','source','pair','confirmed','result','recordedAt','attestation','witness'])||v.version!==4||v.source!=='user_reported'||!validPair(v.pair)||moccaOutcomeKey(v.pair)!==key||v.confirmed!==true||!validResult(v.result)||!time(v.recordedAt)||v.recordedAt<v.pair.child.createdAt||!attested(v.attestation)||!object(v.witness)||!exact(v.witness,['algorithm','schema','digest'])||v.witness.algorithm!=='SHA-256'||v.witness.schema!==4||!digest(v.witness.digest))return null
    return v as MoccaOutcome
  }catch{return null}
}
/** V4 requires complete explicitly recorded actual water, not merely the legacy transient attestation. */
export function freshMoccaOutcome(pair:MoccaStrengthPair,attestation:MoccaAttestation,snapshot:Snapshot){
  try{
    const key=moccaOutcomeKey(pair);if(!key||!attested(attestation))return
    const get=(k:string)=>snapshot.get(k)??null
    const rawLogs=json(get('brewmate.logs.v1')),deleted=json(get('brewmate.deleted.v1')??'{}'),profile=json(get('brewmate.grinder.v1'))
    if(!Array.isArray(rawLogs)||!object(deleted)||Object.entries(deleted).some(([k,v])=>!id(k)||!time(v))||rawLogs.some(row=>!object(row)||!id(row.id)||!time(row.createdAt)||!time(row.startedAt)||row.startedAt>row.createdAt||(row.updatedAt!==undefined&&!time(row.updatedAt)))||new Set(rawLogs.map(row=>row.id)).size!==rawLogs.length||wouldDiscardOpaqueCurveEvidence({logs:rawLogs}))return
    const normalized=sanitizeProfile(profile)
    if(!object(profile)||stableJson(profile)!==stableJson(normalized)||!normalized.grinder)return
    const live=(rawLogs as BrewLog[]).filter(row=>!Object.hasOwn(deleted,row.id)||(deleted[row.id] as number)<row.createdAt&&(deleted[row.id] as number)<(row.updatedAt??0))
    const source=live.find(row=>sameAnchor(row,pair.source)),child=live.find(row=>sameAnchor(row,pair.child))
    if(!source||!child||!child.recipeId)return
    const review=moccamasterStrengthReview(migrateGrind(child),live,{read:get,grinder:()=>normalized.grinder})
    if(review?.kind!=='confirm'||!review.actualWaterRecorded||!sameAnchor(review.source,pair.source))return
    const before=repeatPlanFromLog(source),after=repeatPlanFromLog(child),link=get(sourceKey(child.recipeId))
    if(!before||!after||link!==JSON.stringify([source.id,source.createdAt]))return
    const canonical=JSON.stringify(['brewmate.moccamaster-strength-outcome-witness',4,key,stableJson(source),stableJson(child),stableJson(before),stableJson(after),link,get(decisionKey(source)),get(decisionKey(child)),stableJson(normalized.grinder),[attestation.sourceGoalConfirmed,attestation.samePreparationConfirmed]])
    if(new TextEncoder().encode(canonical).length>LIMIT)return
    return {key,canonical,confirmation:review.witness}
  }catch{return undefined}
}
type Request={pair:MoccaStrengthPair;attestation:MoccaAttestation;confirmation:string;confirmed:boolean;result:MoccaResult|'skip';recordedAt:number;expectedRaw:string|null}
type Prepared={kind:'write'|'unchanged';key:string;canonical:string;confirmation:string;expectedRaw:string|null;raw:string;pair:MoccaStrengthPair;attestation:MoccaAttestation}
type Plan=Prepared|{kind:'skip'|'reject'}
export async function planMoccaOutcomeSave(req:Request,snapshot:Snapshot,subtle:SubtleCrypto):Promise<Plan>{
  if(req.result==='skip')return {kind:'skip'}
  if(req.confirmed!==true||!validResult(req.result)||!time(req.recordedAt)||!validPair(req.pair)||!attested(req.attestation)||req.recordedAt<req.pair.child.createdAt)return {kind:'reject'}
  const fresh=freshMoccaOutcome(req.pair,req.attestation,snapshot)
  if(!fresh||fresh.confirmation!==req.confirmation||(snapshot.get(fresh.key)??null)!==req.expectedRaw)return {kind:'reject'}
  const {result,recordedAt,expectedRaw,confirmation}=req
  const pair=JSON.parse(JSON.stringify(req.pair)) as MoccaStrengthPair,attestation={...req.attestation}
  const hash=await outcomeDigest(fresh.canonical,subtle).catch(()=>undefined)
  const check=freshMoccaOutcome(req.pair,req.attestation,snapshot)
  if(!hash||check?.canonical!==fresh.canonical||check.confirmation!==confirmation||(snapshot.get(fresh.key)??null)!==expectedRaw)return {kind:'reject'}
  const prepared={key:fresh.key,canonical:fresh.canonical,confirmation,expectedRaw,pair,attestation}
  if(expectedRaw!==null){
    const old=parseMoccaOutcome(expectedRaw,fresh.key)
    return old&&old.witness.digest===hash&&old.result===result&&stableJson(old.attestation)===stableJson(attestation)?{kind:'unchanged',...prepared,raw:expectedRaw}:{kind:'reject'}
  }
  const raw=JSON.stringify({version:4,source:'user_reported',pair,confirmed:true,result,recordedAt,attestation,witness:{algorithm:'SHA-256',schema:4,digest:hash}})
  return parseMoccaOutcome(raw,fresh.key)?{kind:'write',...prepared,raw}:{kind:'reject'}
}
export function guardMoccaOutcomeWrite(plan:Prepared,snapshot:Snapshot,raw:string|null):boolean{
  const fresh=freshMoccaOutcome(plan.pair,plan.attestation,snapshot)
  return fresh?.key===plan.key&&fresh.canonical===plan.canonical&&fresh.confirmation===plan.confirmation&&raw===plan.expectedRaw&&(snapshot.get(plan.key)??null)===raw
}
export async function verifyMoccaOutcome(raw:string,key:string,snapshot:Snapshot,subtle:SubtleCrypto):Promise<boolean>{
  const record=parseMoccaOutcome(raw,key);if(!record)return false
  const fresh=freshMoccaOutcome(record.pair,record.attestation,snapshot);if(!fresh)return false
  const hash=await outcomeDigest(fresh.canonical,subtle).catch(()=>undefined)
  return hash===record.witness.digest&&freshMoccaOutcome(record.pair,record.attestation,snapshot)?.canonical===fresh.canonical
}
