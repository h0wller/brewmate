import { withJournalMutation } from '../journalMutation'
import { captureOutcomeSnapshot, findTemperatureOutcomeForChild, freshOutcomeComparison, outcomeSnapshotsMatch, recordFor, storedOutcomeRaw } from './backupTemperatureOutcomes'
import { confirmOutcomeWrite, guardOutcomeWrite, outcomeKey, planOutcomeSave, type OutcomeBasis, type TemperatureOutcome } from './temperatureOutcome'

type Request={pair:TemperatureOutcome['pair'];answers:OutcomeBasis['answers'];result:TemperatureOutcome['result'];confirmation:string;stillCurrent:()=>boolean}
export const outcomeAnchor=(log:{id:string;createdAt:number;startedAt:number})=>({logId:log.id,createdAt:log.createdAt,startedAt:log.startedAt})
export function historicalTemperatureOutcome(child:TemperatureOutcome['pair']['child']){
  try{return findTemperatureOutcomeForChild(captureOutcomeSnapshot(localStorage),child)}catch{return undefined}
}
// Explicit Save only. Never converts a historical digest into a current confirmation.
export async function saveTemperatureOutcome(request:Request):Promise<'saved'|'rejected'|'uncertain'>{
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
      return {snapshot,comparison,inner:stored?.recordRaw??null}
    })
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
