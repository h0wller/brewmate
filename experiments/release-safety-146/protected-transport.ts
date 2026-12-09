// #146 disposable browser transport experiment. Never included in the product
// except by the isolated runner's temporary worktree patch. No production Auth,
// local namespace activation, raw-v2, or general endpoint support.
import type { SyncConfig, SyncData, SyncStore, syncWithStore } from '../sync'
import type { LocalSyncData } from '../merge'
import { buildPayload, mergeData, sanitizeData, stableJson } from '../merge'
import { stageExtractionRecords } from '../../storage'
import { withJournalMutation } from '../../journalMutation'
import { STAGE_STORE } from './protected-stage-idb.mjs'
import { OUTBOX_SLOT, prepareProtectedOperation, readProtectedOperation, resumeProtectedOperation } from './protected-stage-idb-outbox.mjs'

const ORIGIN='http://127.0.0.1:4173'
const ENDPOINT='https://release-safety-146.invalid'
const scope={subject:'11111111-1111-4111-8111-111111111111',code:'BM-Q146-PROT-TEST'}
const DB='brewmate-qa146-protected-v1'
const pendingMessage='Защищённая синхронизация не подтверждена. Исходная операция сохранена; повторите синхронизацию.'
const stopMessage='Защищённая синхронизация остановлена. Сохраните локальные данные; автоматическая замена не выполнена.'
const committedConflict='Сервер подтвердил предыдущую операцию, но локальное согласование с новой версией требует проверки. Исходные данные сохранены. Новая запись не отправлена.'
type Revision={status:'ok';data:Record<string,unknown>;generation:number;updated_at:string}
type Committed=Extract<Awaited<ReturnType<typeof readProtectedOperation>>, {status:'committed'}>
const appliedCandidates=new WeakMap<SyncData,Committed>()

// Narrow same-A recovery: only independently identifiable, immutable
// observations added to an otherwise identical snapshot. Do not equate
// arbitrary array reorderings, unknown field loss, or changed cup/tombstone
// data. The comparison is parsed JSON value equality, not raw-v2 evidence.
function observationSignatures(value:unknown):Map<string,string>|null{
  if(!Array.isArray(value))return null
  const records=new Map<string,string>()
  for(const record of value){
    if(!record||typeof record!=='object'||Array.isArray(record)||
      typeof record.id!=='string'||!record.id||records.has(record.id))return null
    records.set(record.id,stableJson(record))
  }
  return records
}
// Compare the acknowledged projection with the fresh observation state
// immediately after local apply, while the actual journal lock is held.
// This is an observation-at-apply check, not a global dirty-state tracker,
// a proof of raw-byte equality, or a claim about later writes/other stores.
export function qa146ObservationDrift(confirmed:SyncData,fresh:LocalSyncData):boolean{
  if(fresh.stagedExtraction?.size)return true
  const expected=observationSignatures(confirmed.extractionRecords??[])
  const actual=observationSignatures(fresh.extractionRecords??[])
  if(!expected||!actual||expected.size!==actual.size)return true
  for(const [id,signature] of expected)if(actual.get(id)!==signature)return true
  return false
}
function compareObservations(previous:Record<string,unknown>,fresh:Record<string,unknown>,added:boolean):boolean{
  const {extractionRecords:before,...oldRest}=previous
  const {extractionRecords:after,...freshRest}=fresh
  if(stableJson(oldRest)!==stableJson(freshRest))return false
  const oldMap=observationSignatures(before),newMap=observationSignatures(after)
  if(!oldMap||!newMap||(added?newMap.size<=oldMap.size:newMap.size!==oldMap.size))return false
  for(const [id,signature] of oldMap)if(newMap.get(id)!==signature)return false
  return true
}

// The immutable archive is also the local-apply witness. A receipt alone
// does not authorize retirement. Never overwrite an archive, delete a pending
// slot, or retire a different active operation. All comparisons and mutations
// use the same IDB readwrite transaction and acknowledge only on completion.
function archiveApplied(db:IDBDatabase,done:Committed,retire:boolean):Promise<boolean>{
  const expected=JSON.stringify({version:1,scope,raw:done.raw,receipt:done.receipt})
  const key='qa146-applied:'+JSON.parse(done.raw).p_operation_id
  return new Promise(resolve=>{
    let tx:IDBTransaction
    try{tx=db.transaction(STAGE_STORE,'readwrite')}catch{resolve(false);return}
    let success=false
    tx.oncomplete=()=>resolve(success)
    tx.onabort=()=>resolve(false)
    const abort=()=>{try{tx.abort()}catch{/* already aborted */}}
    try{
      const store=tx.objectStore(STAGE_STORE)
      const active=store.openCursor(OUTBOX_SLOT)
      active.onsuccess=()=>{
        try{
          // Active bytes must be those verified by the pinned outbox reader.
          if(active.result?.value!==expected)return
          const archived=store.openCursor(key)
          archived.onsuccess=()=>{
            try{
              const existing=archived.result
              if(existing&&existing.value!==expected)return
              if(retire){
                if(!existing)return
                const removed=store.delete(OUTBOX_SLOT)
                removed.onsuccess=()=>{
                  const check=store.openCursor(OUTBOX_SLOT)
                  check.onsuccess=()=>{if(check.result!==null)abort();else success=true}
                }
              }else if(existing){success=true}
              else{
                const added=store.add(expected,key)
                added.onsuccess=()=>{
                  const check=store.openCursor(key)
                  check.onsuccess=()=>{if(check.result?.value!==expected)abort();else success=true}
                }
              }
            }catch{abort()}
          }
        }catch{abort()}
      }
    }catch{abort()}
  })
}

// Called only by the disposable Settings integration after runSync.apply
// confirms local application, not when the server merely returns a receipt.
export async function qa146MarkApplied(merged:SyncData):Promise<boolean>{
  const done=appliedCandidates.get(merged)
  if(!done)return false
  let db:IDBDatabase|undefined
  try{db=await openOutbox();return await archiveApplied(db,done,false)}
  catch{return false}
  finally{db?.close();appliedCandidates.delete(merged)}
}

function openOutbox():Promise<IDBDatabase>{
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open(DB,1)
    req.onupgradeneeded=()=>req.result.createObjectStore(STAGE_STORE)
    req.onsuccess=()=>resolve(req.result)
    req.onerror=()=>reject(new Error(stopMessage))
    req.onblocked=()=>reject(new Error(stopMessage))
  })
}
export async function qa146ProtectedSync(cfg:SyncConfig,local:LocalSyncData|(()=>LocalSyncData),run:typeof syncWithStore):Promise<SyncData>{
  // Fail closed on all other endpoints and codes. Signed fixture JWT is supplied
  // only by the disposable browser setup; real Auth is not implemented here.
  if(location.origin!==ORIGIN||cfg.url!==ENDPOINT||cfg.code!==scope.code||!cfg.anonKey)throw Error(stopMessage)
  const auth=cfg.anonKey
  const rpc=async(name:'protected_read_probe'|'protected_write_receipt_probe',raw:string)=>{
    const res=await fetch(ENDPOINT+'/rest/v1/rpc/'+name,{
      method:'POST',headers:{Authorization:'Bearer '+auth,'Content-Type':'application/json'},
      body:raw,signal:AbortSignal.timeout(15000)})
    if(!res.ok)throw Error(stopMessage)
    return res.json()
  }
  const read=async():Promise<Revision>=>{
    const v=await rpc('protected_read_probe',JSON.stringify({p_code:scope.code,p_contract_version:1}))
    if(v?.status!=='ok'||!Number.isInteger(v.generation)||v.generation<1||
      typeof v.updated_at!=='string'||!v.data||typeof v.data!=='object'||Array.isArray(v.data))throw Error(stopMessage)
    return v
  }
  const transport=(raw:string)=>rpc('protected_write_receipt_probe',raw)
  const db=await openOutbox()
  try{
    const initial=await readProtectedOperation(db,scope)
    const submitNew=async()=>{
      // Reuse the current app's existing merge/build/preserve path rather than
      // inventing a second payload format or accepting an injected server write.
      let rev:Revision|undefined
      const store:SyncStore={
        async read(){rev=await read();return {data:rev.data,updatedAt:rev.updated_at}},
        async insert(){throw Error(stopMessage)},
        async update(row,expectedUpdatedAt){
          if(!rev||row.id!==scope.code||expectedUpdatedAt!==rev.updated_at)throw Error(stopMessage)
          const raw=JSON.stringify({p_code:scope.code,p_contract_version:1,
            p_expected_generation:rev.generation,p_expected_updated_at:rev.updated_at,
            p_operation_id:crypto.randomUUID(),p_data:row.data})
          const prepared=await prepareProtectedOperation(db,scope,raw)
          if(prepared.status!=='prepared')throw Error(stopMessage)
          const sent=await resumeProtectedOperation(db,scope,transport)
          if(sent.status!=='committed')throw Error(pendingMessage)
          return {updated:true}
        }
      }
      await run(scope.code,local,store,Date.now,stageExtractionRecords,withJournalMutation)
    }
    if(initial.status==='absent')await submitNew()
    else if(initial.status==='pending'){
      // Explicit Settings click resumes only the original durable bytes.
      const sent=await resumeProtectedOperation(db,scope,transport)
      if(sent.status!=='committed')throw Error(pendingMessage)
    }else if(initial.status!=='committed')throw Error(stopMessage)
    // Only a later explicit click can start a new intent, and only if
    // the previous exact receipt was durably marked locally applied.
    let mayRotate=initial.status==='committed'
    for(;;){
      const done=await readProtectedOperation(db,scope)
      if(done.status!=='committed')throw Error(pendingMessage)
      const intent=JSON.parse(done.raw)
      const current=await read()
      const sameRevision=current.generation===done.receipt.committed_generation&&
        current.updated_at===done.receipt.committed_updated_at&&
        stableJson(current.data)===stableJson(intent.p_data)
      const newer=current.generation>done.receipt.committed_generation&&
        current.updated_at!==done.receipt.committed_updated_at
      const additiveRecovery=newer&&compareObservations(intent.p_data,current.data,true)
      if(!sameRevision&&!additiveRecovery)throw Error(committedConflict)
      const candidate=await withJournalMutation(()=>{
        const {stagedExtraction,...snapshot}=typeof local==='function'?local():local
        const merged=mergeData(snapshot,sanitizeData(current.data),stagedExtraction)
        const proposed=buildPayload(current.data,merged)
        // mergeData retains the local observation insertion order. For
        // additive recovery only, compare full unique records by ID, never
        // use order as a reason to write back or replace newer server data.
        const identical=stableJson(proposed)===stableJson(current.data)||
          (additiveRecovery&&compareObservations(proposed,current.data,false))
        return {merged,changed:!identical}
      }).catch(error=>{if(additiveRecovery)throw Error(committedConflict);throw error})
      if(!candidate.changed){
        appliedCandidates.set(candidate.merged,done)
        return candidate.merged
      }
      // A newer revision may be read and locally reconciled, but this slice
      // never auto-rotates it into a new write when a local edit differs.
      if(additiveRecovery)throw Error(committedConflict)
      if(!mayRotate||!await archiveApplied(db,done,true))throw Error(stopMessage)
      // The old exact bytes are still archived. A crash here leaves an
      // empty active slot, not an unconfirmed overwritten intent.
      mayRotate=false
      await submitNew()
    }
  }finally{db.close()}
}
