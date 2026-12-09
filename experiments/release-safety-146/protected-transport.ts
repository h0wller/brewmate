// #146 disposable browser transport experiment. Never included in the product
// except by the isolated runner's temporary worktree patch. No production Auth,
// local namespace activation, raw-v2, automatic rotation or general endpoint support.
import type { SyncConfig, SyncData, SyncStore, syncWithStore } from '../sync'
import type { LocalSyncData } from '../merge'
import { buildPayload, mergeData, sanitizeData, stableJson } from '../merge'
import { stageExtractionRecords } from '../../storage'
import { withJournalMutation } from '../../journalMutation'
import { STAGE_STORE } from './protected-stage-idb.mjs'
import { prepareProtectedOperation, readProtectedOperation, resumeProtectedOperation } from './protected-stage-idb-outbox.mjs'

const ORIGIN='http://127.0.0.1:4173'
const ENDPOINT='https://release-safety-146.invalid'
const scope={subject:'11111111-1111-4111-8111-111111111111',code:'BM-Q146-PROT-TEST'}
const DB='brewmate-qa146-protected-v1'
const pendingMessage='Защищённая синхронизация не подтверждена. Исходная операция сохранена; повторите синхронизацию.'
const stopMessage='Защищённая синхронизация остановлена. Сохраните локальные данные; автоматическая замена не выполнена.'
type Revision={status:'ok';data:Record<string,unknown>;generation:number;updated_at:string}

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
    if(initial.status==='absent'){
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
    }else if(initial.status==='pending'){
      // Explicit Settings click resumes only the original durable bytes.
      const sent=await resumeProtectedOperation(db,scope,transport)
      if(sent.status!=='committed')throw Error(pendingMessage)
    }else if(initial.status!=='committed')throw Error(stopMessage)
    // A receipt is historical. Never apply the old payload blindly after a
    // newer remote commit or after divergent local changes.
    const done=await readProtectedOperation(db,scope)
    if(done.status!=='committed')throw Error(pendingMessage)
    const intent=JSON.parse(done.raw)
    const current=await read()
    if(current.generation!==done.receipt.committed_generation||
      current.updated_at!==done.receipt.committed_updated_at||
      stableJson(current.data)!==stableJson(intent.p_data))throw Error(stopMessage)
    return await withJournalMutation(()=>{
      const {stagedExtraction,...snapshot}=typeof local==='function'?local():local
      const merged=mergeData(snapshot,sanitizeData(current.data),stagedExtraction)
      if(stableJson(buildPayload(current.data,merged))!==stableJson(current.data))throw Error(stopMessage)
      return merged
    })
  }finally{db.close()}
}
