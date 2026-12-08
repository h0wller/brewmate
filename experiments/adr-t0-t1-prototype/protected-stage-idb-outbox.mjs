// I1 (#185): single-intent outbox experiment, never imported by the app.
// One occupied slot, no automatic clearing/rotation. A caller must bind the
// transport to the same authenticated subject and dataset for the whole call.
// This is neither an auth boundary nor protection from arbitrary origin scripts.
import { STAGE_STORE } from './protected-stage-idb.mjs'
export const OUTBOX_SLOT='experimental-protected-outbox-v1'

const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)
const exactKeys=(value,keys)=>object(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k))
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const maxGeneration=2147483647
const validGeneration=n=>Number.isInteger(n)&&n>=1&&n<=maxGeneration
const requestKeys=['p_code','p_contract_version','p_expected_generation','p_expected_updated_at','p_operation_id','p_data']
const receiptKeys=['status','committed_generation','committed_updated_at']

// Only the experiment's UTC ISO timestamps, up to PostgreSQL microseconds.
// Validate calendar fields before lexicographic comparison. Never round the
// wire token through Date or replace it with a local clock value.
function timestampKey(value){
  if(typeof value!=='string')return null
  const parts=/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(?:Z|\+00:00)$/.exec(value)
  if(!parts)return null
  const millis=Date.parse(parts[1]+'Z')
  if(!Number.isFinite(millis)||new Date(millis).toISOString().slice(0,19)!==parts[1])return null
  return parts[1]+'.'+(parts[2]??'').padEnd(6,'0')
}

function copyScope(scope){
  if(!object(scope)||typeof scope.subject!=='string'||!scope.subject.trim()||
    typeof scope.code!=='string'||!scope.code.trim()||scope.code.length>128)return null
  return {subject:scope.subject,code:scope.code}
}

function parseRequest(raw,scope){
  if(typeof raw!=='string'||!raw)return null
  try{
    const value=JSON.parse(raw)
    if(!exactKeys(value,requestKeys)||value.p_code!==scope.code||
      value.p_contract_version!==1||!validGeneration(value.p_expected_generation)||
      value.p_expected_generation===maxGeneration||!timestampKey(value.p_expected_updated_at)||
      typeof value.p_operation_id!=='string'||!uuid.test(value.p_operation_id)||!object(value.p_data))return null
    return value
  }catch{return null}
}

function validReceipt(value,request){
  if(!exactKeys(value,receiptKeys)||value.status!=='committed'||
    value.committed_generation!==request.p_expected_generation+1)return false
  const actual=timestampKey(value.committed_updated_at)
  return actual!==null&&actual>timestampKey(request.p_expected_updated_at)
}

function parseRecord(value){
  if(typeof value!=='string')return null
  try{
    const record=JSON.parse(value)
    if(!exactKeys(record,['version','scope','raw','receipt'])||record.version!==1||
      !exactKeys(record.scope,['subject','code'])||!copyScope(record.scope))return null
    const request=parseRequest(record.raw,record.scope)
    if(!request||(record.receipt!==null&&!validReceipt(record.receipt,request)))return null
    return record
  }catch{return null}
}

const sameScope=(left,right)=>left.subject===right.subject&&left.code===right.code
const sameReceipt=(a,b)=>a.status===b.status&&a.committed_generation===b.committed_generation&&a.committed_updated_at===b.committed_updated_at
function errorStatus(error){
  if(error?.name==='QuotaExceededError')return 'quota'
  if(!error||error.name==='AbortError')return 'aborted'
  return 'storage_failed'
}

// Read and conditionally write exactly one slot in a single transaction.
// The callback may schedule more IDB requests synchronously, never network I/O.
// Report a successful result only after transaction completion.
function transact(db,mode,decide){
  return new Promise(resolve=>{
    let tx
    try{tx=db.transaction(STAGE_STORE,mode)}
    catch(error){resolve({status:errorStatus(error)});return}
    let outcome={status:'storage_failed'},failure
    tx.oncomplete=()=>resolve(outcome)
    tx.onabort=()=>resolve({status:failure??errorStatus(tx.error)})
    const abort=error=>{
      failure=errorStatus(error)
      try{tx.abort()}catch{/* already aborting */}
    }
    const safely=fn=>()=>{try{fn()}catch(error){abort(error)}}
    try{
      const store=tx.objectStore(STAGE_STORE)
      const cursor=store.openCursor(OUTBOX_SLOT)
      cursor.onsuccess=safely(()=>{
        const exists=cursor.result!==null
        const record=exists?parseRecord(cursor.result.value):null
        if(exists&&!record){outcome={status:'corrupt'};return}
        const decision=decide(record)
        if(!decision.write){outcome=decision.result;return}
        const bytes=JSON.stringify(decision.write)
        const req=exists?store.put(bytes,OUTBOX_SLOT):store.add(bytes,OUTBOX_SLOT)
        req.onsuccess=safely(()=>{
          const check=store.get(OUTBOX_SLOT)
          check.onsuccess=safely(()=>{
            if(check.result!==bytes){abort(new Error('outbox readback mismatch'));return}
            outcome=decision.result
          })
        })
      })
      // Default IDB request error behavior aborts the transaction.
    }catch(error){abort(error)}
  })
}

const result=status=>({result:{status}})
export function prepareProtectedOperation(db,scope,raw){
  const bound=copyScope(scope)
  if(!bound||!parseRequest(raw,bound))return Promise.resolve({status:'invalid'})
  return transact(db,'readwrite',record=>{
    if(record){
      if(!sameScope(record.scope,bound))return result('scope_mismatch')
      return result(record.raw===raw?'verified_repeat':'divergent')
    }
    return {write:{version:1,scope:bound,raw,receipt:null},result:{status:'prepared'}}
  })
}

export function readProtectedOperation(db,scope){
  const bound=copyScope(scope)
  if(!bound)return Promise.resolve({status:'invalid'})
  return transact(db,'readonly',record=>{
    if(!record)return result('absent')
    if(!sameScope(record.scope,bound))return result('scope_mismatch')
    return {result:record.receipt===null?{status:'pending',raw:record.raw}:
      {status:'committed',raw:record.raw,receipt:record.receipt}}
  })
}

function acknowledge(db,scope,raw,receipt){
  return transact(db,'readwrite',record=>{
    if(!record)return result('absent')
    if(!sameScope(record.scope,scope))return result('scope_mismatch')
    if(record.raw!==raw)return result('divergent')
    if(record.receipt!==null)return result(sameReceipt(record.receipt,receipt)?'committed':'receipt_mismatch')
    return {write:{...record,receipt},result:{status:'committed'}}
  })
}

/** Only an explicitly resumed, durably prepared intent may be sent.
 * Receipt shape is checked against that exact request; transport authenticity
 * and request/response binding are the caller's responsibility. The returned
 * receipt is historical, not permission to apply a remote snapshot.
 */
export async function resumeProtectedOperation(db,scope,transport){
  const bound=copyScope(scope)
  if(!bound||typeof transport!=='function')return {status:'invalid'}
  const stored=await readProtectedOperation(db,bound)
  if(stored.status==='committed')return {status:'committed'}
  if(stored.status!=='pending')return stored
  let receipt
  try{
    const response=await transport(stored.raw)
    const request=parseRequest(stored.raw,bound)
    if(!request||!validReceipt(response,request))return {status:'unconfirmed'}
    receipt={status:'committed',committed_generation:response.committed_generation,
      committed_updated_at:response.committed_updated_at}
  }catch{return {status:'unconfirmed'}}
  return acknowledge(db,bound,stored.raw,receipt)
}
