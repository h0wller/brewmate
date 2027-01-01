import type { BrewLog } from '../types'
import { inspectRawJsonFidelity } from '../rawJsonInspection'
import { stableJson } from '../sync/merge'
import type {Grind} from '../types'
import { migrateGrind } from '../grinders/grind'
import { decisionKey, sourceKey } from './cupDecision'
import {brewObservationKey} from './brewObservation'
import { moccamasterSweetnessDoseReview } from './moccamasterStrengthReview'
import { outcomeDigest } from './temperatureOutcome'

/** Separate Moccamaster sweetness reader only. A verdict never grants automatic reuse. */
export const MOCCA_SWEETNESS_PREFIX='brewmate.temperature-outcome.v8.'
type Anchor={logId:string;createdAt:number;startedAt:number}
export type MoccaSweetnessPair={source:Anchor;child:Anchor;method:'moccamaster';axis:'doseG';goal:'low-sweetness'}
export type MoccaSweetnessAttestation={sourceGoalConfirmed:true;samePreparationConfirmed:true}
export type MoccaSweetnessResult='better'|'worse'|'same'|'unknown'
export type MoccaSweetnessOutcome={version:8;source:'user_reported';pair:MoccaSweetnessPair;confirmed:true;result:MoccaSweetnessResult;recordedAt:number;aroma:'preserved'|'lost'|'unknown';answers:MoccaSweetnessAttestation;witness:{algorithm:'SHA-256';schema:8;digest:string}}
type Snapshot=ReadonlyMap<string,string>
const LIMIT=1024*1024
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&[Object.prototype,null].includes(Object.getPrototypeOf(v))
const exact=(v:Record<string,unknown>,keys:string[])=>Reflect.ownKeys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k))
const time=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0
const id=(v:unknown):v is string=>typeof v==='string'&&v.length<=256&&!!v.trim()&&!Object.hasOwn(Object.prototype,v)
const digest=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v)
const anchor=(v:unknown):v is Anchor=>object(v)&&exact(v,['logId','createdAt','startedAt'])&&id(v.logId)&&time(v.createdAt)&&time(v.startedAt)&&v.startedAt<=v.createdAt
const validPair=(v:unknown):v is MoccaSweetnessPair=>object(v)&&exact(v,['source','child','method','axis','goal'])&&anchor(v.source)&&anchor(v.child)&&v.source.logId!==v.child.logId&&v.source.createdAt<v.child.startedAt&&v.method==='moccamaster'&&v.axis==='doseG'&&v.goal==='low-sweetness'
const attested=(v:unknown):v is MoccaSweetnessAttestation=>object(v)&&exact(v,['sourceGoalConfirmed','samePreparationConfirmed'])&&v.sourceGoalConfirmed===true&&v.samePreparationConfirmed===true
const validResult=(v:unknown):v is MoccaSweetnessResult=>v==='better'||v==='worse'||v==='same'||v==='unknown'
const sameAnchor=(row:BrewLog,a:Anchor)=>row.id===a.logId&&row.createdAt===a.createdAt&&row.startedAt===a.startedAt
const json=(raw:unknown,limit=LIMIT):unknown=>{
  if(typeof raw!=='string'||raw.length>limit||new TextEncoder().encode(raw).length>limit||inspectRawJsonFidelity(raw)!=='ok')throw Error('Unconfirmed JSON')
  return JSON.parse(raw)
}
export function moccaSweetnessKey(pair:unknown){
  if(!validPair(pair))return
  const tuple=(a:Anchor)=>[a.logId,a.createdAt,a.startedAt]
  return MOCCA_SWEETNESS_PREFIX+JSON.stringify([tuple(pair.source),tuple(pair.child),pair.method,pair.axis,pair.goal])
}
export function parseMoccaSweetnessOutcome(raw:string,key:string):MoccaSweetnessOutcome|null{
  try{
    const v=json(raw,4096)
    if(!object(v)||!exact(v,['version','source','pair','confirmed','result','recordedAt','aroma','answers','witness'])||v.version!==8||v.source!=='user_reported'||!validPair(v.pair)||moccaSweetnessKey(v.pair)!==key||v.confirmed!==true||!validResult(v.result)||!time(v.recordedAt)||v.recordedAt<v.pair.child.createdAt||!(v.aroma==='preserved'||v.aroma==='lost'||v.aroma==='unknown')||!attested(v.answers)||!object(v.witness)||!exact(v.witness,['algorithm','schema','digest'])||v.witness.algorithm!=='SHA-256'||v.witness.schema!==8||!digest(v.witness.digest))return null
    return v as MoccaSweetnessOutcome
  }catch{return null}
}

// Rebuild from the validated backup projection, never sessionStorage. The exact
// rows include timer provenance, selected actual water, machine plan and both doses.
export function moccaSweetnessCanonical(facts:Omit<MoccaSweetnessOutcome,'witness'>,key:string,snapshot:Snapshot,
  parents:{logs:BrewLog[];deleted:Record<string,number>;grinder:Grind['grinder']}){
  const {logs,deleted,grinder}=parents

  const get=(k:string)=>snapshot.get(k)??null
  const source=logs.find(row=>sameAnchor(row,facts.pair.source))
  const child=logs.find(row=>sameAnchor(row,facts.pair.child))
  if(!source||!child||!child.recipeId||!grinder||Object.hasOwn(deleted,source.id)||Object.hasOwn(deleted,child.id))return undefined
  const review=moccamasterSweetnessDoseReview(migrateGrind(child),logs,{read:get,grinder:()=>grinder,taste:()=>null})
  if(review?.kind!=='confirm'||!review.actualWaterRecorded||!sameAnchor(review.source,facts.pair.source))return undefined
  const observations=[]
  for(const row of [source,child]){
    // Moccamaster does not have a V60 flow sidecar. Reject unexpected evidence.
    const k=brewObservationKey(row)
    if(!k||get(k)!==null)return undefined
    observations.push(null)
  }
  const canonical=stableJson(['moccamaster-sweetness-v8',key,facts,source,child,grinder,get(sourceKey(child.recipeId)),
    get(decisionKey(source)),get(decisionKey(child)),...observations])
  return new TextEncoder().encode(canonical).length<=LIMIT?canonical:undefined
}

export async function verifyMoccaSweetnessOutcome(record:MoccaSweetnessOutcome,key:string,snapshot:Snapshot,
  parents:Parameters<typeof moccaSweetnessCanonical>[3],subtle:SubtleCrypto){
  const {witness,...facts}=record
  const canonical=moccaSweetnessCanonical(facts,key,snapshot,parents)
  return !!canonical&&await outcomeDigest(canonical,subtle)===witness.digest
}
