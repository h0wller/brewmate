import { withJournalMutation } from '../journalMutation'
import { captureOutcomeSnapshot, outcomeSnapshotsMatch, protectedRecordFor } from './backupTemperatureOutcomes'
import { SWITCH_OUTCOME_PREFIX, freshSwitchOutcome, guardSwitchOutcomeWrite, switchOutcomeKey, planSwitchOutcomeSave, verifySwitchOutcome, type SwitchOutcome, type SwitchStrengthPair, type SwitchAttestation, type SwitchResult } from './switchStrengthOutcome'

type SaveRequest={pair:SwitchStrengthPair;attestation:SwitchAttestation;result:SwitchResult;confirmation:string;stillCurrent:()=>boolean}
type SaveStatus='saved'|'rejected'|'uncertain'|'conflict'
type Snapshot=ReadonlyMap<string,string>
const parse=(key:string,raw:string)=>{
  const stored=protectedRecordFor({key,raw})
  if(stored?.record.version===5)return {...stored,record:stored.record}
}
function innerSnapshot(snapshot:Snapshot,key:string,outer:string|null){
  const inner=new Map(snapshot)
  if(outer===null){inner.delete(key);return {inner,raw:null}}
  const stored=parse(key,outer)
  if(stored?.lifecycle!=='active')return
  inner.set(key,stored.recordRaw)
  return {inner,raw:stored.recordRaw,record:stored.record}
}
type History={kind:'none'|'blocked'}|{kind:'candidate';key:string;outer:string;record:SwitchOutcome;snapshot:Snapshot}
export function readSwitchStrengthHistory(child:SwitchStrengthPair['child']):History{
  try{
    const snapshot=captureOutcomeSnapshot(localStorage)
    const matching=[...snapshot].filter(([key])=>{
      if(!key.startsWith(SWITCH_OUTCOME_PREFIX))return false
      try{
        const tuple=JSON.parse(key.slice(SWITCH_OUTCOME_PREFIX.length))
        return Array.isArray(tuple)&&Array.isArray(tuple[1])&&tuple[1][0]===child.logId&&tuple[1][1]===child.createdAt&&tuple[1][2]===child.startedAt
      }catch{return false}
    })
    if(!matching.length)return {kind:'none'}
    if(matching.length!==1)return {kind:'blocked'}
    const [[key,outer]]=matching,stored=parse(key,outer)
    if(stored?.lifecycle!=='active')return {kind:'blocked'}
    return {kind:'candidate',key,outer,record:stored.record,snapshot}
  }catch{return {kind:'blocked'}}
}
export async function verifySwitchStrengthHistory(candidate:Extract<History,{kind:'candidate'}>):Promise<boolean>{
  try{
    const stored=parse(candidate.key,candidate.outer)
    return stored?.lifecycle==='active'&&candidate.snapshot.get(candidate.key)===candidate.outer&&
      await verifySwitchOutcome(stored.recordRaw,candidate.key,candidate.snapshot,crypto.subtle)&&
      outcomeSnapshotsMatch(candidate.snapshot,captureOutcomeSnapshot(localStorage))
  }catch{return false}
}
export async function saveSwitchStrengthOutcome(request:SaveRequest):Promise<SaveStatus>{
  const {pair,attestation,result,confirmation,stillCurrent}=request
  const key=switchOutcomeKey(pair)
  if(!key)return 'rejected'
  let attempted=false
  try{
    const initial=await withJournalMutation(()=>{
      if(!stillCurrent())throw Error()
      const snapshot=captureOutcomeSnapshot(localStorage),outer=snapshot.get(key)??null
      const inner=innerSnapshot(snapshot,key,outer)
      const fresh=freshSwitchOutcome(pair,attestation,snapshot)
      if(!inner||!fresh||fresh.confirmation!==confirmation)throw Error()
      return {snapshot,outer,inner,conflict:!!inner.record&&inner.record.result!==result}
    })
    if(initial.conflict)return 'conflict'
    const plan=await planSwitchOutcomeSave({pair,attestation,result,confirmed:true,confirmation,recordedAt:Date.now(),expectedRaw:initial.inner.raw},initial.inner.inner,crypto.subtle)
    if(plan.kind!=='write'&&plan.kind!=='unchanged')return 'rejected'
    return await withJournalMutation(()=>{
      if(!stillCurrent())return 'rejected'
      const now=captureOutcomeSnapshot(localStorage),outer=now.get(key)??null
      if(!outcomeSnapshotsMatch(initial.snapshot,now)||outer!==initial.outer)return 'rejected'
      const inner=innerSnapshot(now,key,outer)
      const fresh=freshSwitchOutcome(pair,attestation,now)
      if(!inner||!fresh||fresh.confirmation!==confirmation||!guardSwitchOutcomeWrite(plan,inner.inner,inner.raw))return 'rejected'
      const next=plan.kind==='write'?JSON.stringify({version:1,lifecycle:'active',recordRaw:plan.raw}):outer
      if(next===null||parse(key,next)?.recordRaw!==plan.raw)return 'rejected'
      if(plan.kind==='write'){
        attempted=true
        try{localStorage.setItem(key,next)}catch{/* Read back; never roll back blindly. */}
      }
      const after=captureOutcomeSnapshot(localStorage),expected=new Map(now).set(key,next)
      const verified=freshSwitchOutcome(pair,attestation,after)
      if(!stillCurrent()||!outcomeSnapshotsMatch(expected,after)||verified?.canonical!==plan.canonical||
        verified.confirmation!==confirmation||parse(key,after.get(key)??'')?.recordRaw!==plan.raw)return attempted?'uncertain':'rejected'
      return 'saved'
    })
  }catch{return attempted?'uncertain':'rejected'}
}
