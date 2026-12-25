/**
 * Isolated R&D controller: a single CURRENT initialized worker, one active OCR
 * request. A cancelled initialization is retired, never adopted. Tesseract's
 * factory can still be in flight until it exposes its handle; terminate on
 * delivery, even if a newer generation is active.
 */
export function createRetainedReader({factory,timeoutMs=45000,onPhase=()=>{},now=()=>performance.now()}){
 let current=null, active=null, generation=0, closed=false;
 const counters={created:0,loaded:0,terminateCalled:0,terminateFailed:0,opaqueInitFailures:0};
 const pendingRetired=new Set();
 const emit=(phase,slot)=>onPhase({phase,generation:slot.id});
 const errorOf=v=>v instanceof Error||v instanceof DOMException?v:new Error(String(v));
 const stale=()=>new Error('RETIRED_WORKER_GENERATION');
 const busy=()=>new Error('OCR_BUSY');
 // Exactly one termination call per returned worker. Handles are immutable
 // per slot, old slot errors cannot destroy a newer worker.
 function terminate(slot){
  if(!slot.handle)return Promise.resolve();
  if(!slot.termination){
   slot.detach?.();slot.detach=undefined;counters.terminateCalled++;
   slot.termination=Promise.resolve().then(()=>slot.handle.terminate()).catch(()=>{
    counters.terminateFailed++;closed=true;
    // A worker that cannot be retired safely is a hard failure, not reusable.
    if(active&&active.slot!==slot)fail(active,new Error('WORKER_TERMINATION_FAILED'));
    else if(current&&current!==slot)void retire(current);
   });
  }
  return slot.termination;
 }
 function retire(slot){
  if(!slot)return Promise.resolve();
  slot.retired=true;
  if(current===slot)current=null;
  if(!slot.handle&&slot.initializing)pendingRetired.add(slot.id);
  return terminate(slot);
 }
 function fail(req,reason){
  if(active!==req||req.failed)return;
  req.failed=true;req.reason=errorOf(reason);
  // Retire before settling cancellation; a later generation never sees this handle.
  void retire(req.slot);
  req.stop.reject(req.reason);
 }
 function slotError(slot,e){
  if(slot.retired||current!==slot)return;
  if(active?.slot===slot)fail(active,e);
  else void retire(slot);
 }
 async function initialize(slot){
  try {
   // Supply a generation-scoped error callback to Tesseract.
   slot.initializing=true;counters.created++;
   const promise=factory(e=>slotError(slot,e));
   emit('init-started',slot);
   const handle=await promise;
   slot.handle=handle;counters.loaded++;
   pendingRetired.delete(slot.id);
   if(slot.retired||current!==slot||closed){await terminate(slot);throw stale();}
   // Tesseract's pinned v7 runtime exposes its native worker (not a public TS
   // contract). Subscribe only when adapter exposes that handle. Deadline is
   // still enforced if no native event can be observed.
   slot.detach=handle.subscribeFailure?.(e=>slotError(slot,e));
   await handle.configure();
   if(slot.retired||current!==slot||closed){await terminate(slot);throw stale();}
   return handle;
  }catch(e){if(!slot.handle)counters.opaqueInitFailures++;await retire(slot);throw e;}
  finally{slot.initializing=false;pendingRetired.delete(slot.id);}
 }
 async function read(jpeg,signal=new AbortController().signal){
  if(closed)throw Error('OCR_CLOSED');
  if(active)throw busy();
  // Tesseract v7 exposes no raw handle until createWorker resolves. Permit
  // one replacement despite a pending/opaque failed init, but never spawn
  // unbounded hidden workers if the old initialization cannot be cleaned.
  if(!current&&pendingRetired.size+counters.opaqueInitFailures>=2)throw Error('OCR_INIT_CLEANUP_PENDING');
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)]);
  deadline.throwIfAborted();
  const local=current??{id:++generation,retired:false,handle:null};
  const reused=current===local;
  if(!reused)current=local;
  const stop=Promise.withResolvers();
  // A synchronous factory callback or cancellation before first race is
  // attached must never create an unhandled rejection.
  stop.promise.catch(()=>{});
  const req={slot:local,stop,failed:false};
  active=req;
  const abort=()=>fail(req,deadline.reason);
  deadline.addEventListener('abort',abort,{once:true});
  if(deadline.aborted)abort();
  const start=now();
  try{
   if(req.failed)throw req.reason;
   const handle=reused?local.handle:await Promise.race([initialize(local),stop.promise]);
   const initMs=reused?0:now()-start;
   if(req.failed||local.retired||current!==local||closed)throw req.reason??stale();
   deadline.throwIfAborted();
   const recStart=now();
   const response=handle.recognize(jpeg);
   emit('recognize-started',local);
   const result=await Promise.race([response,stop.promise]);
   if(req.failed||local.retired||current!==local||closed)throw req.reason??stale();
   deadline.throwIfAborted();
   // Only the accepted generation and this request can publish its own text.
   const text=result.data.text.trim().slice(0,4000);
   return {text,initMs,recognizeMs:now()-recStart,generation:local.id,reused};
  }catch(e){
   await retire(local);
   throw req.reason??e;
  }finally{
   deadline.removeEventListener('abort',abort);
   if(active===req)active=null;
  }
 }
 async function dispose(){
  closed=true;
  const req=active;
  if(req)fail(req,new Error('OCR_DISPOSED'));
  await retire(req?.slot??current);
 }
 function status(){return {...counters,current:current?.id??null,busy:!!active,closed,pendingRetired:[...pendingRetired]};}
 return {read,dispose,status};
}
