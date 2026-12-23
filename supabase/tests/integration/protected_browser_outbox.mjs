// I2 (#188): actual Chromium + IndexedDB + disposable local PostgREST.
// No production URL, real account, Auth integration, or app runtime.
import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { chromium } from '@playwright/test'

const api=process.env.POSTGREST_URL
const secret=process.env.PGRST_JWT_SECRET
const container=process.env.DB_CONTAINER
assert.equal(api,'http://127.0.0.1:3000')
assert.ok(container?.startsWith('brewmate-sync-cas-db-'))
assert.ok(secret?.startsWith('ci-only-'))
const code='QA-C2C2-A'
const alice='11111111-1111-4111-8111-111111111111'
const bob='22222222-2222-4222-8222-222222222222'
const scope={subject:alice,code}
const foreign={subject:bob,code}
const encode=x=>Buffer.from(JSON.stringify(x)).toString('base64url')
function token(sub){
  const body=encode({alg:'HS256',typ:'JWT'})+'.'+encode({role:'authenticated',sub,exp:Math.floor(Date.now()/1000)+3600})
  return body+'.'+createHmac('sha256',secret).update(body).digest('base64url')
}
const a=token(alice),b=token(bob)
const sql=query=>execFileSync('docker',['exec','-i',container,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','postgres','-d','brewmate'],{input:query,encoding:'utf8'}).trim()
const rows=()=>JSON.parse(sql("SELECT jsonb_agg(to_jsonb(d) ORDER BY code) FROM public.protected_dataset d;"))
const read=()=>rows().find(r=>r.code===code)
const unrelated=()=>rows().filter(r=>r.code!==code)
const receipts=()=>JSON.parse(sql("SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY code,operation_id),'[]'::jsonb) FROM protected_contract_test.operation_receipts r;"))
const modules=new Set(['/protected-stage-idb.mjs','/protected-stage-idb-outbox.mjs'])
const server=createServer(async(req,res)=>{
  try{
    if(req.url==='/'){
      res.writeHead(200,{'content-type':'text/html; charset=utf-8'})
      res.end('<!doctype html><meta charset="utf-8"><title>I2 disposable outbox</title>')
    }else if(modules.has(req.url)){
      const body=await readFile(new URL('../../../experiments/adr-t0-t1-prototype'+req.url,import.meta.url))
      res.writeHead(200,{'content-type':'text/javascript; charset=utf-8'})
      res.end(body)
    }else{res.writeHead(404);res.end()}
  }catch{res.writeHead(500);res.end()}
})
await new Promise((resolve,reject)=>{
  server.once('error',reject);server.listen(0,'127.0.0.1',resolve)
})

let browser
try{
  browser=await chromium.launch()
  const context=await browser.newContext()
  const page=await context.newPage()
  const origin='http://127.0.0.1:'+server.address().port
  await page.goto(origin)
  const writeUrl=api+'/rpc/protected_write_receipt_probe'
  let observedRequests=[]
  // Observe only synthetic write requests, not authorization headers.
  context.on('request',req=>{
    if(req.url()===writeUrl&&req.method()==='POST')observedRequests.push(req.postData())
  })
  const rpc=(name,auth,body)=>page.evaluate(async({api,name,auth,body})=>{
    const response=await fetch(api+'/rpc/'+name,{method:'POST',
      headers:{Authorization:'Bearer '+auth,'Content-Type':'application/json'},
      body:JSON.stringify(body),signal:AbortSignal.timeout(15000)})
    if(!response.ok)throw new Error('test HTTP '+response.status)
    return response.json()
  },{api,name,auth,body})
  const refresh=async()=>{
    const s=await rpc('protected_read_probe',a,{p_code:code,p_contract_version:1})
    assert.equal(s.status,'ok')
    return s
  }
  const request=(s,id,label)=>({p_code:code,p_contract_version:1,
    p_expected_generation:s.generation,p_expected_updated_at:s.updated_at,
    p_operation_id:id,p_data:{...s.data,beans:[...s.data.beans,{id:'i2-'+label,updatedAt:1000,label}]}})
  const run=(dbName,action,options={})=>page.evaluate(async({dbName,action,scope,raw,auth,api,abortAck})=>{
    const {STAGE_STORE}=await import('/protected-stage-idb.mjs')
    const {OUTBOX_SLOT,prepareProtectedOperation,readProtectedOperation,resumeProtectedOperation}=await import('/protected-stage-idb-outbox.mjs')
    const db=await new Promise((resolve,reject)=>{
      const req=indexedDB.open(dbName,1)
      req.onupgradeneeded=()=>req.result.createObjectStore(STAGE_STORE)
      req.onsuccess=()=>resolve(req.result)
      req.onerror=()=>reject(new Error('I2 test DB open failed'))
    })
    let abortReached=false
    const put=IDBObjectStore.prototype.put
    if(abortAck)IDBObjectStore.prototype.put=function(...args){
      const req=put.apply(this,args)
      if(args[1]===OUTBOX_SLOT){abortReached=true;this.transaction.abort()}
      return req
    }
    try{
      if(action==='prepare')return await prepareProtectedOperation(db,scope,raw)
      if(action==='read')return await readProtectedOperation(db,scope)
      if(action==='resume'){
        let sends=0
        const result=await resumeProtectedOperation(db,scope,async stored=>{
          sends++
          const response=await fetch(api+'/rpc/protected_write_receipt_probe',{
            method:'POST',headers:{Authorization:'Bearer '+auth,'Content-Type':'application/json'},
            body:stored,signal:AbortSignal.timeout(15000)})
          if(!response.ok)throw new Error('I2 test HTTP '+response.status)
          return response.json()
        })
        return {...result,sends,abortReached}
      }
      throw new Error('unknown action')
    }finally{IDBObjectStore.prototype.put=put;db.close()}
  },{dbName,action,scope,api,...options})

  const beforeOther=unrelated()
  const firstDb='brewmate-i2-'+randomUUID()
  const start=await refresh()
  const first=request(start,randomUUID(),'first')
  const raw=' '+JSON.stringify(first)+' '
  const count=receipts().length
  assert.deepEqual(await run(firstDb,'prepare',{raw}),{status:'prepared'})
  // No transport before durable intent exists; block a different scope locally.
  const beforeWrong=observedRequests.length
  assert.deepEqual(await run(firstDb,'resume',{scope:foreign,auth:b}),
    {status:'scope_mismatch',sends:0,abortReached:false})
  assert.equal(observedRequests.length,beforeWrong)
  // Even a misbound token cannot authorize a different server owner.
  assert.deepEqual(await run(firstDb,'resume',{auth:b}),{status:'unconfirmed',sends:1,abortReached:false})
  assert.equal(read().generation,start.generation)
  assert.equal(receipts().length,count)
  assert.deepEqual(await run(firstDb,'read'),{status:'pending',raw})
  console.log('PASS I2 scope mismatch prevents send; foreign signed token denied by real server')

  // Execute the actual upstream request, then deliberately drop its response
  // to the browser. The browser sees a failed fetch, not the receipt body.
  let dropped=0,upstreamReceipt
  await context.route(writeUrl,async route=>{
    if(route.request().method()!=='POST'){await route.continue();return}
    const response=await route.fetch({timeout:15000})
    upstreamReceipt=await response.json()
    dropped++
    await route.abort('failed')
  })
  try{
    assert.deepEqual(await run(firstDb,'resume',{auth:a}),{status:'unconfirmed',sends:1,abortReached:false})
  }finally{await context.unroute(writeUrl)}
  assert.equal(dropped,1)
  assert.equal(upstreamReceipt.status,'committed')
  const committed=read()
  assert.equal(committed.generation,start.generation+1)
  assert.deepEqual(committed.data,first.p_data)
  assert.equal(receipts().length,count+1)
  assert.equal(observedRequests.at(-1),raw)
  assert.deepEqual(await run(firstDb,'read'),{status:'pending',raw})
  await page.reload()
  assert.deepEqual(await run(firstDb,'read'),{status:'pending',raw})
  console.log('PASS I2 real upstream commit, dropped browser response, pending exact intent after reload')

  // Advance the server through another actual HTTP write, without applying
  // anything to the historical pending operation.
  const fresh=await refresh()
  const later=request(fresh,randomUUID(),'later')
  const newer=await rpc('protected_write_receipt_probe',a,later)
  assert.equal(newer.status,'committed')
  const latest=read()
  assert.equal(latest.generation,committed.generation+1)
  assert.equal(receipts().length,count+2)
  assert.deepEqual(await run(firstDb,'resume',{auth:a}),{status:'committed',sends:1,abortReached:false})
  assert.equal(observedRequests.at(-1),raw,'retry must send original exact bytes')
  assert.deepEqual(await run(firstDb,'read'),{status:'committed',raw,receipt:upstreamReceipt})
  assert.deepEqual(read(),latest)
  assert.equal(receipts().length,count+2)
  assert.equal((await refresh()).generation,latest.generation)
  await page.reload()
  const noSend=observedRequests.length
  assert.deepEqual(await run(firstDb,'resume',{auth:a}),{status:'committed',sends:0,abortReached:false})
  assert.equal(observedRequests.length,noSend)
  console.log('PASS I2 exact retry returns historical receipt after newer write; no overwrite or repeat send')

  // Distinct experimental slot for a distinct intent; not automatic rotation.
  const secondDb='brewmate-i2-'+randomUUID()
  const secondStart=await refresh()
  const second=request(secondStart,randomUUID(),'ack-abort')
  const rawSecond=JSON.stringify(second)
  assert.deepEqual(await run(secondDb,'prepare',{raw:rawSecond}),{status:'prepared'})
  assert.deepEqual(await run(secondDb,'resume',{auth:a,abortAck:true}),{status:'aborted',sends:1,abortReached:true})
  const secondCommitted=read()
  assert.equal(secondCommitted.generation,latest.generation+1)
  assert.deepEqual(secondCommitted.data,second.p_data)
  assert.equal(receipts().length,count+3)
  await page.reload()
  assert.deepEqual(await run(secondDb,'read'),{status:'pending',raw:rawSecond})
  assert.deepEqual(await run(secondDb,'resume',{auth:a}),{status:'committed',sends:1,abortReached:false})
  assert.equal(observedRequests.at(-1),rawSecond)
  assert.deepEqual(read(),secondCommitted)
  assert.equal(receipts().length,count+3)
  const done=await run(secondDb,'read')
  assert.equal(done.status,'committed')
  assert.equal(done.receipt.committed_generation,secondCommitted.generation)
  assert.equal(done.receipt.committed_updated_at,secondCommitted.updated_at)
  assert.deepEqual(unrelated(),beforeOther)
  console.log('PASS I2 real server commit survives local acknowledgement abort; reload and exact retry')
  console.log('PASS: I2 Chromium '+browser.version()+' / real PostgREST / IndexedDB, 4 groups, unrelated rows unchanged')
}finally{
  if(browser)await browser.close()
  await new Promise(resolve=>server.close(resolve))
}
