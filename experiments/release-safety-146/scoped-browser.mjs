// #146 end-to-end single-intent browser prototype. Runs only with the
// disposable harness and existing scoped SQL definitions. No real Auth.
import assert from 'node:assert/strict'
const A='BM-Q146-PROT-TEST'
const B='BM-Q146-OTHR-TEST'
const writes=d=>d.traffic.filter(x=>x.method==='POST'&&x.path==='/rpc/protected_write_receipt_probe')
const ordinary=d=>d.traffic.filter(x=>x.path.startsWith('/sync'))
const success=/Готово: данные синхронизированы/
async function outbox(page,key='experimental-protected-outbox-v1'){
  return page.evaluate(key=>new Promise((resolve,reject)=>{
    const req=indexedDB.open('brewmate-qa146-protected-v1',1)
    req.onupgradeneeded=()=>{req.transaction.abort();reject(Error('missing outbox'))}
    req.onerror=()=>reject(Error('outbox read failed'))
    req.onsuccess=()=>{
      const db=req.result
      const tx=db.transaction('protected-stage','readonly')
      const get=tx.objectStore('protected-stage').get(key)
      let value
      get.onsuccess=()=>{value=get.result===undefined?null:JSON.parse(get.result)}
      tx.oncomplete=()=>{db.close();resolve(value)}
      tx.onabort=()=>{db.close();reject(Error('outbox read aborted'))}
    }
  }),key)
}
export async function runScopedBrowser(h){
  const {sql,snapshot,legacyRow,protectedRow,device,switchBuild,networkProof,sync,stored,modules,until,logsKey,recordsKey,deletedKey,cup,SUBJECT,ORIGIN}=h
  let old,b,current
  const click=async(d,expected)=>{
    await d.page.goto(ORIGIN+'/#/settings')
    assert.deepEqual(await modules(d.page),d.modules)
    await d.page.getByRole('button',{name:/Синхронизировать/}).click()
    await d.page.getByText(expected).waitFor()
    if(expected!==success)assert.equal(await d.page.getByText(success).count(),0)
  }
  try{
    await switchBuild('v1')
    old=await device(A);b=await device(B)
    await sync(old);await sync(b)
    const seeded=snapshot()
    assert.equal(legacyRow(seeded,A).data.logs[0].id,cup.id)
    assert.equal(legacyRow(seeded,A).data.deleted['qa-146-retired-control'],4)
    assert.equal(legacyRow(seeded,A).data.extractionRecords?.length??0,0,'protected-only measurement must not be published to writable legacy')
    assert.ok(legacyRow(seeded,B))
    await old.page.goto(ORIGIN+'/#/journal/'+cup.id)
    await networkProof(old.page,true)
    await old.context.setOffline(true);await networkProof(old.page,false)
    await old.page.getByRole('button',{name:'Удалить запись'}).click()
    await until('old offline deletion',async()=>JSON.stringify(await stored(old.page,logsKey))==='[]')
    const offlineDeleted=await stored(old.page,deletedKey)
    assert.ok(offlineDeleted[cup.id]>cup.updatedAt)
    assert.deepEqual(snapshot(),seeded)
    sql("SELECT protected_contract_test.qa146_activate('"+A+"',(SELECT updated_at FROM public.sync WHERE id='"+A+"'),'"+SUBJECT+"');")
    const activated=snapshot()
    assert.equal(legacyRow(activated,A).qa146_retired,true)
    assert.equal(protectedRow(activated,A).generation,1)
    assert.deepEqual(protectedRow(activated,A).data,legacyRow(seeded,A).data)
    assert.deepEqual(legacyRow(activated,B),legacyRow(seeded,B))
    await switchBuild('v2');current=await device(A,true)
    assert.notDeepEqual(old.modules,current.modules)
    const panel=current.page.getByRole('region',{name:'Экстракция'})
    await panel.getByLabel('TDS 1, %',{exact:true}).fill('1,38')
    await panel.getByRole('button',{name:'Сохранить измерение',exact:true}).click()
    await panel.getByText('Измерение сохранено на устройстве.',{exact:true}).waitFor()
    const observed=await stored(current.page,recordsKey)
    assert.equal(observed.length,1)
    assert.deepEqual(observed[0].cupAnchor,{createdAt:cup.createdAt,startedAt:cup.startedAt})
    current.loss.dropNext=true
    await click(current,/Защищённая синхронизация не подтверждена/)
    assert.equal(current.loss.dropped,1)
    assert.equal(writes(current).length,1)
    const first=writes(current)[0]
    assert.equal(first.status,200);assert.equal(first.reply.status,'committed')
    assert.equal(ordinary(current).length,0,'no legacy request from protected build')
    const pending=await outbox(current.page)
    assert.equal(pending.raw,first.raw);assert.equal(pending.receipt,null)
    assert.deepEqual(pending.scope,{subject:SUBJECT,code:A})
    const committed=snapshot()
    assert.equal(protectedRow(committed,A).generation,2)
    assert.deepEqual(protectedRow(committed,A).data,first.body.p_data)
    assert.deepEqual(protectedRow(committed,A).data.extractionRecords,observed)
    assert.equal(protectedRow(committed,A).data.logs[0].id,cup.id)
    assert.deepEqual(committed.legacy,activated.legacy)
    assert.equal(committed.receipts.length,activated.receipts.length+1)
    assert.equal(committed.receipts.find(x=>x.operation_id===first.body.p_operation_id).code,A)
    assert.deepEqual(committed.protected.filter(x=>x.code!==A),activated.protected.filter(x=>x.code!==A))
    console.log('PASS scoped browser: real Settings click committed protected measurement; response dropped; exact pending outbox, no legacy traffic')
    await old.context.setOffline(false);await networkProof(old.page,true)
    await click(old,/Это устройство использует устаревшую версию BrewMate/)
    const rejected=old.traffic.filter(x=>x.method==='PATCH').at(-1)
    assert.equal(rejected.code,'P0001')
    assert.deepEqual(snapshot(),committed)
    assert.deepEqual(await stored(old.page,logsKey),[])
    assert.deepEqual(await stored(old.page,deletedKey),offlineDeleted)
    console.log('PASS old A reconnect rejected by scoped fence; old local deletion and all server data retained')
    await b.page.goto(ORIGIN+'/#/journal/'+cup.id)
    await b.page.getByRole('button',{name:'Удалить запись'}).click()
    await until('B local deletion',async()=>JSON.stringify(await stored(b.page,logsKey))==='[]')
    await sync(b)
    const afterB=snapshot()
    assert.deepEqual(legacyRow(afterB,B).data.logs,[])
    assert.notEqual(legacyRow(afterB,B).updated_at,legacyRow(committed,B).updated_at)
    assert.deepEqual(afterB.legacy.filter(x=>x.id!==B),committed.legacy.filter(x=>x.id!==B))
    assert.deepEqual(afterB.protected,committed.protected)
    assert.deepEqual(afterB.receipts,committed.receipts)
    console.log('PASS unrelated old B can still sync a genuine UI deletion')
    await current.page.reload()
    assert.deepEqual(await outbox(current.page),pending)
    assert.deepEqual(await stored(current.page,recordsKey),observed)
    // Inject a local apply failure after the historical receipt is recovered.
    // The actual app must not mark the slot applied or create another write.
    const firstArchive='qa146-applied:'+first.body.p_operation_id
    await current.page.evaluate(logsKey=>{
      const set=Storage.prototype.setItem
      Storage.prototype.setItem=function(k,v){
        if(k===logsKey)throw new DOMException('QA146 local apply failure','QuotaExceededError')
        return set.call(this,k,v)
      }
    },logsKey)
    // Stay in this exact document: navigating could remove the injected fault.
    await current.page.getByRole('button',{name:/Синхронизировать/}).click()
    await current.page.getByText(/Серверная синхронизация завершена, но локально не сохранены/).waitFor()
    assert.equal(await current.page.getByText(success).count(),0)
    assert.equal(writes(current).length,2)
    assert.deepEqual(await outbox(current.page),{...pending,receipt:first.reply})
    assert.equal(await outbox(current.page,firstArchive),null)
    assert.deepEqual(snapshot(),afterB)
    await current.page.reload()
    await click(current,success)
    assert.equal(writes(current).length,2)
    assert.equal(writes(current)[1].raw,first.raw)
    assert.deepEqual(writes(current)[1].reply,first.reply)
    assert.deepEqual(snapshot(),afterB,'historical receipt retry must not commit again')
    assert.equal(ordinary(current).length,0)
    assert.deepEqual(await outbox(current.page),{...pending,receipt:first.reply})
    assert.deepEqual(await outbox(current.page,firstArchive),{...pending,receipt:first.reply})
    assert.deepEqual(await stored(current.page,recordsKey),observed)
    assert.equal((await stored(current.page,logsKey))[0].id,cup.id)
    assert.equal((await stored(current.page,deletedKey))['qa-146-retired-control'],4)
    console.log('PASS reload and explicit retry through actual Settings: same bytes/receipt, one committed generation, one receipt, successful local apply')
    console.log(JSON.stringify({oldModules:old.modules,currentModules:current.modules,generation:protectedRow(afterB,A).generation,receiptsAdded:1,operationId:first.body.p_operation_id,legacyBWritable:true}))
    await click(current,success)
    assert.equal(writes(current).length,2,'no new operation on an unchanged snapshot')
    assert.deepEqual(snapshot(),afterB)
    console.log('PASS failed local apply retained exact committed slot, no archive; successful recovery marked applied, unchanged repeat sent nothing')
    // A new measurement after confirmed local apply is a distinct user intent,
    // never a replay or replacement of the first committed operation.
    await current.page.goto(ORIGIN+'/#/journal/'+cup.id)
    const secondPanel=current.page.getByRole('region',{name:'Экстракция'})
    await secondPanel.getByLabel('TDS 1, %',{exact:true}).fill('1,42')
    await secondPanel.getByRole('button',{name:'Сохранить измерение',exact:true}).click()
    await secondPanel.getByText('Измерение сохранено на устройстве.',{exact:true}).waitFor()
    const secondLocal=await stored(current.page,recordsKey)
    assert.equal(secondLocal.length,2)
    assert.deepEqual(secondLocal.find(x=>x.id===observed[0].id),observed[0])
    const secondRecord=secondLocal.find(x=>x.id!==observed[0].id)
    assert.ok(secondRecord)
    assert.deepEqual(secondRecord.cupAnchor,observed[0].cupAnchor)
    await current.page.goto(ORIGIN+'/#/settings')
    assert.deepEqual(await modules(current.page),current.modules)
    await current.page.getByRole('button',{name:/Синхронизировать/}).click()
    const outcome=current.page.getByText(/Готово: данные синхронизированы|Защищённая синхронизация остановлена|Защищённая синхронизация не подтверждена/)
    await outcome.waitFor()
    const resultText=await outcome.innerText()
    const afterSecond=snapshot()
    console.log(JSON.stringify({phase:'second explicit sync',resultText,writes:writes(current).length,generation:protectedRow(afterSecond,A).generation,receipts:afterSecond.receipts.length,localRecords:(await stored(current.page,recordsKey)).length}))
    assert.match(resultText,success,'a distinct subsequent user intent must be committed')
    assert.equal(writes(current).length,3)
    const second=writes(current)[2]
    assert.equal(second.reply.status,'committed')
    assert.notEqual(second.body.p_operation_id,first.body.p_operation_id)
    assert.equal(second.body.p_expected_generation,2)
    assert.equal(second.body.p_expected_updated_at,first.reply.committed_updated_at)
    assert.equal(protectedRow(afterSecond,A).generation,3)
    assert.deepEqual(protectedRow(afterSecond,A).data,second.body.p_data)
    const remoteRecords=protectedRow(afterSecond,A).data.extractionRecords
    assert.equal(remoteRecords.length,2)
    for(const record of secondLocal)assert.deepEqual(remoteRecords.find(x=>x.id===record.id),record)
    assert.equal(afterSecond.receipts.length,afterB.receipts.length+1)
    assert.deepEqual(afterSecond.receipts.filter(x=>x.operation_id!==second.body.p_operation_id),afterB.receipts)
    assert.deepEqual(afterSecond.legacy,afterB.legacy)
    assert.deepEqual(afterSecond.protected.filter(x=>x.code!==A),afterB.protected.filter(x=>x.code!==A))
    assert.equal(ordinary(current).length,0)
    await current.page.reload()
    assert.deepEqual(await stored(current.page,recordsKey),secondLocal)
    assert.deepEqual(await outbox(current.page,firstArchive),{...pending,receipt:first.reply})
    const secondArchived={version:1,scope:{subject:SUBJECT,code:A},raw:second.raw,receipt:second.reply}
    assert.deepEqual(await outbox(current.page),secondArchived)
    assert.deepEqual(await outbox(current.page,'qa146-applied:'+second.body.p_operation_id),secondArchived)
    console.log('PASS subsequent explicit intent: new operation ID, exactly one new receipt, both measurements retained')
    console.log('PASS scoped A/B browser transport prototype; NOT production Auth, local activation, raw-v2 or release acceptance')
  }finally{await current?.context.close();await b?.context.close();await old?.context.close()}
}
