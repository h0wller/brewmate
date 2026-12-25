import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { dirname,resolve } from 'node:path'
import { fileURLToPath,pathToFileURL } from 'node:url'
import { writeFile,rename } from 'node:fs/promises'
const here=dirname(fileURLToPath(import.meta.url))
const {chromium,webkit}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright')
const engines=[
  ['chromium',chromium,process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE,args:['--no-sandbox']}:{}],
  ['webkit',webkit,process.env.WEBKIT_EXECUTABLE?{executablePath:process.env.WEBKIT_EXECUTABLE}:{}],
]
const origin='http://127.0.0.1:43149'
const call=(page,name,...args)=>page.evaluate(({name,args})=>pilot[name](...args),{name,args})
const state=p=>call(p,'state')
const seed=(p,id='a',mass=100000)=>call(p,'seed',id,mass)
const input=(p,bagId='a',doseMg=12000,anchor)=>call(p,'input',bagId,doseMg,anchor)
const ledger=(s,bagId='a')=>s.ledgers.find(row=>row.bagId===bagId)
const events=(s,bagId='a')=>ledger(s,bagId).events
const kinds=(s,bagId='a')=>events(s,bagId).map(e=>e.kind)
const reload=async p=>{await p.reload();await p.waitForFunction(()=>window.pilot)}
// Test-only native transaction barrier: one harmless chained IDB get keeps
// the first overlap-scope readwrite transaction ACTIVE. No application write
// is patched or reordered. A second page can queue its actual transaction,
// observed through transaction creation, before the first lock is released.
const armTxGate=(p,hold=true)=>p.evaluate(hold=>{
  const original=IDBDatabase.prototype.transaction
  const gate={submitted:0,active:false,released:!hold,timedOut:false}
  const deadline=performance.now()+8000
  window.txGate=gate
  IDBDatabase.prototype.transaction=function(stores,mode,...rest){
    const tx=original.call(this,stores,mode,...rest)
    const names=typeof stores==='string'?[stores]:Array.from(stores)
    if(mode!=='readwrite'||!names.includes('intents'))return tx
    gate.submitted++
    if(hold&&gate.submitted===1){
      const readAgain=()=>{
        // Only a read in the fixture DB, inside the actual active transaction.
        const req=tx.objectStore('intents').get('__synthetic_test_lock__')
        req.onsuccess=()=>{
          gate.active=true
          if(performance.now()>deadline){gate.timedOut=true;gate.released=true}
          if(!gate.released)readAgain()
        }
      }
      readAgain()
    }
    return tx
  }
},hold)
const queued=(p,name,...args)=>p.evaluate(({name,args})=>{
  window.pendingOperation=pilot[name](...args).catch(error=>({threw:String(error)}))
},{name,args})
const waitTx=(p,count=1)=>p.waitForFunction(count=>window.txGate.submitted>=count,count,{polling:10})
const waitLock=p=>p.waitForFunction(()=>window.txGate.active,null,{polling:10})
const releaseTx=async p=>{
  const ok=await p.evaluate(()=>{window.txGate.released=true;return !window.txGate.timedOut})
  assert(ok,'Native transaction barrier timed out')
}
const resultOf=p=>p.evaluate(()=>window.pendingOperation)
const assertCancelled=(s,request)=>{
  assert.equal(ledger(s,request.bagId).remainingMg,100000)
  assert.deepEqual(kinds(s,request.bagId),[])
  const intent=s.intents.find(i=>i.operationId===request.operationId)
  assert.equal(intent?.status,'cancelled')
  assert.equal(s.cups.length,0)
  assert.equal(ledger(s,request.bagId).entries.filter(e=>e.status==='cancelled').length,1)
  assert.equal(ledger(s,request.bagId).entries.filter(e=>e.status==='committed').length,0)
}
const assertOne=(s,request)=>{
  assert.equal(ledger(s,request.bagId).remainingMg,100000-request.doseMg)
  assert.deepEqual(kinds(s,request.bagId),['saved-cup'])
  assert.equal(events(s,request.bagId)[0].doseMg,request.doseMg)
  assert.equal(events(s,request.bagId)[0].id,'cup-anchor:'+JSON.stringify([request.anchor.cupId,request.anchor.createdAt,request.anchor.startedAt]))
  assert.equal(s.cups.length,1);assert.equal(s.intents.filter(i=>i.kind==='saved-cup'&&i.status==='committed').length,1)
  assert.equal(ledger(s,request.bagId).entries.filter(e=>e.kind==='saved-cup'&&e.status==='committed').length,1)
}
const tests=[]
for(const boundary of ['before-ledger','after-ledger','before-cup','after-cup','before-recover','after-recover']){
  tests.push(['response lost '+boundary+' then reload and retry',async(p,q)=>{
    await seed(p);const request=await input(p)
    const result=await call(p,'save',request,boundary)
    assert.deepEqual(result,{status:'response-lost',boundary,operationId:request.operationId})
    const cut=await state(q),hasIntent=boundary!=='before-ledger',hasCup=['after-cup','before-recover','after-recover'].includes(boundary),committed=boundary==='after-recover'
    assert.equal(cut.intents.length,hasIntent?1:0);assert.equal(cut.cups.length,hasCup?1:0)
    assert.equal(events(cut).length,committed?1:0);assert.equal(ledger(cut).remainingMg,committed?88000:100000)
    if(hasIntent)assert.equal(cut.intents[0].status,committed?'committed':'pending')
    await reload(p)
    const retried=await call(p,'save',request)
    assert.equal(retried.status,'committed');assert.equal(retried.remainingMg,88000)
    const recovered=await state(q);assertOne(recovered,request)
    const again=await call(q,'save',request)
    assert.equal(again.status,'committed');assert.equal(again.deducted,false)
    assert.deepEqual(await state(p),recovered)
  }])
}
tests.push(
  ['cancel before confirmed cup blocks movement incl late legacy write',async(p,q)=>{
    await seed(p);const request=await input(p)
    await call(p,'save',request,'after-ledger')
    const cancelled=await call(q,'cancel',request)
    assert.equal(cancelled.status,'cancelled')
    let s=await state(p);assert.equal(s.cups.length,0);assert.equal(s.intents[0].status,'cancelled')
    assert.deepEqual(kinds(s),[]);assert.equal(ledger(s).remainingMg,100000)
    const guarded=await call(p,'write',request);assert.equal(guarded.status,'cancelled');assert.equal(guarded.ready,false)
    await reload(p)
    const retried=await call(p,'save',request);assert.equal(retried.status,'cancelled');assert.equal(retried.deducted,false)
    assert.equal((await state(q)).cups.length,0)
    // Non-cooperative synthetic historical writer bypasses adapter; cannot
    // fence that write, but recovery must still never deduct a cancelled intent.
    await call(q,'historicalWrite',request)
    const recovered=await call(p,'recover',request);assert.equal(recovered.status,'cancelled')
    s=await state(q);assert.equal(s.cups.length,1);assert.equal(ledger(s).remainingMg,100000);assert.deepEqual(kinds(s),[])
  }],
  ['cancelled intent never deducts despite later historical cup',async(p,q)=>{
    await seed(p);const request=await input(p)
    await call(p,'save',request,'after-ledger')
    await call(q,'cancel',request)
    await call(q,'historicalWrite',request)
    await call(p,'recover',request)
    const after=await state(q)
    // Deliberate cancellation mutation must be caught as actual 12g debit.
    assert.equal(ledger(after).remainingMg,100000)
    assert.deepEqual(kinds(after),[]);assert.equal(after.intents[0].status,'cancelled')
  }],
  ['same mass different recorded dose source remains terminal conflict',async(p,q)=>{
    await seed(p);const request=await input(p)
    await call(p,'historicalWrite',{...request,doseSource:'user-confirmed'})
    const refused=await call(q,'save',request)
    assert.equal(refused.status,'conflict');assert.equal(refused.reason,'cup-payload-mismatch')
    const before=await state(p),recovered=await call(p,'recover',request)
    assert.equal(recovered.status,'conflict');assert.equal(recovered.deducted,false)
    assert.equal(ledger(before).remainingMg,100000);assert.deepEqual(kinds(before),[])
    assert.deepEqual(await state(q),before)
  }],
  ['cancel before first intent is durable',async(p,q)=>{
    await seed(p);const request=await input(p)
    await call(p,'save',request,'before-ledger')
    assert.equal((await call(q,'cancel',request)).status,'cancelled')
    const cancelled=await state(p)
    assert.equal(cancelled.intents.length,1);assert.equal(cancelled.intents[0].status,'cancelled')
    assert.equal((await call(q,'save',request)).status,'cancelled')
    assert.deepEqual(await state(p),cancelled)
  }],
  ['review G1 native cancel lock first, begin queued from empty intent',async(p,q)=>{
    await seed(p);const request=await input(p)
    await armTxGate(p,true);await armTxGate(q,false)
    await queued(p,'cancel',request);await waitLock(p)
    await queued(q,'begin',request);await waitTx(q)
    // The true native cancel transaction owns the overlapping lock while
    // begin's transaction is already queued. Cancel must commit first.
    await releaseTx(p)
    const [cancelled,begun]=await Promise.all([resultOf(p),resultOf(q)])
    assert.equal(cancelled.status,'cancelled');assert.equal(begun.status,'cancelled')
    assert.equal(begun.duplicate,true);assertCancelled(await state(q),request)
    assert.equal((await call(q,'save',request)).status,'cancelled')
    assertCancelled(await state(p),request)
  }],
  ['review G1 native begin lock first, cancel queued from empty intent',async(p,q)=>{
    await seed(p);const request=await input(p)
    await armTxGate(p,true);await armTxGate(q,false)
    await queued(p,'begin',request);await waitLock(p)
    await queued(q,'cancel',request);await waitTx(q)
    await releaseTx(p)
    const [begun,cancelled]=await Promise.all([resultOf(p),resultOf(q)])
    assert.equal(begun.status,'pending');assert.equal(cancelled.status,'cancelled')
    assertCancelled(await state(p),request)
    assert.equal((await call(p,'save',request)).status,'cancelled')
    assertCancelled(await state(q),request)
  }],
  ['review G1 cancel first, full save queued from empty intent',async(p,q)=>{
    await seed(p);const request=await input(p)
    await armTxGate(p,true);await armTxGate(q,false)
    await queued(p,'cancel',request);await waitLock(p)
    await queued(q,'save',request);await waitTx(q);await releaseTx(p)
    const [cancelled,saved]=await Promise.all([resultOf(p),resultOf(q)])
    assert.equal(cancelled.status,'cancelled');assert.equal(saved.status,'cancelled')
    assertCancelled(await state(q),request)
  }],
  ['review G1 full save began first, cancel lock before queued cup commit',async(p,q)=>{
    await seed(p);const request=await input(p)
    await armTxGate(p,true);await armTxGate(q,true)
    await queued(p,'save',request);await waitLock(p)
    // Both operations started with no durable intent. Begin owns the
    // first transaction; cancellation is already waiting for it.
    await queued(q,'cancel',request);await waitTx(q)
    await releaseTx(p)
    // Cancellation owns the real native overlapping lock before the
    // save's second (cup) transaction can run.
    await waitLock(q);await waitTx(p,2);await releaseTx(q)
    const [saved,cancelled]=await Promise.all([resultOf(p),resultOf(q)])
    assert.equal(cancelled.status,'cancelled');assert.equal(saved.status,'cancelled')
    assertCancelled(await state(p),request)
  }],
  ['review G1 cup lock first, cancel queued while cup uncommitted',async(p,q)=>{
    await seed(p);const request=await input(p)
    await call(p,'begin',request)
    await armTxGate(p,true);await armTxGate(q,false)
    await queued(p,'write',request);await waitLock(p)
    await queued(q,'cancel',request);await waitTx(q);await releaseTx(p)
    const [written,cancelled]=await Promise.all([resultOf(p),resultOf(q)])
    assert.equal(written.ready,true)
    assert.equal(cancelled.status,'conflict');assert.equal(cancelled.reason,'cup-already-saved')
    const before=await state(q);assert.equal(before.cups.length,1);assert.deepEqual(kinds(before),[])
    const recovered=await call(q,'recover',request)
    assert.equal(recovered.status,'committed');assert.equal(recovered.deducted,true)
    assertOne(await state(p),request)
    assert.equal((await call(p,'recover',request)).deducted,false)
    assertOne(await state(q),request)
  }],
  ['review G1 full concurrent empty intent cancel or save: durable winner only',async(p,q)=>{
    await seed(p);const request=await input(p)
    const [cancelled,saved]=await Promise.all([call(p,'cancel',request),call(q,'save',request)])
    const after=await state(p)
    if(cancelled.status==='cancelled'){
      assert.equal(saved.status,'cancelled');assertCancelled(after,request)
    }else{
      assert(['conflict','committed'].includes(cancelled.status))
      assert(['cup-already-saved','already-committed'].includes(cancelled.reason))
      assert.equal(saved.status,'committed');assertOne(after,request)
    }
  }],
  ['review G3 same cupId different anchor is conservative collision, no debit',async(p,q)=>{
    await seed(p);const original=await input(p)
    assert.equal((await call(p,'save',original)).status,'committed')
    const before=await state(q)
    const other=await input(q,'a',15000,{cupId:original.anchor.cupId,createdAt:2000,startedAt:1900})
    assert.notEqual(other.operationId,original.operationId)
    const cancel=await call(q,'cancel',other)
    // Current synthetic policy reserves global cupId as collision evidence
    // even with differing timestamps. It is not proof of the same cup.
    assert.equal(cancel.status,'conflict');assert.equal(cancel.reason,'cup-already-saved')
    assert.deepEqual(await state(p),before)
    const attempted=await call(q,'save',other)
    assert.equal(attempted.status,'conflict');assert.equal(attempted.reason,'same-id-multiple-anchors')
    const after=await state(p)
    assert.deepEqual(after.cups,before.cups);assert.deepEqual(events(after),events(before))
    assert.equal(ledger(after).remainingMg,88000)
    assert.equal(after.intents.find(i=>i.operationId===other.operationId)?.status,'conflict')
    assert.equal((await call(p,'recover',other)).deducted,false)
    assert.deepEqual(await state(q),after)
  }],
  ['stale cancel payload mismatch leaves first intent unchanged',async(p,q)=>{
    await seed(p);const first=await input(p),stale=await input(q,'a',15000)
    await call(p,'save',first,'after-ledger')
    const before=await state(p),rejected=await call(q,'cancel',stale)
    assert.equal(rejected.status,'conflict');assert.equal(rejected.reason,'payload-mismatch')
    assert.deepEqual(await state(p),before)
    assert.equal((await call(p,'save',first)).status,'committed')
    assertOne(await state(q),first)
  }],
  ['review payload mismatch lost reply then repeat retains exactly one witness',async(p,q)=>{
    await seed(p);const original=await input(p),stale=await input(q,'a',15000)
    assert.equal(stale.operationId,original.operationId)
    await call(p,'save',original,'after-ledger')
    const before=await state(q)
    const refused=await call(q,'cancel',stale)
    assert.equal(refused.status,'conflict');assert.equal(refused.reason,'payload-mismatch')
    assert.deepEqual(await state(p),before)
    assert.deepEqual(await call(q,'save',stale,'after-ledger'),{status:'response-lost',boundary:'after-ledger',operationId:stale.operationId})
    const first=await state(p),witnesses=s=>ledger(s).entries.filter(e=>e.reason==='payload-mismatch'&&e.operationId===original.operationId)
    assert.equal(witnesses(first).length,1)
    assert.deepEqual(witnesses(first)[0],{operationId:original.operationId,kind:'saved-cup',status:'conflict',reason:'payload-mismatch',
      incoming:JSON.stringify([stale.bagId,JSON.stringify([stale.anchor.cupId,stale.anchor.createdAt,stale.anchor.startedAt]),15000,stale.doseSource])})
    assert.deepEqual(first.intents,before.intents);assert.deepEqual(first.cups,before.cups)
    assert.deepEqual(events(first),[]);assert.equal(ledger(first).remainingMg,100000)
    await reload(q)
    for(const tab of [q,p]){
      const retry=await call(tab,'save',stale)
      assert.equal(retry.status,'conflict');assert.equal(retry.reason,'payload-mismatch');assert.equal(retry.deducted,false)
    }
    const retried=await state(q)
    assert.equal(witnesses(retried).length,1,'REPLAY_WITNESS_COUNT')
    assert.deepEqual(retried,first)
    assert.equal((await call(p,'save',original)).status,'committed')
    const committed=await state(q);assertOne(committed,original)
    assert.deepEqual(witnesses(committed),witnesses(first))
    assert.equal((await call(q,'save',original)).deducted,false)
    assert.equal((await call(q,'save',stale)).reason,'payload-mismatch')
    assert.deepEqual(await state(p),committed)
  }],
  ['review native two-tab same mismatched payload dedup, different witnesses retained',async(p,q)=>{
    await seed(p);const original=await input(p),stale=await input(q,'a',15000)
    await call(p,'save',original,'after-ledger')
    const before=await state(q)
    await armTxGate(p,true);await armTxGate(q,false)
    await queued(p,'begin',stale);await waitLock(p)
    await queued(q,'begin',stale);await waitTx(q);await releaseTx(p)
    const pair=await Promise.all([resultOf(p),resultOf(q)])
    assert(pair.every(r=>r.status==='conflict'&&r.reason==='payload-mismatch'))
    const witnesses=s=>ledger(s).entries.filter(e=>e.status==='conflict'&&e.reason==='payload-mismatch')
    const same=await state(q);assert.equal(witnesses(same).length,1,'CONCURRENT_WITNESS_COUNT')
    const second={...stale,doseSource:'user-confirmed'},third={...stale,doseMg:18000},fourth={...stale,doseMg:null,doseSource:'unknown'}
    for(const request of [second,third,fourth,second,stale,third,fourth])assert.equal((await call(q,'save',request)).reason,'payload-mismatch')
    const distinct=await state(p);assert.equal(witnesses(distinct).length,4,'DISTINCT_WITNESS_COUNT')
    assert.equal(new Set(witnesses(distinct).map(e=>e.incoming)).size,4)
    assert.deepEqual(distinct.intents,before.intents);assert.deepEqual(distinct.cups,[])
    assert.deepEqual(events(distinct),[]);assert.equal(ledger(distinct).remainingMg,100000)
    // A real cancellation of the exact original closes only that intent.
    assert.equal((await call(q,'cancel',original)).status,'cancelled')
    const cancelled=await state(p);assertCancelled(cancelled,original)
    assert.deepEqual(witnesses(cancelled),witnesses(distinct))
    assert.equal((await call(p,'save',original)).status,'cancelled')
    assert.equal((await call(q,'save',second)).reason,'payload-mismatch')
    assert.deepEqual(await state(q),cancelled)
  }],
  ['review mismatch witness native rollback, retry records only one entry',async(p,q)=>{
    await seed(p);const original=await input(p),stale=await input(q,'a',15000)
    await call(p,'save',original,'after-ledger')
    const before=await state(q)
    const aborted=await p.evaluate(async stale=>{
      const originalPut=IDBObjectStore.prototype.put
      let wrote=false
      IDBObjectStore.prototype.put=function(...args){
        const req=originalPut.apply(this,args)
        if(this.name==='ledgers')req.addEventListener('success',()=>{wrote=true;this.transaction.abort()},{once:true})
        return req
      }
      try{await pilot.begin(stale);return {wrote,refused:false}}catch{return {wrote,refused:true}}
      finally{IDBObjectStore.prototype.put=originalPut}
    },stale)
    assert.deepEqual(aborted,{wrote:true,refused:true})
    assert.deepEqual(await state(q),before)
    assert.equal((await call(q,'save',stale)).reason,'payload-mismatch')
    const once=await state(p)
    assert.equal(ledger(once).entries.filter(e=>e.reason==='payload-mismatch').length,1)
    assert.equal((await call(p,'save',stale)).reason,'payload-mismatch')
    const repeated=await state(q)
    assert.equal(ledger(repeated).entries.filter(e=>e.reason==='payload-mismatch').length,1,'ROLLBACK_RETRY_WITNESS_COUNT')
    assert.deepEqual(repeated,once)
    assert.equal((await call(p,'save',original)).status,'committed');assertOne(await state(q),original)
  }],
  ['cancel after confirmed cup refuses, committed cancellation no refund',async(p,q)=>{
    await seed(p);const request=await input(p)
    await call(p,'save',request,'after-cup')
    const saved=await state(q)
    const refused=await call(q,'cancel',request)
    assert.equal(refused.status,'conflict');assert.equal(refused.reason,'cup-already-saved')
    assert.deepEqual(await state(p),saved)
    assert.equal((await call(p,'recover',request)).status,'committed')
    const committed=await state(q)
    const after=await call(q,'cancel',request);assert.equal(after.status,'committed');assert.equal(after.reason,'already-committed')
    assert.deepEqual(await state(p),committed);assertOne(committed,request)
  }],
  ['two tabs same cup and same dose recover one event',async(p,q)=>{
    await seed(p);const request=await input(p)
    const results=await Promise.all([call(p,'save',request),call(q,'save',request)])
    assert(results.every(result=>result.status==='committed'))
    assert.equal(results.filter(r=>r.deducted).length,1)
    assertOne(await state(q),request)
  }],
  ['two tabs different dose, actual winner retained (no scheduling assumption)',async(p,q)=>{
    await seed(p);const a=await input(p),b=await input(q,'a',15000)
    const results=await Promise.all([call(p,'save',a),call(q,'save',b)])
    assert.equal(results.filter(r=>r.status==='committed').length,1)
    const loser=results.find(r=>r.status==='conflict');assert.equal(loser?.reason,'payload-mismatch')
    const winner=results[0].status==='committed'?a:b
    const saved=await state(q);assertOne(saved,winner)
    assert.equal(saved.intents[0].doseMg,winner.doseMg)
    assert.equal(saved.cups[0].doseMg,winner.doseMg)
  }],
  ['two tabs same global cup different bags cannot both deduct',async(p,q)=>{
    await seed(p,'a');await seed(p,'b');const a=await input(p,'a'),b=await input(q,'b')
    const results=await Promise.all([call(p,'save',a),call(q,'save',b)])
    assert.equal(results.filter(r=>r.status==='committed').length,1)
    assert.equal(results.find(r=>r.status==='conflict')?.reason,'duplicate-cup-anchor')
    const winner=results[0].status==='committed'?a:b,loser=winner===a?b:a
    const saved=await state(q)
    assertOne(saved,winner);assert.equal(ledger(saved,loser.bagId).remainingMg,100000);assert.deepEqual(kinds(saved,loser.bagId),[])
  }],
  ['deterministic cancel and save interleavings',async(p,q)=>{
    await seed(p);const request=await input(p)
    // Interleave after durable begin, before cup. Cancellation wins the same
    // lock; this represents the dangerous old two-transaction gap.
    await call(p,'begin',request)
    const results=await Promise.all([call(p,'write',request),call(q,'cancel',request)])
    const after=await state(p)
    if(results[0].ready){
      assert.equal(results[1].reason,'cup-already-saved')
      assert.equal(after.cups.length,1)
      assert.equal((await call(q,'recover',request)).status,'committed')
      assertOne(await state(p),request)
    }else{
      assert.equal(results[0].status,'cancelled');assert.equal(results[1].status,'cancelled')
      assert.equal(after.cups.length,0);assert.equal(ledger(after).remainingMg,100000);assert.deepEqual(kinds(after),[])
    }
  }],
  ['unknown dose later confirmed immutable and retry idempotent',async(p,q)=>{
    await seed(p);const request=await input(p,'a',null)
    const saved=await call(p,'save',request)
    assert.equal(saved.status,'pending');assert.equal(saved.reason,'unknown-dose')
    let s=await state(q);assert.equal(ledger(s).remainingMg,null);assert.deepEqual(kinds(s),['saved-cup'])
    const first=await call(q,'confirm',request,12000)
    assert.equal(first.status,'committed');assert.equal(first.remainingMg,88000)
    s=await state(p);assert.deepEqual(kinds(s),['saved-cup','correct-cup'])
    assert.equal(s.cups[0].doseMg,12000);assert.equal(s.cups[0].doseSource,'user-confirmed')
    assert.equal((await call(p,'inventory','a')).knownCupConsumptionMg,12000)
    const again=await call(q,'confirm',request,12000)
    assert.equal(again.status,'committed');assert.equal(again.deducted,false)
    const mismatch=await call(q,'confirm',request,13000)
    assert.equal(mismatch.reason,'confirmed-dose-immutable')
    assert.deepEqual(await state(p),s)
    // Retrying original unknown input after confirmation does not downgrade it.
    assert.equal((await call(q,'save',request)).status,'committed')
    assert.deepEqual(await state(p),s)
  }],
  ['two tabs compete confirming unknown dose, one immutable winner',async(p,q)=>{
    await seed(p);const request=await input(p,'a',null)
    await call(p,'save',request)
    const results=await Promise.all([call(p,'confirm',request,12000),call(q,'confirm',request,15000)])
    assert.equal(results.filter(r=>r.status==='committed').length,1)
    assert.equal(results.find(r=>r.status==='conflict')?.reason,'confirmed-dose-immutable')
    const winner=results[0].status==='committed'?12000:15000
    const s=await state(p);assert.equal(ledger(s).remainingMg,100000-winner)
    assert.equal(s.cups[0].doseMg,winner);assert.deepEqual(kinds(s),['saved-cup','correct-cup'])
  }],
  ['confirm after physical reconcile is history only',async(p,q)=>{
    await seed(p);const request=await input(p,'a',null)
    await call(p,'save',request)
    const measured=await call(q,'reconcile','a',80000)
    assert.equal(measured.status,'committed');assert.equal(measured.remainingMg,80000)
    const first=await call(p,'confirm',request,12000)
    assert.equal(first.status,'committed');assert.equal(first.remainingMg,80000);assert.equal(first.deducted,false)
    const s=await state(q),inv=await call(q,'inventory','a')
    assert.equal(ledger(s).remainingMg,80000);assert.deepEqual(kinds(s),['saved-cup','reconcile','correct-cup'])
    assert.equal(inv.knownCupConsumptionMg,12000);assert.equal(inv.unknownCupCount,0)
    assert.equal((await call(q,'confirm',request,12000)).deducted,false)
    assert.deepEqual(await state(p),s)
  }],
  ['deleted unknown cup cannot be confirmed after measurement',async(p,q)=>{
    await seed(p);const request=await input(p,'a',null)
    await call(p,'save',request);await call(q,'reconcile','a',85000)
    await call(q,'markDeleted',request)
    const before=await state(p),refused=await call(p,'confirm',request,12000)
    assert.equal(refused.status,'conflict');assert.equal(refused.reason,'cup-deleted')
    assert.deepEqual(await state(q),before)
    const recovered=await call(q,'recover',request)
    assert.equal(recovered.status,'pending');assert.equal(recovered.reason,'unknown-dose')
    const s=await state(p);assert.equal(ledger(s).remainingMg,85000);assert.deepEqual(kinds(s),['saved-cup','reconcile'])
    assert.equal(s.cups[0].doseMg,null)
  }],
  ['deleting already accounted known cup does not refund',async(p,q)=>{
    await seed(p);const request=await input(p)
    await call(p,'save',request);await call(q,'markDeleted',request)
    const before=await state(p)
    const recovered=await call(q,'recover',request)
    assert.equal(recovered.status,'committed');assert.equal(recovered.deducted,false)
    assert.deepEqual(await state(p),before);assertOne(before,request)
  }],
  ['confirm without saved cup or cancelled intent refuses',async(p,q)=>{
    await seed(p);const request=await input(p,'a',null)
    await call(p,'save',request,'after-ledger')
    const before=await state(q),missing=await call(q,'confirm',request,12000)
    assert.equal(missing.reason,'cup-missing');assert.deepEqual(await state(p),before)
    await call(q,'cancel',request)
    const cancelled=await state(p),refused=await call(p,'confirm',request,12000)
    assert.equal(refused.status,'cancelled');assert.deepEqual(await state(q),cancelled)
  }],
  ['no assigned bag records cup without deduction or automatic reassignment',async(p,q)=>{
    await seed(p);const request=await input(p)
    const saved=await call(p,'unassigned',request);assert.equal(saved.status,'saved-unassigned')
    const before=await state(q);assert.equal(before.cups.length,1);assert.equal(before.intents.length,0)
    assert.equal(ledger(before).remainingMg,100000);assert.deepEqual(kinds(before),[])
    assert.equal((await call(q,'unassigned',request)).status,'saved-unassigned');assert.deepEqual(await state(p),before)
    const assigned=await call(q,'save',request)
    assert.equal(assigned.status,'conflict');assert.equal(assigned.reason,'cup-payload-mismatch')
    const recovered=await call(p,'recover',request);assert.equal(recovered.status,'conflict')
    const after=await state(q);assert.equal(ledger(after).remainingMg,100000);assert.deepEqual(kinds(after),[])
    assert.deepEqual(after.cups,before.cups)
  }],
  ['referenced bag unavailable, later ledger must not infer old consumption',async(p,q)=>{
    const request=await input(p,'missing')
    const pending=await call(p,'save',request)
    assert.equal(pending.status,'pending');assert.equal(pending.reason,'history-unavailable')
    const before=await state(q);assert.equal(before.ledgers.length,0);assert.equal(before.cups.length,1)
    assert.equal(before.cups[0].confirmedReconcileCount,undefined)
    assert.equal(before.intents[0].reason,'history-unavailable')
    await seed(q,'missing')
    const recovered=await call(p,'recover',request)
    assert.equal(recovered.status,'conflict');assert.equal(recovered.reason,'reconcile-order-unknown')
    const after=await state(q);assert.equal(ledger(after,'missing').remainingMg,100000);assert.deepEqual(kinds(after,'missing'),[])
    assert.deepEqual(after.cups,before.cups);assert.equal(after.intents[0].status,'conflict')
  }],
  ['late intent for cup saved before physical measurement conflicts',async(p,q)=>{
    await seed(p);const request=await input(p)
    await call(p,'historicalWrite',request)
    assert.equal((await call(q,'reconcile','a',88000)).remainingMg,88000)
    await call(q,'historicalWrite',request) // retry must not refresh old witness
    const refused=await call(p,'save',request)
    assert.equal(refused.status,'conflict');assert.equal(refused.reason,'reconcile-order-unknown')
    const s=await state(q);assert.equal(ledger(s).remainingMg,88000);assert.deepEqual(kinds(s),['reconcile'])
    assert.equal(s.cups[0].confirmedReconcileCount,0)
  }],
  ['late cup after measured stock with older intent conflicts',async(p,q)=>{
    await seed(p);const request=await input(p)
    await call(p,'save',request,'after-ledger')
    await call(q,'reconcile','a',88000)
    const refused=await call(p,'save',request)
    assert.equal(refused.status,'conflict');assert.equal(refused.reason,'reconcile-order-unknown')
    const s=await state(q);assert.equal(ledger(s).remainingMg,88000);assert.deepEqual(kinds(s),['reconcile'])
  }],
  ['plan dose cannot be treated as confirmed and no localStorage access',async(p,q)=>{
    await seed(p)
    const request=await input(p,'a',null)
    const invalid={...request,doseMg:15000}
    const refused=await p.evaluate(async invalid=>{try{await pilot.save(invalid);return null}catch(e){return String(e)}},invalid)
    assert(refused?.includes('source'))
    const saved=await p.evaluate(async request=>{
      const keys=['getItem','setItem','removeItem','clear'],old=Object.fromEntries(keys.map(k=>[k,Storage.prototype[k]]))
      for(const k of keys)Storage.prototype[k]=()=>{throw new Error('unexpected localStorage access')}
      try{return await pilot.save({...request,doseG:15})}finally{Object.assign(Storage.prototype,old)}
    },request)
    assert.equal(saved.status,'pending');assert.equal(saved.reason,'unknown-dose')
    const s=await state(q);assert.equal(s.cups[0].doseMg,null);assert.equal(ledger(s).remainingMg,null)
  }],
)
const filter=process.env.BAG_PILOT_CASE,chosen=tests.filter(([name])=>!filter||name===filter)
if(!chosen.length)throw Error('Unknown BAG_PILOT_CASE')
const evidence=resolve(process.env.BAG_PILOT_QA_PATH??'bag-pilot-qa.json'),expected=chosen.length*engines.length
const results=[],engineVersions={}
await writeFile(evidence,JSON.stringify({expected,complete:false,success:false,results},null,2))
const server=spawn(process.execPath,['pilot-server.mjs'],{cwd:here,stdio:['ignore','pipe','inherit']})
try{
  await new Promise((ok,fail)=>{server.once('error',fail);server.once('exit',c=>fail(Error('server exited '+c)));server.stdout.once('data',ok)})
  for(const [name,type,opts] of engines){
    let browser
    try{
      browser=await type.launch({headless:true,...opts});engineVersions[name]=browser.version()
      for(const [test,fn] of chosen){
        let ctx
        try{
          ctx=await browser.newContext()
          const p=await ctx.newPage(),q=await ctx.newPage()
          for(const page of [p,q]){page.setDefaultTimeout(5000);await page.goto(origin);await page.waitForFunction(()=>window.pilot)}
          await fn(p,q)
          results.push({engine:name,case:test,pass:true});console.log(name,test,'PASS')
        }catch(e){results.push({engine:name,case:test,pass:false,error:String(e)});console.error(name,test,'FAIL',String(e))}
        finally{await ctx?.close()}
      }
    }catch(e){console.error(name,'ENGINE FAILED',String(e))}
    finally{await browser?.close()}
  }
}finally{
  server.kill()
  const passed=results.filter(r=>r.pass).length,complete=results.length===expected
  const report={expected,executed:results.length,passed,failed:results.length-passed,complete,success:complete&&passed===expected,engineVersions,results}
  await writeFile(evidence+'.tmp',JSON.stringify(report,null,2));await rename(evidence+'.tmp',evidence)
  console.log(JSON.stringify({expected,executed:report.executed,passed,failed:report.failed,complete,success:report.success,engineVersions}))
  if(!report.success)process.exitCode=1
}
