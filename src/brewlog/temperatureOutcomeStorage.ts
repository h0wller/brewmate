import { withJournalMutation } from '../journalMutation'
import { inspectRawJsonFidelity } from '../rawJsonInspection'
import { freshStrengthOutcome, guardStrengthOutcomeWrite, parseStrengthOutcome, planStrengthOutcomeSave, strengthOutcomeKey, verifyStrengthOutcome, type StrengthPair } from './strengthOutcome'
import { captureOutcomeSnapshot, findTemperatureOutcomeForChild, freshOutcomeComparison, outcomeSnapshotsMatch, recordFor, storedOutcomeRaw } from './backupTemperatureOutcomes'
import { confirmOutcomeWrite, guardOutcomeWrite, outcomeKey, planOutcomeSave, type OutcomeBasis, type TemperatureOutcome, type DryTemperatureOutcome, type AnyTemperatureOutcome } from './temperatureOutcome'

type Request<T extends AnyTemperatureOutcome>={pair:T['pair'];answers:OutcomeBasis['answers'];result:T['result'];confirmation:string;stillCurrent:()=>boolean}
type SaveStatus='saved'|'rejected'|'uncertain'
type GoalSaveStatus=SaveStatus|'conflict'
export const outcomeAnchor=(log:{id:string;createdAt:number;startedAt:number})=>({logId:log.id,createdAt:log.createdAt,startedAt:log.startedAt})
export function historicalTemperatureOutcome(child:TemperatureOutcome['pair']['child']){
  try{return findTemperatureOutcomeForChild(captureOutcomeSnapshot(localStorage),child)}catch{return undefined}
}
/** Historical only: never relabel v1 or use a saved digest as current evidence. */
export function historicalDryTemperatureOutcome(child:DryTemperatureOutcome['pair']['child']):DryTemperatureOutcome|undefined {
  try {
    const matching:DryTemperatureOutcome[]=[]
    for(const [key,raw] of captureOutcomeSnapshot(localStorage)){
      if(!key.startsWith('brewmate.temperature-outcome.v2.'))continue
      const record=recordFor({key,raw})?.record
      const anchor=record?.pair.child
      if(record?.version===2&&anchor?.logId===child.logId&&anchor.createdAt===child.createdAt&&anchor.startedAt===child.startedAt)matching.push(record)
    }
    return matching.length===1?matching[0]:undefined
  }catch{return undefined}
}
// Explicit, typed entry points; both delegate to the one existing storage CAS.
export async function saveTemperatureOutcome(request:Request<TemperatureOutcome>):Promise<SaveStatus>{
  if(request.pair.goal!=='bitter')return 'rejected'
  const status=await saveGoalTemperatureOutcome(request)
  return status==='conflict'?'rejected':status
}
export async function saveDryTemperatureOutcome(request:Request<DryTemperatureOutcome>):Promise<GoalSaveStatus>{
  if(request.pair.goal!=='astringent')return 'rejected'
  return saveGoalTemperatureOutcome(request)
}
// Explicit Save only. Never converts a historical digest into a current confirmation.
async function saveGoalTemperatureOutcome(request:Request<AnyTemperatureOutcome>):Promise<GoalSaveStatus>{
  const {pair,answers,result,confirmation,stillCurrent}=request
  const key=outcomeKey(pair)
  if(!key)return 'rejected'
  let attempted=false
  try{
    const initial=await withJournalMutation(()=>{
      if(!stillCurrent())throw Error()
      const snapshot=captureOutcomeSnapshot(localStorage)
      const comparison=freshOutcomeComparison(pair,answers,snapshot)
      if(!comparison||comparison.confirmation!==confirmation)throw Error()
      const outer=snapshot.get(key)??null
      const stored=outer===null?undefined:recordFor({key,raw:outer})
      if(outer!==null&&stored?.lifecycle!=='active')throw Error()
      return {snapshot,comparison,inner:stored?.recordRaw??null,
        conflict:pair.goal==='astringent'&&stored?.record.version===2&&stored.record.result!==result}
    })
    // An existing exact-key dry verdict is immutable, even when the current
    // comparison is valid. Bitter callers retain the original rejection path.
    if(initial.conflict)return 'conflict'
    const plan=await planOutcomeSave({basis:initial.comparison.basis,result,confirmed:true,recordedAt:Date.now(),expectedRaw:initial.inner},crypto.subtle)
    if(plan.kind!=='write'&&plan.kind!=='unchanged')return 'rejected'
    return await withJournalMutation(()=>{
      if(!stillCurrent())return 'rejected'
      const now=captureOutcomeSnapshot(localStorage)
      const fresh=freshOutcomeComparison(pair,answers,now)
      if(!outcomeSnapshotsMatch(initial.snapshot,now)||!fresh||fresh.confirmation!==confirmation||!guardOutcomeWrite(plan,fresh.basis,initial.inner))return 'rejected'
      const outer=plan.kind==='write'?storedOutcomeRaw(plan.raw,'active'):now.get(key)!
      if(plan.kind==='write'){
        attempted=true
        try{localStorage.setItem(key,outer)}catch{/* Read back; never roll back blindly. */}
      }
      const after=captureOutcomeSnapshot(localStorage)
      const expected=new Map(now).set(key,outer)
      const parsed=recordFor({key,raw:after.get(key)??''})
      const verified=freshOutcomeComparison(pair,answers,after)
      if(!outcomeSnapshotsMatch(expected,after)||parsed?.lifecycle!=='active'||!verified||verified.confirmation!==confirmation||!confirmOutcomeWrite(plan,verified.basis,parsed.recordRaw))return attempted?'uncertain':'rejected'
      return 'saved'
    })
  }catch{return attempted?'uncertain':'rejected'}
}

type StrengthOutcome=NonNullable<ReturnType<typeof parseStrengthOutcome>>
type StrengthSaveRequest={pair:StrengthPair;answers:OutcomeBasis['answers'];result:StrengthOutcome['result'];confirmation:string;stillCurrent:()=>boolean}
const strengthPrefix='brewmate.temperature-outcome.v3.'
type StrengthEnvelope={version:1;lifecycle:'active'|'dormant'|'archived';recordRaw:string}
function strengthEnvelope(key:string,raw:string){
  try{
    if(raw.length>16*1024||new TextEncoder().encode(raw).length>16*1024||inspectRawJsonFidelity(raw)!=='ok')return
    const v=JSON.parse(raw) as StrengthEnvelope
    if(!v||Object.getPrototypeOf(v)!==Object.prototype||Object.keys(v).length!==3||
      !['version','lifecycle','recordRaw'].every(k=>Object.hasOwn(v,k))||v.version!==1||
      !['active','dormant','archived'].includes(v.lifecycle)||typeof v.recordRaw!=='string')return
    const record=parseStrengthOutcome(v.recordRaw,key)
    if(record)return {envelope:v,record}
  }catch{return undefined}
}
// Clone only the exact, already parsed active envelope into the pure inner
// planner. The outer raw snapshot remains the actual CAS authority.
function strengthInnerSnapshot(snapshot:ReadonlyMap<string,string>,key:string,outer:string|null){
  const inner=new Map(snapshot)
  if(outer===null){inner.delete(key);return {inner,raw:null}}
  const parsed=strengthEnvelope(key,outer)
  if(!parsed||parsed.envelope.lifecycle!=='active')return
  const raw=parsed.envelope.recordRaw
  inner.set(key,raw)
  return {inner,raw,record:parsed.record}
}
type StrengthHistory={kind:'none'|'blocked'}|{kind:'candidate';key:string;outer:string;record:StrengthOutcome;snapshot:ReadonlyMap<string,string>}
export function readStrengthHistory(child:StrengthPair['child']):StrengthHistory{
  try{
    const snapshot=captureOutcomeSnapshot(localStorage)
    const matching=[...snapshot].filter(([key])=>{
      if(!key.startsWith(strengthPrefix))return false
      try{
        const tuple=JSON.parse(key.slice(strengthPrefix.length))
        return Array.isArray(tuple)&&Array.isArray(tuple[1])&&
          tuple[1][0]===child.logId&&tuple[1][1]===child.createdAt&&tuple[1][2]===child.startedAt
      }catch{return false}
    })
    if(!matching.length)return {kind:'none'}
    if(matching.length!==1)return {kind:'blocked'}
    const [[key,outer]]=matching,parsed=strengthEnvelope(key,outer)
    if(!parsed||parsed.envelope.lifecycle!=='active')return {kind:'blocked'}
    return {kind:'candidate',key,outer,record:parsed.record,snapshot}
  }catch{return {kind:'blocked'}}
}
/** Historical display only. Never feed into next-trial memory. Re-read all
 * protected dependencies after hashing; stale raw is retained, not used. */
export async function verifyStrengthHistory(candidate:Extract<StrengthHistory,{kind:'candidate'}>):Promise<boolean>{
  try{
    const parsed=strengthEnvelope(candidate.key,candidate.outer)
    return !!parsed&&parsed.envelope.lifecycle==='active'&&
      candidate.snapshot.get(candidate.key)===candidate.outer&&
      await verifyStrengthOutcome(parsed.envelope.recordRaw,candidate.key,candidate.snapshot,crypto.subtle)&&
      outcomeSnapshotsMatch(candidate.snapshot,captureOutcomeSnapshot(localStorage))
  }catch{return false}
}
/** One cooperative journal lock per phase, no nested lock or I/O while
 * hashing. The caller's live confirmation must survive both phases. */
export async function saveStrengthOutcome(request:StrengthSaveRequest):Promise<GoalSaveStatus>{
  const {pair,answers,result,confirmation,stillCurrent}=request
  const key=strengthOutcomeKey(pair)
  if(!key)return 'rejected'
  let attempted=false
  try{
    const initial=await withJournalMutation(()=>{
      if(!stillCurrent())throw Error()
      const snapshot=captureOutcomeSnapshot(localStorage),outer=snapshot.get(key)??null
      const inner=strengthInnerSnapshot(snapshot,key,outer)
      const fresh=freshStrengthOutcome(pair,answers,snapshot)
      if(!inner||!fresh||fresh.confirmation!==confirmation)throw Error()
      return {snapshot,outer,inner,conflict:!!inner.record&&inner.record.result!==result}
    })
    if(initial.conflict)return 'conflict'
    const plan=await planStrengthOutcomeSave({pair,answers,result,confirmed:true,confirmation,recordedAt:Date.now(),expectedRaw:initial.inner.raw},
      initial.inner.inner,crypto.subtle)
    if(plan.kind!=='write'&&plan.kind!=='unchanged')return 'rejected'
    return await withJournalMutation(()=>{
      if(!stillCurrent())return 'rejected'
      const now=captureOutcomeSnapshot(localStorage),outer=now.get(key)??null
      if(!outcomeSnapshotsMatch(initial.snapshot,now)||outer!==initial.outer)return 'rejected'
      const inner=strengthInnerSnapshot(now,key,outer)
      const fresh=freshStrengthOutcome(pair,answers,now)
      if(!inner||!fresh||fresh.confirmation!==confirmation||!guardStrengthOutcomeWrite(plan,inner.inner,inner.raw))return 'rejected'
      const next=plan.kind==='write'?JSON.stringify({version:1,lifecycle:'active',recordRaw:plan.raw}):outer
      if(next===null||strengthEnvelope(key,next)?.envelope.recordRaw!==plan.raw)return 'rejected'
      if(plan.kind==='write'){
        attempted=true
        try{localStorage.setItem(key,next)}catch{/* Read back; never roll back blindly. */}
      }
      const after=captureOutcomeSnapshot(localStorage),expected=new Map(now).set(key,next)
      const verified=freshStrengthOutcome(pair,answers,after)
      if(!stillCurrent()||!outcomeSnapshotsMatch(expected,after)||verified?.canonical!==plan.canonical||
        verified.confirmation!==confirmation||strengthEnvelope(key,after.get(key)??'')?.envelope.recordRaw!==plan.raw)return attempted?'uncertain':'rejected'
      return 'saved'
    })
  }catch{return attempted?'uncertain':'rejected'}
}
