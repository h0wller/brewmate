import {withJournalMutation} from '../journalMutation'
import {captureOutcomeSnapshot,outcomeSnapshotsMatch,protectedRecordFor,switchSweetnessProof} from './backupTemperatureOutcomes'
import {switchSweetnessKey,type SwitchSweetnessOutcome} from './switchSweetnessOutcome'
import {outcomeDigest} from './temperatureOutcome'

type Request=Pick<SwitchSweetnessOutcome,'pair'|'result'|'aroma'>&{stillCurrent:()=>boolean}

export async function saveSwitchSweetness({pair,result,aroma,stillCurrent}:Request):Promise<'saved'|'stale'|'conflict'|'uncertain'>{
  let attempted=false
  try{
    const key=switchSweetnessKey(pair)
    if(!key||!stillCurrent())return 'stale'
    const snapshot=captureOutcomeSnapshot(localStorage)
    const prior=snapshot.get(key)
    const stored=prior===undefined?undefined:protectedRecordFor({key,raw:prior})
    const old=stored?.record
    if(prior!==undefined&&(stored?.lifecycle!=='active'||old?.version!==7||old.result!==result||old.aroma!==aroma))return 'conflict'
    const facts={version:7,source:'user_reported',pair,confirmed:true,result,aroma,recordedAt:old?.recordedAt??Date.now(),
      answers:{sourceGoalConfirmed:true,samePreparationConfirmed:true}} as const
    const canonical=switchSweetnessProof(facts,key,snapshot)
    if(!canonical)return 'stale'
    const digest=await outcomeDigest(canonical,crypto.subtle)
    if(old&&old.witness.digest!==digest)return 'conflict'
    const recordRaw=JSON.stringify({...facts,witness:{algorithm:'SHA-256',schema:7,digest}})
    const raw=prior??JSON.stringify({version:1,lifecycle:'active',recordRaw})
    if(!protectedRecordFor({key,raw}))return 'stale'
    return await withJournalMutation(()=>{
      const live=captureOutcomeSnapshot(localStorage)
      if(!outcomeSnapshotsMatch(snapshot,live)||!stillCurrent()||switchSweetnessProof(facts,key,live)!==canonical)return 'stale' as const
      if(prior===undefined){
        attempted=true
        try{localStorage.setItem(key,raw)}catch{/* confirm by readback */}
      }
      return outcomeSnapshotsMatch(new Map(snapshot).set(key,raw),captureOutcomeSnapshot(localStorage))?'saved' as const:'uncertain' as const
    })
  }catch{return attempted?'uncertain':'stale'}
}
