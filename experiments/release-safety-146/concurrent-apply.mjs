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
export async function runConcurrentApply(h,kind='measurement'){
  assert.ok(['measurement','deletion'].includes(kind))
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
    if(kind==='deletion'){
      // A genuine user-confirmed deletion, not a direct storage edit.
      // Keep the first committed server observation and exact receipt as
      // controls; the legacy/current fixture has no retirement-ledger writer.
      await sibling.getByRole('button',{name:'Удалить запись',exact:true}).click()
      await sibling.waitForURL(/#\/journal$/)
      await h.until('confirmed current deletion',async()=>JSON.stringify(await stored(sibling,logsKey))==='[]')
      const deleted=await stored(sibling,deletedKey)
      assert.ok(deleted[cup.id]>cup.updatedAt)
      assert.equal(deleted['qa-146-retired-control'],marker['qa-146-retired-control'])
      assert.deepEqual(await stored(sibling,recordsKey),[])
      assert.deepEqual(await stored(current.page,logsKey),[])
      assert.deepEqual(snapshot(),committed)
      assert.equal(await current.page.evaluate(()=>document.documentElement.dataset.qa146ApplyWaiting),'yes')
      await current.page.evaluate(()=>document.dispatchEvent(new Event('qa146-resume-apply')))
      const result=current.page.getByText(outcome).first()
      await result.waitFor()
      const message=await result.innerText()
      const after=await stored(current.page,recordsKey)
      const archived=await outbox(current.page,archive)
      console.log(JSON.stringify({phase:'concurrent measured-cup deletion',resultText:message,localLogs:(await stored(current.page,logsKey)).length,localExtraction:after,markerRetained:(await stored(current.page,deletedKey))[cup.id]===deleted[cup.id],archivePresent:archived!==null,writes:writes(current).length,generation:protectedRow(snapshot(),A).generation}))
      assert.deepEqual(await stored(current.page,logsKey),[],'delayed response must not resurrect deleted cup')
      assert.deepEqual(await stored(current.page,deletedKey),deleted,'confirmed marker must not be erased or weakened')
      assert.deepEqual(after,[],'no live orphan observation after intentional local deletion')
      assert.doesNotMatch(message,success)
      assert.deepEqual(snapshot(),committed)
      assert.deepEqual(await outbox(current.page,slot),receipt)
      assert.equal(writes(current).length,1)
      assert.equal(ordinary(current).length,0)
      await current.page.reload()
      assert.deepEqual(await stored(current.page,logsKey),[])
      assert.deepEqual(await stored(current.page,deletedKey),deleted)
      assert.deepEqual(await stored(current.page,recordsKey),[])
      assert.deepEqual(snapshot(),committed)
      console.log('PASS delayed local apply cannot resurrect explicitly deleted measured cup or weaken marker; old receipt/server copy intact')
      // This is a characterization of the existing protected transport,
      // not approval of a new retirement implementation. It cannot rotate
      // without a first local-apply witness; otherwise its next operation
      // must be refused unless it supplies the existing ledger contract.
      assert.deepEqual(archived,receipt,'first local apply must retain the exact historical receipt')
      await current.page.getByRole('button',{name:/Синхронизировать/}).click()
      const secondResult=current.page.getByText(outcome).first()
      await secondResult.waitFor()
      const secondText=await secondResult.innerText()
      const next=writes(current)[1]
      console.log(JSON.stringify({phase:'explicit measured-cup deletion attempt',resultText:secondText,writes:writes(current).length,serverStatus:next?.reply?.status,hasRetirementLedger:!!next?.body?.p_data?.retiredExtractionIds,generation:protectedRow(snapshot(),A).generation}))
      assert.equal(writes(current).length,2)
      assert.notEqual(next.body.p_operation_id,first.body.p_operation_id)
      assert.equal(next.body.p_expected_generation,2)
      assert.deepEqual(next.body.p_data.logs,[])
      assert.equal(next.body.p_data.deleted[cup.id],deleted[cup.id])
      assert.deepEqual(next.body.p_data.extractionRecords,[])
      assert.equal(next.reply.status,'missing_observation_retirement','known C2 retirement contract must refuse deletion without observation witness ledger')
      assert.doesNotMatch(secondText,success)
      assert.deepEqual(snapshot(),committed)
      assert.deepEqual(await outbox(current.page,archive),receipt)
      const pending={version:1,scope:{subject:SUBJECT,code:A},raw:next.raw,receipt:null}
      assert.deepEqual(await outbox(current.page,slot),pending)
      assert.equal(await outbox(current.page,'qa146-applied:'+next.body.p_operation_id),null)
      const staged=await stored(current.page,recordsKey)
      assert.equal(staged.version,1)
      assert.deepEqual(staged.records,[])
      assert.deepEqual(staged.staged,[{record:firstLocal[0],anchor:firstLocal[0].cupAnchor}])
      await current.page.reload()
      assert.deepEqual(await stored(current.page,logsKey),[])
      assert.deepEqual(await stored(current.page,deletedKey),deleted)
      assert.deepEqual(await stored(current.page,recordsKey),staged)
      assert.deepEqual(await outbox(current.page,slot),pending)
      assert.deepEqual(snapshot(),committed)
      assert.equal(ordinary(current).length,0)
      console.log('PASS existing server refusal retains original remote cup/observation, exact pending deletion and staged local recovery; retirement writer still absent')
      console.log('PASS measured-cup deletion characterization only; NOT successful retirement, positive activation or release acceptance')
      return
    }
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
    assert.deepEqual(await outbox(current.page,archive),receipt,'archive attests first operation only, not the concurrent record')
    console.log('PASS concurrent apply reports remaining local changes; first exact receipt retained')
    // After reopen, the user explicitly sends the still-local measurement.
    // No implicit repeat or new write is permitted before this click.
    assert.equal(writes(current).length,1)
    await current.page.getByRole('button',{name:/Синхронизировать/}).click()
    await current.page.getByText(success).waitFor()
    const reconciled=snapshot()
    assert.equal(writes(current).length,2)
    const second=writes(current)[1]
    assert.equal(second.reply.status,'committed')
    assert.notEqual(second.body.p_operation_id,first.body.p_operation_id)
    assert.equal(second.body.p_expected_generation,2)
    assert.equal(second.reply.committed_generation,3)
    assert.equal(protectedRow(reconciled,A).generation,3)
    const remote=protectedRow(reconciled,A).data.extractionRecords
    assert.equal(remote.length,2)
    for(const record of concurrent)assert.deepEqual(remote.find(x=>x.id===record.id),record)
    assert.deepEqual(protectedRow(reconciled,A).data.deleted,marker)
    assert.deepEqual(reconciled.legacy,committed.legacy)
    assert.deepEqual(reconciled.protected.filter(x=>x.code!==A),committed.protected.filter(x=>x.code!==A))
    assert.equal(reconciled.receipts.length,committed.receipts.length+1)
    assert.deepEqual(reconciled.receipts.filter(x=>x.operation_id!==second.body.p_operation_id),committed.receipts)
    assert.deepEqual(await outbox(current.page,archive),receipt)
    const secondReceipt={version:1,scope:{subject:SUBJECT,code:A},raw:second.raw,receipt:second.reply}
    assert.deepEqual(await outbox(current.page,slot),secondReceipt)
    assert.deepEqual(await outbox(current.page,'qa146-applied:'+second.body.p_operation_id),secondReceipt)
    await current.page.reload()
    const finalLocal=await stored(current.page,recordsKey)
    assert.equal(finalLocal.length,2)
    for(const record of concurrent)assert.deepEqual(finalLocal.find(x=>x.id===record.id),record)
    await current.page.getByRole('button',{name:/Синхронизировать/}).click()
    await current.page.getByText(success).waitFor()
    assert.equal(writes(current).length,2)
    assert.equal(ordinary(current).length,0)
    assert.deepEqual(snapshot(),reconciled)
    console.log('PASS explicit subsequent sync commits concurrent record exactly once; both receipts and observations retained, unchanged repeat sends nothing')
    console.log('PASS focused concurrent-current observation apply only; NOT general concurrency or release acceptance')
  }finally{await sibling?.close();await current?.context.close();await old?.context.close()}
}
