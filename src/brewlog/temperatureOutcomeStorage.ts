import { withJournalMutation } from '../journalMutation'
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
