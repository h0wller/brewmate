import type { BrewLog } from '../types'
import { inspectRawJsonFidelity } from '../rawJsonInspection'
import { stableJson, wouldDiscardOpaqueCurveEvidence } from '../sync/merge'
import { sanitizeProfile } from '../grinders/profile'
import { migrateGrind } from '../grinders/grind'
import { brewObservationKey, readBrewObservation } from './brewObservation'
import { decisionKey, sourceKey } from './cupDecision'
import { repeatPlanFromLog } from './repeatPlan'
import { sweetnessTemperatureReview } from './temperatureReview'
import { outcomeDigest } from './temperatureOutcome'
import { hasV60SweetnessWaterSelection } from './provenance'
import { exactSwitchStrengthSetting } from './moccamasterStrengthReview'
import { knownWater, knownProvenance, validRoastDate } from './triedTrials'
import { assessTasteTiming } from './cupDecision'
import { sameWaterRecord } from './waterTrial'

/** Separate V60 sweetness inner V6 wire; no inference from older observations. */
type Anchor={logId:string;createdAt:number;startedAt:number}
export type SweetnessPair={source:Anchor;child:Anchor;method:'v60';axis:'tempC';goal:'low-sweetness'}
export type SweetnessAnswers={sourceGoalConfirmed:true;samePreparationConfirmed:true;flow:'normal';finish:'with-timer'|null;pourCount:number|null;pouringDurationS:number|null}
export type SweetnessResult='better'|'worse'|'same'|'unknown'
export type SweetnessOutcome={version:6;source:'user_reported';pair:SweetnessPair;confirmed:true;result:SweetnessResult;recordedAt:number;answers:SweetnessAnswers;
  witness:{algorithm:'SHA-256';schema:6;digest:string}}
type Snapshot=ReadonlyMap<string,string>
export const SWEETNESS_OUTCOME_PREFIX='brewmate.temperature-outcome.v6.'
const LIMIT=1024*1024
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&[Object.prototype,null].includes(Object.getPrototypeOf(v))
const exact=(v:Record<string,unknown>,keys:string[])=>Reflect.ownKeys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k))
const time=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0
const id=(v:unknown):v is string=>typeof v==='string'&&v.length<=256&&!!v.trim()&&!Object.hasOwn(Object.prototype,v)
const positive=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>0
const digest=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v)
const anchor=(v:unknown):v is Anchor=>object(v)&&exact(v,['logId','createdAt','startedAt'])&&id(v.logId)&&time(v.createdAt)&&time(v.startedAt)&&v.startedAt<=v.createdAt
const validPair=(v:unknown):v is SweetnessPair=>object(v)&&exact(v,['source','child','method','axis','goal'])&&anchor(v.source)&&anchor(v.child)&&
  v.source.logId!==v.child.logId&&v.source.createdAt<v.child.startedAt&&v.method==='v60'&&v.axis==='tempC'&&v.goal==='low-sweetness'
const validSweetnessAnswers=(v:unknown):v is SweetnessAnswers=>object(v)&&exact(v,['sourceGoalConfirmed','samePreparationConfirmed','flow','finish','pourCount','pouringDurationS'])&&v.sourceGoalConfirmed===true&&v.samePreparationConfirmed===true&&v.flow==='normal'&&
  (v.finish===null||v.finish==='with-timer')&&(v.pourCount===null||(positive(v.pourCount)&&Number.isSafeInteger(v.pourCount)))&&
  (v.pouringDurationS===null||positive(v.pouringDurationS))
const validResult=(v:unknown):v is SweetnessResult=>v==='better'||v==='worse'||v==='same'||v==='unknown'
const sameAnchor=(row:BrewLog,a:Anchor)=>row.id===a.logId&&row.createdAt===a.createdAt&&row.startedAt===a.startedAt
const json=(raw:unknown,limit=LIMIT):unknown=>{
  if(typeof raw!=='string'||raw.length>limit||new TextEncoder().encode(raw).length>limit||inspectRawJsonFidelity(raw)!=='ok')throw Error('Unconfirmed JSON')
  return JSON.parse(raw)
}
export function sweetnessOutcomeKey(pair:unknown){
  if(!validPair(pair))return
  const tuple=(a:Anchor)=>[a.logId,a.createdAt,a.startedAt]
  return SWEETNESS_OUTCOME_PREFIX+JSON.stringify([tuple(pair.source),tuple(pair.child),pair.method,pair.axis,pair.goal])
}
export function parseSweetnessOutcome(raw:string,key:string):SweetnessOutcome|null{
  try{
    const v=json(raw,4096)
    if(!object(v)||!exact(v,['version','source','pair','confirmed','result','recordedAt','answers','witness'])||
      v.version!==6||v.source!=='user_reported'||!validPair(v.pair)||sweetnessOutcomeKey(v.pair)!==key||
      v.confirmed!==true||!validResult(v.result)||!time(v.recordedAt)||v.recordedAt<v.pair.child.createdAt||!validSweetnessAnswers(v.answers)||
      !object(v.witness)||!exact(v.witness,['algorithm','schema','digest'])||v.witness.algorithm!=='SHA-256'||v.witness.schema!==6||!digest(v.witness.digest))return null
    return v as SweetnessOutcome
  }catch{return null}
}
/** Only new, unedited V60 timer records with literal equipment/water evidence. */
export function exactSweetnessPlan(cup:BrewLog){
  const plan=repeatPlanFromLog(cup)
  const fields=['method','doseG','waterG','tempC','grind','steps','beanId','beanRoastDate'] as const
  if(!plan||cup.method!=='v60'||!cup.recipeId||!cup.beanId?.trim()||!validRoastDate(cup.beanRoastDate)||
    cup.createdAt<=cup.startedAt||(cup.updatedAt!==undefined&&cup.updatedAt!==cup.createdAt)||
    !hasV60SweetnessWaterSelection(cup)||!exactSwitchStrengthSetting(cup)||!knownWater(cup.waterSnapshot)||
    !sameWaterRecord(cup.waterPlan,cup.waterSnapshot)||!knownProvenance(cup)||
    fields.some(field=>cup.provenance?.fields?.[field]?.kind!=='recipe_snapshot')||
    cup.provenance?.fields?.durationS?.kind!=='timer'||assessTasteTiming(cup,plan).kind!=='ordinary'||
    cup.trial!==undefined||cup.reference!==undefined||cup.waterTrialTarget!==undefined||
    stableJson(cup.steps)!==stableJson(plan.steps)||plan.steps.at(-1)?.pourTo!==plan.waterG)return
  return plan
}
/** Reuse the accepted comparable sweetness review instead of deriving eligibility
 * from a successful digest or a nominal recipe. Raw sidecars are literal. */
export function freshSweetnessOutcome(pair:SweetnessPair,answers:SweetnessAnswers,snapshot:Snapshot){
  try{
    const key=sweetnessOutcomeKey(pair)
    if(!key||!validSweetnessAnswers(answers))return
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
    if(!source||!child||!child.recipeId||!exactSweetnessPlan(source)||!exactSweetnessPlan(child))return
    const report={flow:answers.flow,...(answers.finish===null?{}:{finish:answers.finish}),
      ...(answers.pourCount===null?{}:{pourCount:answers.pourCount}),
      ...(answers.pouringDurationS===null?{}:{pouringDurationS:answers.pouringDurationS})}
    const observation=(row:BrewLog)=>readBrewObservation(row,{store:{getItem:get},readLogs:()=>logs,readDeleted:()=>deleted as Record<string,number>})
    const review=sweetnessTemperatureReview(migrateGrind(child),live,report,{read:get,observation,grinder:()=>normalized.grinder})
    if(review?.kind!=='confirm'||!sameAnchor(review.source,pair.source))return
    const before=repeatPlanFromLog(source),after=repeatPlanFromLog(child)
    const a=brewObservationKey(source),b=brewObservationKey(child)
    const exactLink=get(sourceKey(child.recipeId))
    if(!before||!after||!a||!b||exactLink!==JSON.stringify([source.id,source.createdAt]))return
    const canonical=JSON.stringify(['brewmate.v60-sweetness-outcome-witness',6,key,stableJson(source),stableJson(child),
      stableJson(before),stableJson(after),exactLink,get(decisionKey(source)),get(decisionKey(child)),get(a),get(b),
      stableJson(profile),[answers.sourceGoalConfirmed,answers.samePreparationConfirmed,answers.flow,answers.finish,answers.pourCount,answers.pouringDurationS]])
    if(new TextEncoder().encode(canonical).length>LIMIT)return
    return {key,canonical,confirmation:review.witness}
  }catch{return undefined}
}
type Request={pair:SweetnessPair;answers:SweetnessAnswers;confirmation:string;confirmed:boolean;result:SweetnessResult|'skip';recordedAt:number;expectedRaw:string|null}
type Prepared={kind:'write'|'unchanged';key:string;canonical:string;confirmation:string;expectedRaw:string|null;raw:string;pair:SweetnessPair;answers:SweetnessAnswers}
type Plan=Prepared|{kind:'skip'|'reject'}
export async function planSweetnessOutcomeSave(req:Request,snapshot:Snapshot,subtle:SubtleCrypto):Promise<Plan>{
  if(req.result==='skip')return {kind:'skip'}
  if(req.confirmed!==true||!validResult(req.result)||!time(req.recordedAt)||!validPair(req.pair)||req.recordedAt<req.pair.child.createdAt)return {kind:'reject'}
  const fresh=freshSweetnessOutcome(req.pair,req.answers,snapshot)
  if(!fresh||fresh.confirmation!==req.confirmation||(snapshot.get(fresh.key)??null)!==req.expectedRaw)return {kind:'reject'}
  const {result,recordedAt,expectedRaw,confirmation}=req
  const pair=JSON.parse(JSON.stringify(req.pair)) as SweetnessPair,answers=JSON.parse(JSON.stringify(req.answers)) as SweetnessAnswers
  const hash=await outcomeDigest(fresh.canonical,subtle).catch(()=>undefined)
  const check=freshSweetnessOutcome(req.pair,req.answers,snapshot)
  if(!hash||check?.canonical!==fresh.canonical||check.confirmation!==confirmation||(snapshot.get(fresh.key)??null)!==expectedRaw)return {kind:'reject'}
  const prepared={key:fresh.key,canonical:fresh.canonical,confirmation,expectedRaw,pair,answers}
  if(expectedRaw!==null){
    const old=parseSweetnessOutcome(expectedRaw,fresh.key)
    return old&&old.witness.digest===hash&&old.result===result&&stableJson(old.answers)===stableJson(answers)
      ?{kind:'unchanged',...prepared,raw:expectedRaw}:{kind:'reject'}
  }
  const raw=JSON.stringify({version:6,source:'user_reported',pair,confirmed:true,result,recordedAt,answers,
    witness:{algorithm:'SHA-256',schema:6,digest:hash}})
  return parseSweetnessOutcome(raw,fresh.key)?{kind:'write',...prepared,raw}:{kind:'reject'}
}
/** This is a pure preflight check, not a transaction or actual write. */
export function guardSweetnessOutcomeWrite(plan:Prepared,snapshot:Snapshot,raw:string|null):boolean{
  const fresh=freshSweetnessOutcome(plan.pair,plan.answers,snapshot)
  return fresh?.key===plan.key&&fresh.canonical===plan.canonical&&fresh.confirmation===plan.confirmation&&
    raw===plan.expectedRaw&&(snapshot.get(plan.key)??null)===raw
}
export async function verifySweetnessOutcome(raw:string,key:string,snapshot:Snapshot,subtle:SubtleCrypto):Promise<boolean>{
  const record=parseSweetnessOutcome(raw,key)
  if(!record)return false
  const fresh=freshSweetnessOutcome(record.pair,record.answers,snapshot)
  if(!fresh)return false
  const hash=await outcomeDigest(fresh.canonical,subtle).catch(()=>undefined)
  return hash===record.witness.digest&&freshSweetnessOutcome(record.pair,record.answers,snapshot)?.canonical===fresh.canonical
}
