import {withJournalMutation} from '../journalMutation'
import {classifyOutcomeEntry,captureOutcomeSnapshot,outcomeSnapshotsMatch,protectedRecordFor,moccaSweetnessProof} from './backupTemperatureOutcomes'
import {MOCCA_SWEETNESS_PREFIX,moccaSweetnessKey,type MoccaSweetnessOutcome} from './moccamasterSweetnessOutcome'
import {outcomeDigest} from './temperatureOutcome'

type Request=Pick<MoccaSweetnessOutcome,'pair'|'result'|'aroma'>&{stillCurrent:()=>boolean}

export async function saveMoccaSweetness({pair,result,aroma,stillCurrent}:Request):Promise<'saved'|'stale'|'conflict'|'uncertain'>{
  let attempted=false
  try{
    const key=moccaSweetnessKey(pair)
    if(!key||!stillCurrent())return 'stale'
    const snapshot=captureOutcomeSnapshot(localStorage)
    const prior=snapshot.get(key)
    const stored=prior===undefined?undefined:protectedRecordFor({key,raw:prior})
    const old=stored?.record
    if(prior!==undefined&&(stored?.lifecycle!=='active'||old?.version!==8||old.result!==result||old.aroma!==aroma))return 'conflict'
    const facts={version:8,source:'user_reported',pair,confirmed:true,result,aroma,recordedAt:old?.recordedAt??Date.now(),
      answers:{sourceGoalConfirmed:true,samePreparationConfirmed:true}} as const
    const canonical=moccaSweetnessProof(facts,key,snapshot)
    if(!canonical)return 'stale'
    const digest=await outcomeDigest(canonical,crypto.subtle)
    if(old&&old.witness.digest!==digest)return 'conflict'
    const recordRaw=JSON.stringify({...facts,witness:{algorithm:'SHA-256',schema:8,digest}})
    const raw=prior??JSON.stringify({version:1,lifecycle:'active',recordRaw})
    if(!protectedRecordFor({key,raw}))return 'stale'
    return await withJournalMutation(()=>{
      const live=captureOutcomeSnapshot(localStorage)
      if(!outcomeSnapshotsMatch(snapshot,live)||!stillCurrent()||moccaSweetnessProof(facts,key,live)!==canonical)return 'stale' as const
      if(prior===undefined){
        attempted=true
        try{localStorage.setItem(key,raw)}catch{/* confirm by readback */}
      }
      return outcomeSnapshotsMatch(new Map(snapshot).set(key,raw),captureOutcomeSnapshot(localStorage))?'saved' as const:'uncertain' as const
    })
  }catch{return attempted?'uncertain':'stale'}
}

type History={kind:'none'|'blocked'}|{kind:'candidate';entry:{key:string;raw:string};record:MoccaSweetnessOutcome;snapshot:ReadonlyMap<string,string>}
export function readMoccaSweetnessHistory(child:MoccaSweetnessOutcome['pair']['child']):History{
  try{
    const snapshot=captureOutcomeSnapshot(localStorage)
    const matches=[...snapshot].filter(([key])=>{
      if(!key.startsWith(MOCCA_SWEETNESS_PREFIX))return false
      try{
        const tuple=JSON.parse(key.slice(MOCCA_SWEETNESS_PREFIX.length))?.[1]
        return Array.isArray(tuple)&&tuple[0]===child.logId&&tuple[1]===child.createdAt&&tuple[2]===child.startedAt
      }catch{return false}
    })
    if(!matches.length)return {kind:'none'}
    if(matches.length!==1)return {kind:'blocked'}
    const [[key,raw]]=matches,entry={key,raw},stored=protectedRecordFor(entry)
    if(stored?.lifecycle!=='active'||stored.record.version!==8)return {kind:'blocked'}
    return {kind:'candidate',entry,record:stored.record,snapshot}
  }catch{return {kind:'blocked'}}
}

export async function verifyMoccaSweetnessHistory({entry,snapshot}:Extract<History,{kind:'candidate'}>){
  try{
    return await classifyOutcomeEntry(entry,snapshot,crypto.subtle)==='active'&&
      outcomeSnapshotsMatch(snapshot,captureOutcomeSnapshot(localStorage))
  }catch{return false}
}
