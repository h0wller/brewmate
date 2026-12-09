// Focused actual-app interleaving: the second current tab writes after
// remote commit/transport verification but before the first local apply.
// Only the scheduling seam is artificial; UI, storage and RPC are real.
import assert from 'node:assert/strict'
const A='BM-Q146-PROT-TEST'
const writes=d=>d.traffic.filter(x=>x.method==='POST'&&x.path==='/rpc/protected_write_receipt_probe')
const ordinary=d=>d.traffic.filter(x=>x.path.startsWith('/sync'))
const success=/Готово: данные синхронизированы/
const outcome=/Готово: данные синхронизированы|Серверная синхронизация завершена|Сервер подтвердил предыдущую операцию|Защищённая синхронизация/
async function save(page,value){
  const panel=page.getByRole('region',{name:'Экстракция'})
  await panel.getByLabel('TDS 1, %',{exact:true}).fill(value)
  await panel.getByRole('button',{name:'Сохранить измерение',exact:true}).click()
  await panel.getByText('Измерение сохранено на устройстве.',{exact:true}).waitFor()
}
async function outbox(page,key){
  return page.evaluate(key=>new Promise((resolve,reject)=>{
    const req=indexedDB.open('brewmate-qa146-protected-v1',1)
    req.onupgradeneeded=()=>{req.transaction.abort();reject(Error('missing outbox'))}
    req.onerror=()=>reject(Error('outbox read failed'))
    req.onsuccess=()=>{
      const db=req.result,tx=db.transaction('protected-stage','readonly')
      const get=tx.objectStore('protected-stage').get(key)
      let value
      get.onsuccess=()=>{value=get.result===undefined?null:JSON.parse(get.result)}
      tx.oncomplete=()=>{db.close();resolve(value)}
      tx.onabort=()=>{db.close();reject(Error('outbox read aborted'))}
    }
  }),key)
}
export async function runConcurrentApply(h){
  const {sql,snapshot,legacyRow,protectedRow,device,switchBuild,sync,stored,modules,logsKey,recordsKey,deletedKey,cup,SUBJECT,ORIGIN}=h
  let old,current,sibling
  try{
    await switchBuild('v1')
    old=await device(A)
    await sync(old)
    const seeded=snapshot()
    assert.equal(legacyRow(seeded,A).data.logs[0].id,cup.id)
    sql("SELECT protected_contract_test.qa146_activate('"+A+"',(SELECT updated_at FROM public.sync WHERE id='"+A+"'),'"+SUBJECT+"');")
    const activated=snapshot()
    assert.equal(protectedRow(activated,A).generation,1)
    await switchBuild('v2')
    current=await device(A,true)
    assert.notDeepEqual(current.modules,old.modules)
    const marker=await stored(current.page,deletedKey)
    assert.equal(marker['qa-146-retired-control'],4)
    await save(current.page,'1,38')
    const firstLocal=await stored(current.page,recordsKey)
    assert.equal(firstLocal.length,1)
    await current.page.goto(ORIGIN+'/#/settings')
    await current.page.evaluate(()=>{document.documentElement.dataset.qa146PauseApply='yes'})
    await current.page.getByRole('button',{name:/Синхронизировать/}).click()
    await current.page.waitForFunction(()=>document.documentElement.dataset.qa146ApplyWaiting==='yes')
    const committed=snapshot()
    assert.equal(protectedRow(committed,A).generation,2)
    assert.equal(writes(current).length,1)
    const first=writes(current)[0]
    assert.equal(first.reply.status,'committed')
    assert.deepEqual(protectedRow(committed,A).data.extractionRecords,firstLocal)
    assert.equal(committed.receipts.length,activated.receipts.length+1)
    assert.deepEqual(committed.legacy,activated.legacy)
    const slot='experimental-protected-outbox-v1',archive='qa146-applied:'+first.body.p_operation_id
    const receipt={version:1,scope:{subject:SUBJECT,code:A},raw:first.raw,receipt:first.reply}
    assert.deepEqual(await outbox(current.page,slot),receipt)
    assert.equal(await outbox(current.page,archive),null)
    assert.equal(await current.page.getByText(success).count(),0)
    // Same BrowserContext, same origin and same actual current asset.
    sibling=await current.context.newPage()
    await sibling.goto(ORIGIN+'/#/journal/'+cup.id)
    await sibling.getByRole('heading',{name:cup.title}).waitFor()
    assert.deepEqual(await modules(sibling),current.modules)
    assert.deepEqual(await stored(sibling,recordsKey),firstLocal)
    await save(sibling,'1,42')
    const concurrent=await stored(sibling,recordsKey)
    assert.equal(concurrent.length,2)
    assert.deepEqual(concurrent.find(x=>x.id===firstLocal[0].id),firstLocal[0])
    const added=concurrent.find(x=>x.id!==firstLocal[0].id)
    assert.ok(added)
    assert.deepEqual(added.cupAnchor,firstLocal[0].cupAnchor)
    assert.deepEqual(await stored(current.page,recordsKey),concurrent)
    assert.deepEqual(snapshot(),committed)
    assert.equal(await current.page.evaluate(()=>document.documentElement.dataset.qa146ApplyWaiting),'yes')
    await current.page.evaluate(()=>document.dispatchEvent(new Event('qa146-resume-apply')))
    const result=current.page.getByText(outcome).first()
    await result.waitFor()
    const resultText=await result.innerText()
    const after=await stored(current.page,recordsKey)
    assert.equal(after.length,2)
    for(const record of concurrent)assert.deepEqual(after.find(x=>x.id===record.id),record)
    assert.deepEqual(await stored(current.page,deletedKey),marker)
    assert.equal((await stored(current.page,logsKey))[0].id,cup.id)
    assert.equal(writes(current).length,1)
    assert.equal(ordinary(current).length,0)
    assert.deepEqual(snapshot(),committed)
    assert.deepEqual(await outbox(current.page,slot),receipt)
    console.log(JSON.stringify({phase:'concurrent local apply',resultText,localRecords:after.length,remoteRecords:protectedRow(committed,A).data.extractionRecords.length,generation:2,writes:1,archivePresent:(await outbox(current.page,archive))!==null,oldModules:old.modules,currentModules:current.modules}))
    await current.page.reload()
    assert.deepEqual(await stored(current.page,recordsKey),after)
    assert.deepEqual(await stored(current.page,deletedKey),marker)
    assert.deepEqual(snapshot(),committed)
    console.log('PASS concurrent current measurement and confirmed marker survive actual apply and reload, no extra server write')
    // A server-confirmed first observation is not confirmation of the
    // concurrent second observation. Require honest UI status, not a
    // generic "all data synchronized" while one record remains local.
    assert.doesNotMatch(resultText,success,'must not report full synchronization with unsent concurrent measurement')
    assert.match(resultText,/новые локальные изменения|не отправлен|не синхронизирован|локальное применение остановлено/i)
    console.log('PASS concurrent apply reports remaining local changes; NOT general concurrency or release acceptance')
  }finally{await sibling?.close();await current?.context.close();await old?.context.close()}
}
