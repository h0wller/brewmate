/** Synthetic-only orchestration pilot building on the exact #465 prototype.
 * Intent + ledger, cup, and recovery are separate native IDB commits.
 * No global exactly-once, no AppData/BrewLog/sync/backup integration. */
import {
  beginSavedCup, confirmedCup, cupAnchorKey, openBagRecoveryDb, recoverIntent,
  savedCupEventId, savedCupOperationId, readLedger, seedLedger,
  type ConfirmedCupRecord, type CupAnchor, type DoseSource, type FaultPoint,
  type LedgerRecord, type PendingIntent, type RecoveryOutcome, type SaveCupInput,
} from './bagRecovery'

const ORIGIN='http://127.0.0.1:43149'
const DB='bm454-independent-synthetic-pilot-v1'
const UNASSIGNED='__bm454_synthetic_unassigned__'
const STORES=['cups','intents','ledgers']
interface Snapshot {
  cups: ConfirmedCupRecord[]
  intents: PendingIntent[]
  ledgers: LedgerRecord[]
}
type PilotOutcome=RecoveryOutcome & {operationId:string}
export type PilotSaveResult=PilotOutcome | {status:'response-lost'; boundary:FaultPoint; operationId:string}
type Gate=RecoveryOutcome & {ready:boolean}

function guard(){
  if(globalThis.location?.origin!==ORIGIN||globalThis.navigator?.serviceWorker?.controller)throw new Error('UNSAFE_SYNTHETIC_ORIGIN')
}
export async function openPilotDb(){guard();const db=await openBagRecoveryDb(DB);db.onversionchange=()=>db.close();return db}
export async function seedPilotBag(db:IDBDatabase,bagId:string,initialMg:number|null){
  guard();if(bagId===UNASSIGNED)throw new Error('Reserved synthetic bag ID')
  return seedLedger(db,bagId,initialMg)
}

// Small synthetic fixture only: read all three stores under the same native
// lock and queue synchronous decisions in active request callback. Resolve
// only after native oncomplete, not after an individual request success.
function transaction<T>(db:IDBDatabase,mode:IDBTransactionMode,run:(tx:IDBTransaction,state:Snapshot)=>T):Promise<T>{
  guard()
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(STORES,mode)
    let result:T,reason:unknown
    const state={} as Snapshot
    let remaining=STORES.length
    const abort=(error:unknown)=>{reason=error;try{tx.abort()}catch{/* native tx may already be aborting */}}
    tx.oncomplete=()=>resolve(result)
    tx.onabort=()=>reject(reason??tx.error??new Error('TRANSACTION_ABORT'))
    const read=<K extends keyof Snapshot>(store:K)=>{
      const req=tx.objectStore(store).getAll() as IDBRequest<Snapshot[K]>
      req.onsuccess=()=>{
        state[store]=req.result
        if(--remaining===0)try{result=run(tx,state)}catch(error){abort(error)}
      }
    }
    try{read('cups');read('intents');read('ledgers')}catch(error){abort(error)}
  })
}
export function readPilotState(db:IDBDatabase):Promise<Snapshot>{return transaction(db,'readonly',(_tx,state)=>state)}
const ledgerOf=(s:Snapshot,id:string)=>s.ledgers.find(row=>row.bagId===id)
const intentOf=(s:Snapshot,id:string)=>s.intents.find(row=>row.operationId===id)
const cupOf=(s:Snapshot,anchor:CupAnchor)=>s.cups.find(row=>row.key===cupAnchorKey(anchor))
const samePayload=(intent:PendingIntent,input:SaveCupInput)=>intent.kind==='saved-cup'&&intent.bagId===input.bagId&&
  intent.anchor!==undefined&&cupAnchorKey(intent.anchor)===cupAnchorKey(input.anchor)&&
  intent.doseMg===input.doseMg&&intent.doseSource===input.doseSource
const knownEvent=(s:Snapshot,anchor:CupAnchor)=>s.ledgers.some(ledger=>ledger.events.some(e=>e.id===savedCupEventId(anchor)))
const base=(s:Snapshot,input:SaveCupInput,status:RecoveryOutcome['status'],reason?:string):RecoveryOutcome=>({
  status,deducted:false,reason,remainingMg:ledgerOf(s,input.bagId)?.remainingMg??null,
})
const gate=(s:Snapshot,input:SaveCupInput,status:RecoveryOutcome['status'],ready:boolean,reason?:string):Gate=>({
  ...base(s,input,status,reason),ready,
})
function validated(input:SaveCupInput):SaveCupInput{
  const {bagId,anchor,doseMg,doseSource,operationId}=structuredClone(input)
  confirmedCup({bagId,anchor,doseMg,doseSource})
  if(bagId===UNASSIGNED||operationId!==savedCupOperationId(bagId,anchor))throw new Error('Invalid stable operation ID or bag')
  return {bagId,anchor,doseMg,doseSource,operationId}
}
function validRecordedDose(record:ConfirmedCupRecord,input:SaveCupInput){
  // Original unknown intent may later witness a known confirmed dose.
  // Never downgrade the recorded dose on retry.
  return record.bagId===input.bagId&&(input.doseMg===null||
    (record.doseMg===input.doseMg&&record.doseSource===input.doseSource))
}

/** Separate cup transaction, but checks intent state and cancellation under
 * the same lock as the cup write. A prior write cannot be overwritten. */
export function writePilotCup(db:IDBDatabase,request:SaveCupInput):Promise<Gate>{
  const input=validated(request)
  return transaction(db,'readwrite',(tx,state)=>{
    const intent=intentOf(state,input.operationId)
    if(!intent)return gate(state,input,'conflict',false,'intent-missing')
    if(!samePayload(intent,input))return gate(state,input,'conflict',false,'payload-mismatch')
    if(intent.status!=='pending')return gate(state,input,intent.status,false,intent.reason)
    const ledger=ledgerOf(state,input.bagId)
    const conflict=(reason:string)=>{
      // Only our exact pending intent is closed here, never a competing
      // request's intent. A later direct recovery cannot turn this refusal
      // into a debit because the original status is now terminal.
      tx.objectStore('intents').put({...intent,status:'conflict',reason})
      if(ledger){
        const entry=ledger.entries.find(row=>row.operationId===input.operationId&&row.status!=='conflict')
        if(entry){entry.status='conflict';entry.reason=reason;tx.objectStore('ledgers').put(ledger)}
      }
      return gate(state,input,'conflict',false,reason)
    }
    const matching=state.cups.filter(row=>row.anchor.cupId===input.anchor.cupId)
    const existing=cupOf(state,input.anchor)
    if(matching.length>(existing?1:0))return conflict('same-id-multiple-anchors')
    if(state.ledgers.some(row=>row.bagId!==input.bagId&&row.events.some(e=>e.id===savedCupEventId(input.anchor))))
      return conflict('cross-bag-event')
    if(existing){
      if(!validRecordedDose(existing,input))return conflict('cup-payload-mismatch')
      return gate(state,input,'pending',true,'cup-already-saved')
    }
    if(knownEvent(state,input.anchor))return conflict('orphan-ledger-event')
    const record=confirmedCup(input)
    tx.objectStore('cups').add({...record,...(ledger?{
      confirmedReconcileCount:ledger.events.filter(event=>event.kind==='reconcile').length,
    }:{})})
    return gate(state,input,'pending',true,'cup-saved')
  })
}

/** Cancel only before a saved cup exists. Cancellation is a durable intent
 * even if the first ledger boundary was never reached. */
export function cancelPilotCup(db:IDBDatabase,request:SaveCupInput):Promise<PilotOutcome>{
  const input=validated(request)
  return transaction(db,'readwrite',(tx,state)=>{
    const result=(status:RecoveryOutcome['status'],reason?:string)=>({...base(state,input,status,reason),operationId:input.operationId})
    const intent=intentOf(state,input.operationId)
    if(intent&&!samePayload(intent,input))return result('conflict','payload-mismatch')
    if(intent&&intent.status!=='pending')return result(intent.status,intent.status==='committed'?'already-committed':intent.reason)
    if(state.intents.some(row=>row.operationId!==input.operationId&&row.kind==='saved-cup'&&row.anchor&&cupAnchorKey(row.anchor)===cupAnchorKey(input.anchor)))
      return result('conflict','duplicate-cup-anchor')
    if(state.cups.some(row=>row.anchor.cupId===input.anchor.cupId)||knownEvent(state,input.anchor))
      return result('conflict','cup-already-saved')
    const cancelled:PendingIntent=intent?{...intent,status:'cancelled',reason:'cancelled-before-cup'}:{
      operationId:input.operationId,kind:'saved-cup',bagId:input.bagId,anchor:input.anchor,doseMg:input.doseMg,
      doseSource:input.doseSource,status:'cancelled',reason:'cancelled-before-cup',createdAt:Date.now(),
    }
    tx.objectStore('intents').put(cancelled)
    const ledger=ledgerOf(state,input.bagId)
    if(ledger){
      const entry=ledger.entries.find(row=>row.operationId===input.operationId&&row.status!=='conflict')
      if(entry){entry.status='cancelled';entry.reason=cancelled.reason}
      else ledger.entries.push({operationId:input.operationId,kind:'saved-cup',status:'cancelled',
        anchorKey:cupAnchorKey(input.anchor),doseMg:input.doseMg,reason:cancelled.reason})
      tx.objectStore('ledgers').put(ledger)
    }
    return result('cancelled',cancelled.reason)
  })
}

/** Confirmation is a second explicit cup write; old witness and original
 * immutable dose retained. A previously deleted cup cannot be confirmed. */
export async function confirmPilotDose(db:IDBDatabase,request:SaveCupInput,doseMg:number,doseSource:DoseSource):Promise<PilotOutcome>{
  const input=validated(request)
  if(doseMg===null||doseSource==='unknown')throw new Error('Confirmed dose must be known')
  confirmedCup({...input,doseMg,doseSource})
  const checked=await transaction(db,'readwrite',(tx,state)=>{
    const intent=intentOf(state,input.operationId)
    if(!intent||!samePayload(intent,input))return gate(state,input,'conflict',false,intent?'payload-mismatch':'intent-missing')
    if(intent.status==='cancelled'||intent.status==='conflict')return gate(state,input,intent.status,false,intent.reason)
    const cup=cupOf(state,input.anchor)
    if(!cup)return gate(state,input,'conflict',false,'cup-missing')
    if(cup.deletedAt!==undefined)return gate(state,input,'conflict',false,'cup-deleted')
    if(cup.bagId!==input.bagId||state.cups.filter(row=>row.anchor.cupId===input.anchor.cupId).length!==1)
      return gate(state,input,'conflict',false,'cup-identity-mismatch')
    if(!validRecordedDose(cup,input))return gate(state,input,'conflict',false,'cup-payload-mismatch')
    if(cup.doseMg!==null){
      if(cup.doseMg!==doseMg||cup.doseSource!==doseSource)return gate(state,input,'conflict',false,'confirmed-dose-immutable')
      return gate(state,input,'pending',true,'dose-already-confirmed')
    }
    if(intent.doseMg!==null||intent.status!=='pending'||cup.doseSource!=='unknown')
      return gate(state,input,'conflict',false,'intent-dose-mismatch')
    tx.objectStore('cups').put({...cup,doseMg,doseSource})
    return gate(state,input,'pending',true,'dose-confirmed')
  })
  if(!checked.ready){
    const {ready:_ignored,...result}=checked
    return {...result,operationId:input.operationId}
  }
  return {...await recoverIntent(db,input.operationId),operationId:input.operationId}
}

/** Six response-loss boundaries across three commits. The injected lost
 * response is explicitly unknown; it never claims that no debit happened. */
export async function savePilotCup(db:IDBDatabase,request:SaveCupInput,fault?:FaultPoint):Promise<PilotSaveResult>{
  guard()
  const input=validated(request)
  const lost=(boundary:FaultPoint)=>({status:'response-lost' as const,boundary,operationId:input.operationId})
  const withId=(outcome:RecoveryOutcome)=>({...outcome,operationId:input.operationId})
  if(fault==='before-ledger')return lost(fault)
  const begin=await beginSavedCup(db,input)
  if(fault==='after-ledger')return lost(fault)
  if(begin.status==='conflict')return withId({status:'conflict',deducted:false,reason:begin.reason,remainingMg:(await readLedger(db,input.bagId))?.remainingMg??null})
  if(begin.status!=='pending')return withId(await recoverIntent(db,input.operationId))
  if(fault==='before-cup')return lost(fault)
  const written=await writePilotCup(db,input)
  if(!written.ready){
    const {ready:_ignored,...outcome}=written
    return withId(outcome)
  }
  if(fault==='after-cup'||fault==='before-recover')return lost(fault)
  const outcome=await recoverIntent(db,input.operationId)
  if(fault==='after-recover')return lost(fault)
  return withId(outcome)
}

/** A cup without an assigned bag is a historical record only. This reserved
 * marker belongs to this synthetic DB, not a production schema or bag. */
export function saveUnassignedCup(db:IDBDatabase,input:{anchor:CupAnchor;doseMg:number|null;doseSource:DoseSource}):
  Promise<{status:'saved-unassigned'|'conflict';deducted:false;reason?:string}>{
  const record=confirmedCup({...structuredClone(input),bagId:UNASSIGNED})
  return transaction(db,'readwrite',(tx,state)=>{
    const existing=cupOf(state,record.anchor)
    if(existing){
      const same=existing.bagId===record.bagId&&existing.doseMg===record.doseMg&&existing.doseSource===record.doseSource
      return same?{status:'saved-unassigned',deducted:false}:{status:'conflict',deducted:false,reason:'cup-payload-mismatch'}
    }
    if(state.cups.some(row=>row.anchor.cupId===record.anchor.cupId)||state.intents.some(row=>row.anchor&&cupAnchorKey(row.anchor)===record.key)||knownEvent(state,record.anchor))
      return {status:'conflict',deducted:false,reason:'cup-identity-mismatch'}
    tx.objectStore('cups').add(record)
    return {status:'saved-unassigned',deducted:false}
  })
}
