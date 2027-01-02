import { inspectRawJsonFidelity } from '../rawJsonInspection'
import { stableJson } from '../sync/merge'
import { parseBrewObservation } from './brewObservation'
import { DECISION_CLEARED_VALUE } from './cupDecision'

/** Inert persistence kernel. A caller must first verify the live R2 comparison
 * (unique parents, tombstones, repeat plans, timing, comparable water/grinder,
 * prior/current observations, explicit same-goal confirmation). No I/O here. */
export const TEMPERATURE_OUTCOME_PREFIX = 'brewmate.temperature-outcome.v1.'
const DRY_TEMPERATURE_OUTCOME_PREFIX = 'brewmate.temperature-outcome.v2.'
const WITNESS_LIMIT = 1024 * 1024
const RECORD_LIMIT = 4096
type Anchor = { logId: string; createdAt: number; startedAt: number }
type Goal = 'bitter' | 'astringent'
type Pair<G extends Goal = Goal> = { source: Anchor; child: Anchor; goal: G }
const schemaFor = (goal: Goal) => goal === 'bitter' ? 1 as const : 2 as const
type Result = 'better' | 'worse' | 'same' | 'unknown'
// Only operator-reported answers needed to resume the same R2 comparison.
// null = not reported, never a measured zero or a confirmed timer finish.
type Answers = { flow: 'normal'; finish: 'with-timer' | null; pourCount: number | null; pouringDurationS: number | null }
type Witness<V extends 1 | 2> = { algorithm: 'SHA-256'; schema: V; digest: string }
type GoalOutcome<G extends Goal, V extends 1 | 2> = {
  version: V; source: 'user_reported'; pair: Pair<G>; confirmed: true
  result: Result; recordedAt: number; answers: Answers; witness: Witness<V>
}
// The live historical/guidance UI continues to consume only the original v1.
export type TemperatureOutcome = GoalOutcome<'bitter', 1>
export type DryTemperatureOutcome = GoalOutcome<'astringent', 2>
export type AnyTemperatureOutcome = TemperatureOutcome | DryTemperatureOutcome
/** Transient inputs from freshly validated retained data. JSON objects can
 * differ in key order; sidecar strings are byte-exact (null = missing). */
export type OutcomeBasis = {
  pair: Pair; sourceRow: string; childRow: string; sourcePlan: string; childPlan: string
  link: string; sourceDecision: string | null; childDecision: string | null
  sourceObservation: string | null; childObservation: string | null; answers: Answers
}
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(v))
const exact = (v: Record<string, unknown>, keys: string[]) =>
  Reflect.ownKeys(v).length === keys.length && keys.every(key => Object.hasOwn(v,key))
const timestamp = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0
const id = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= 256 && !!v.trim() && !Object.hasOwn(Object.prototype,v)
const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0
const digest = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
function anchor(v: unknown): v is Anchor {
  return object(v) && exact(v,['logId','createdAt','startedAt']) && id(v.logId) &&
    timestamp(v.createdAt) && timestamp(v.startedAt) && v.startedAt <= v.createdAt
}
function pairValid(v: unknown): v is Pair {
  return object(v) && exact(v,['source','child','goal']) && anchor(v.source) && anchor(v.child) &&
    (v.goal === 'bitter' || v.goal === 'astringent') && v.source.logId !== v.child.logId && v.source.createdAt <= v.child.startedAt
}
function validAnswers(v: unknown): v is Answers {
  return object(v) && exact(v,['flow','finish','pourCount','pouringDurationS']) && v.flow === 'normal' &&
    (v.finish === null || v.finish === 'with-timer') &&
    (v.pourCount === null || (positive(v.pourCount) && Number.isSafeInteger(v.pourCount))) &&
    (v.pouringDurationS === null || positive(v.pouringDurationS))
}
const validResult = (v: unknown): v is Result => v === 'better' || v === 'worse' || v === 'same' || v === 'unknown'
const validDecision = (v: unknown) => v === null || v === DECISION_CLEARED_VALUE || v === 'Доработать' || v === 'Повторить'
const sameAnchor = (a: Anchor,b: Anchor) => a.logId === b.logId && a.createdAt === b.createdAt && a.startedAt === b.startedAt
export function outcomeKey(pair: unknown) {
  if (!pairValid(pair)) return
  const tuple = (a: Anchor) => [a.logId,a.createdAt,a.startedAt]
  return (pair.goal === 'bitter' ? TEMPERATURE_OUTCOME_PREFIX : DRY_TEMPERATURE_OUTCOME_PREFIX) + JSON.stringify([tuple(pair.source),tuple(pair.child),pair.goal])
}
function boundedJson(raw: unknown, limit: number): unknown {
  if (typeof raw !== 'string' || raw.length > limit || new TextEncoder().encode(raw).length > limit ||
      inspectRawJsonFidelity(raw) !== 'ok') throw new Error('Unconfirmed JSON')
  return JSON.parse(raw)
}
function canonicalRow(raw: string, a: Anchor) {
  const v=boundedJson(raw,WITNESS_LIMIT)
  if (!object(v) || v.id !== a.logId || v.createdAt !== a.createdAt || v.startedAt !== a.startedAt || v.method !== 'v60') throw new Error('Unconfirmed parent')
  return stableJson(v)
}
function canonicalPlan(raw: string) {
  const v=boundedJson(raw,WITNESS_LIMIT)
  if (!object(v)) throw new Error('Unconfirmed plan')
  return stableJson(v)
}
function validObservation(raw: string|null, a: Anchor, answers: Answers) {
  if (raw === null) return true
  boundedJson(raw,WITNESS_LIMIT)
  const record=parseBrewObservation(raw)
  if (!record || !sameAnchor(record.cup,a)) return false
  const report=record.answers
  return !report || ((!report.flow || report.flow === 'normal') && (!report.finish || report.finish === 'with-timer') &&
    (report.pourCount === undefined || answers.pourCount === null || report.pourCount === answers.pourCount) &&
    (report.pouringDurationS === undefined || answers.pouringDurationS === null || report.pouringDurationS === answers.pouringDurationS))
}
/** Canonical format: same exact v1 tuple, v2 domain separated by schema2 and
 * v2 key with the only new goal. UTF-8 of a JSON tuple in fixed order; retained rows/
 * plans use stableJson (UTF-16 lexical key ordering), raw sidecars literal
 * strings, not parsed projections. No Unicode normalization. Never persist
 * this transient canonical string. Unknown parent schema must be vetoed by the
 * R2 caller, not treated as eligible merely because hashing succeeds. */
export function canonicalOutcomeWitness(basis: OutcomeBasis): string | undefined {
  try {
    if (!object(basis) || !exact(basis,['pair','sourceRow','childRow','sourcePlan','childPlan','link',
      'sourceDecision','childDecision','sourceObservation','childObservation','answers']) ||
      !pairValid(basis.pair) || !validAnswers(basis.answers) || !validDecision(basis.sourceDecision) || !validDecision(basis.childDecision)) return
    const {pair,answers}=basis
    if (basis.link !== JSON.stringify([pair.source.logId,pair.source.createdAt]))return
    // Bound the aggregate before allocating a second copy.
    const fragments=[basis.sourceRow,basis.childRow,basis.sourcePlan,basis.childPlan,basis.link,basis.sourceObservation,basis.childObservation]
    if (fragments.some(v=>v!==null&&typeof v!=='string') || fragments.reduce((n,v)=>n+(v?.length??0),0)>WITNESS_LIMIT)return
    if (!validObservation(basis.sourceObservation,pair.source,answers) || !validObservation(basis.childObservation,pair.child,answers))return
    const canonical=JSON.stringify(['brewmate.temperature-outcome-witness',schemaFor(pair.goal),outcomeKey(pair),
      canonicalRow(basis.sourceRow,pair.source),canonicalRow(basis.childRow,pair.child),
      canonicalPlan(basis.sourcePlan),canonicalPlan(basis.childPlan),basis.link,
      basis.sourceDecision,basis.childDecision,basis.sourceObservation,basis.childObservation,
      [answers.flow,answers.finish,answers.pourCount,answers.pouringDurationS]])
    return new TextEncoder().encode(canonical).length<=WITNESS_LIMIT?canonical:undefined
  } catch { return undefined }
}
/** Hash outside any lock/transaction. Refuse unavailable crypto, no fallback. */
export async function outcomeDigest(canonical: string, subtle: SubtleCrypto): Promise<string> {
  const bytes=new TextEncoder().encode(canonical)
  if (bytes.length>WITNESS_LIMIT)throw new Error('Witness exceeds bound')
  const result=await subtle.digest('SHA-256',bytes)
  if (result.byteLength!==32)throw new Error('Invalid digest')
  return Array.from(new Uint8Array(result),n=>n.toString(16).padStart(2,'0')).join('')
}
export function parseGoalTemperatureOutcome(raw: string): AnyTemperatureOutcome | null {
  try {
    const v=boundedJson(raw,RECORD_LIMIT)
    if (!object(v) || !exact(v,['version','source','pair','confirmed','result','recordedAt','answers','witness']) ||
        v.source!=='user_reported' || !pairValid(v.pair) || v.version!==schemaFor(v.pair.goal) || v.confirmed!==true || !validResult(v.result) ||
        !timestamp(v.recordedAt) || v.recordedAt<v.pair.child.createdAt || !validAnswers(v.answers) ||
        !object(v.witness) || !exact(v.witness,['algorithm','schema','digest']) ||
        v.witness.algorithm!=='SHA-256' || v.witness.schema!==v.version || !digest(v.witness.digest))return null
    return v as AnyTemperatureOutcome
  } catch {return null}
}
/** Existing public parser remains bitter-only; do not relabel V2 as old UI history. */
export function parseTemperatureOutcome(raw: string): TemperatureOutcome | null {
  const parsed=parseGoalTemperatureOutcome(raw)
  return parsed?.version===1?parsed:null
}
type WritePlan={kind:'write';key:string;canonical:string;expectedRaw:null;raw:string}
type UnchangedPlan={kind:'unchanged';key:string;canonical:string;expectedRaw:string;raw:string}
type SavePlan=WritePlan|UnchangedPlan|{kind:'skip'|'reject'}
type SaveRequest={basis:OutcomeBasis;result:Result|'skip';confirmed:boolean;recordedAt:number;expectedRaw:string|null}
/** Pure prepare; call only for explicit save on a fresh eligible R2 review.
 * No replacement, clear, revival or write performed here. */
export async function planOutcomeSave(request:SaveRequest,subtle:SubtleCrypto):Promise<SavePlan>{
  if(request.result==='skip')return {kind:'skip'}
  if(request.confirmed!==true || !validResult(request.result) || !timestamp(request.recordedAt))return {kind:'reject'}
  const canonical=canonicalOutcomeWitness(request.basis)
  if(!canonical)return {kind:'reject'}
  // Snapshot before awaiting crypto so a mutated input cannot produce new
  // answers or identity under an old digest.
  const key=outcomeKey(request.basis.pair)!
  const pair=JSON.parse(JSON.stringify(request.basis.pair)) as Pair
  const answers=JSON.parse(JSON.stringify(request.basis.answers)) as Answers
  const {result,recordedAt,expectedRaw}=request
  const hash=await outcomeDigest(canonical,subtle).catch(()=>undefined)
  if(!hash || canonicalOutcomeWitness(request.basis)!==canonical)return {kind:'reject'}
  if(expectedRaw!==null){
    const old=parseGoalTemperatureOutcome(expectedRaw)
    return old && outcomeKey(old.pair)===key && old.witness.digest===hash && old.result===result &&
      stableJson(old.answers)===stableJson(answers)?{kind:'unchanged',key,canonical,expectedRaw,raw:expectedRaw}:{kind:'reject'}
  }
  const version=schemaFor(pair.goal)
  const record={version,source:'user_reported',pair,confirmed:true,result,recordedAt,answers,
    witness:{algorithm:'SHA-256',schema:version,digest:hash}}
  const raw=JSON.stringify(record)
  return parseGoalTemperatureOutcome(raw)?{kind:'write',key,canonical,expectedRaw:null,raw}:{kind:'reject'}
}
/** Compare freshly validated input and raw key under cooperative lock; caller
 * must also veto tombstone/duplicate/unreadable parents, and never write if
 * eligibility has changed. This does not claim atomicity or perform CAS I/O. */
export function guardOutcomeWrite(plan:WritePlan|UnchangedPlan,fresh:OutcomeBasis,raw:string|null):boolean{
  return plan.key===outcomeKey(fresh.pair)&& raw===plan.expectedRaw && canonicalOutcomeWitness(fresh)===plan.canonical
}
export function confirmOutcomeWrite(plan:WritePlan|UnchangedPlan,fresh:OutcomeBasis,raw:string|null):boolean{
  return raw===plan.raw && plan.key===outcomeKey(fresh.pair)&&canonicalOutcomeWitness(fresh)===plan.canonical
}
/** Lifecycle authority comes from the subsequent protected storage/restore
 * layer. Once observed dormant/archived, never reclassify active silently. */
export function outcomeHistoryStatus(record:TemperatureOutcome,pair:Pair,freshDigest:string|undefined,
  lifecycle:'active'|'dormant'|'archived'):'current'|'stale'|'dormant'|'archived'{
  if(lifecycle==='archived'||lifecycle==='dormant')return lifecycle
  return outcomeKey(record.pair)===outcomeKey(pair)&&digest(freshDigest)&&freshDigest===record.witness.digest?'current':'stale'
}
