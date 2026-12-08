import { OUTBOX_SLOT, prepareProtectedOperation, readProtectedOperation, resumeProtectedOperation } from './protected-stage-idb-outbox.mjs'
import { stageEnvelope, STAGE_STORE, STAGE_SLOT, ACTIVE_COPY_SLOT, ACTIVATION_SLOT, ACTIVATION_MARKER, commitExperimentalMarker } from './protected-stage-idb.mjs'

function equal(actual, expected, label) {
  if (actual !== expected) throw new Error(`${label}: expected ${expected}, got ${actual}`)
}

function openDb(name) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STAGE_STORE)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(new Error('test database open failed'))
    request.onblocked = () => reject(new Error('test database open blocked'))
  })
}

function readSlot(db, key = STAGE_SLOT) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STAGE_STORE, 'readonly')
    const request = tx.objectStore(STAGE_STORE).get(key)
    tx.oncomplete = () => resolve(request.result)
    tx.onabort = () => reject(new Error('test read aborted'))
  })
}

function seed(db, value, key = STAGE_SLOT) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STAGE_STORE, 'readwrite')
    tx.objectStore(STAGE_STORE).add(value, key)
    tx.oncomplete = resolve
    tx.onabort = () => reject(new Error('test seed aborted'))
  })
}

export async function runChecks() {
  const results = []
  const databases = new Set()
  const prefix = `brewmate-b2a-test-${crypto.randomUUID()}`
  const open = async name => {
    const db = await openDb(`${prefix}-${name}`)
    databases.add(db)
    return db
  }
  const first = '{ "raw": [null, "null", "opaque ☕"] }'
  const second = '{"raw":["different"]}'
  const legacyKey = `${prefix}-legacy`
  localStorage.setItem(legacyKey, first)
  try {
    const a = await open('race')
    const b = await open('race')
    const outcomes = await Promise.all([stageEnvelope(a, first), stageEnvelope(b, second)])
    equal(outcomes.filter(r => r.status === 'staged').length, 1, 'one first writer')
    equal(outcomes.filter(r => r.status === 'divergent').length, 1, 'one divergent writer')
    const winner = outcomes[0].status === 'staged' ? first : second
    equal(await readSlot(a), winner, 'winning bytes unchanged')
    results.push('one winner across two real IndexedDB connections')

    const loser = winner === first ? second : first
    equal((await stageEnvelope(b, loser)).status, 'divergent', 'retry divergent')
    equal(await readSlot(b), winner, 'divergent retry preserves stage')
    a.close()
    b.close()
    const reopened = await open('race')
    equal((await stageEnvelope(reopened, winner)).status, 'verified_repeat', 'exact retry after reopen')
    equal(await readSlot(reopened), winner, 'reopen preserves exact bytes')
    results.push('divergent refusal and exact retry after closing both connections')

    const sameA = await open('same')
    const sameB = await open('same')
    const same = await Promise.all([stageEnvelope(sameA, first), stageEnvelope(sameB, first)])
    equal(same.filter(r => r.status === 'staged').length, 1, 'one identical first writer')
    equal(same.filter(r => r.status === 'verified_repeat').length, 1, 'one identical repeat')
    results.push('identical concurrent retry is idempotent')

    const aborted = await open('abort')
    // Fault injection into the browser's real transaction, not a mock store.
    // Queue the real add, then abort before commit. No success may escape.
    const add = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = function (...args) {
      const request = add.apply(this, args)
      this.transaction.abort()
      return request
    }
    try {
      equal((await stageEnvelope(aborted, first)).status, 'aborted', 'transaction abort')
    } finally {
      IDBObjectStore.prototype.add = add
    }
    equal(await readSlot(aborted), undefined, 'aborted write did not persist')
    aborted.close()
    const retry = await open('abort')
    equal((await stageEnvelope(retry, first)).status, 'staged', 'retry after abort')
    equal(await readSlot(retry), first, 'retry persisted exact bytes')
    results.push('real transaction abort, reopen and safe retry')

    const corrupt = await open('corrupt')
    await seed(corrupt, { version: 999 })
    equal((await stageEnvelope(corrupt, first)).status, 'corrupt', 'non-string slot')
    equal(JSON.stringify(await readSlot(corrupt)), '{"version":999}', 'corrupt slot unchanged')
    const empty = await open('empty')
    equal((await stageEnvelope(empty, '')).status, 'invalid', 'empty input')
    equal(await readSlot(empty), undefined, 'invalid input writes nothing')
    results.push('corrupt existing slot and invalid input fail closed')

    const closed = await open('closed')
    closed.close()
    equal((await stageEnvelope(closed, first)).status, 'storage_failed', 'closed connection')
    equal(localStorage.getItem(legacyKey), first, 'legacy bytes untouched')
    results.push('closed connection fails and synthetic legacy bytes stay untouched')
    // B2b3b: no real app data, only synthetic stage/active/marker slots.
    const missing = await open('marker-missing')
    equal((await commitExperimentalMarker(missing, first)).status, 'missing_stage', 'missing stage')
    equal(await readSlot(missing, ACTIVE_COPY_SLOT), undefined, 'no active copy without stage')
    equal(await readSlot(missing, ACTIVATION_SLOT), undefined, 'no marker without stage')
    equal((await commitExperimentalMarker(missing, '')).status, 'invalid', 'invalid expected bytes')
    results.push('B2b3b absent stage and invalid input cannot commit')

    const staged = await open('marker-stage')
    equal((await stageEnvelope(staged, first)).status, 'staged', 'stage for marker')
    equal((await commitExperimentalMarker(staged, second)).status, 'divergent', 'wrong expected bytes')
    equal(await readSlot(staged, ACTIVE_COPY_SLOT), undefined, 'divergent stage creates no active copy')
    equal(await readSlot(staged, ACTIVATION_SLOT), undefined, 'divergent stage creates no marker')
    equal((await commitExperimentalMarker(staged, first)).status, 'marker_committed', 'commit matching stage')
    equal(await readSlot(staged), first, 'stage untouched')
    equal(await readSlot(staged, ACTIVE_COPY_SLOT), first, 'active exact bytes')
    equal(await readSlot(staged, ACTIVATION_SLOT), ACTIVATION_MARKER, 'marker persisted')
    staged.close()
    const restarted = await open('marker-stage')
    equal((await commitExperimentalMarker(restarted, first)).status, 'verified_repeat', 'restart exact retry')
    equal((await commitExperimentalMarker(restarted, second)).status, 'divergent', 'restart divergent retry')
    results.push('B2b3b exact copy and marker commit, reconnect and divergent retry')

    const markerA = await open('marker-race')
    const markerB = await open('marker-race')
    await stageEnvelope(markerA, first)
    const commits = await Promise.all([commitExperimentalMarker(markerA, first), commitExperimentalMarker(markerB, first)])
    equal(commits.filter(r => r.status === 'marker_committed').length, 1, 'one marker writer')
    equal(commits.filter(r => r.status === 'verified_repeat').length, 1, 'one marker repeat')
    equal(await readSlot(markerB, ACTIVE_COPY_SLOT), first, 'race active bytes')
    equal(await readSlot(markerA, ACTIVATION_SLOT), ACTIVATION_MARKER, 'race marker')
    results.push('B2b3b two real connections serialize marker commit')

    const interrupted = await open('marker-abort')
    await stageEnvelope(interrupted, first)
    let markerQueued = false
    const originalAdd = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = function (...args) {
      const request = originalAdd.apply(this, args)
      if (args[1] === ACTIVATION_SLOT) {
        markerQueued = true
        // At this point the active add already succeeded, but neither
        // the copy nor the marker may survive transaction abort.
        this.transaction.abort()
      }
      return request
    }
    try {
      equal((await commitExperimentalMarker(interrupted, first)).status, 'aborted', 'abort queued marker')
    } finally { IDBObjectStore.prototype.add = originalAdd }
    equal(markerQueued, true, 'fault reached marker request')
    equal(await readSlot(interrupted), first, 'stage survives abort')
    equal(await readSlot(interrupted, ACTIVE_COPY_SLOT), undefined, 'active rolled back')
    equal(await readSlot(interrupted, ACTIVATION_SLOT), undefined, 'marker rolled back')
    interrupted.close()
    const resumed = await open('marker-abort')
    equal((await commitExperimentalMarker(resumed, first)).status, 'marker_committed', 'retry after abort')
    results.push('B2b3b real abort after marker queued rolls back active copy and marker')

    for (const [name, slot, value] of [
      ['only-active', ACTIVE_COPY_SLOT, first],
      ['only-marker', ACTIVATION_SLOT, ACTIVATION_MARKER],
      ['undefined-active', ACTIVE_COPY_SLOT, undefined],
    ]) {
      const partial = await open('marker-' + name)
      await stageEnvelope(partial, first)
      await seed(partial, value, slot)
      equal((await commitExperimentalMarker(partial, first)).status, 'incomplete', name)
      equal(await readSlot(partial, slot), value, name + ' preserved')
      equal(await readSlot(partial, slot === ACTIVE_COPY_SLOT ? ACTIVATION_SLOT : ACTIVE_COPY_SLOT),
        undefined, name + ' not repaired')
    }
    results.push('B2b3b partial pairs are not repaired or overwritten')

    const badPair = await open('marker-bad-pair')
    await stageEnvelope(badPair, first)
    await seed(badPair, second, ACTIVE_COPY_SLOT)
    await seed(badPair, ACTIVATION_MARKER, ACTIVATION_SLOT)
    equal((await commitExperimentalMarker(badPair, first)).status, 'corrupt', 'mismatched active pair')
    equal(await readSlot(badPair, ACTIVE_COPY_SLOT), second, 'corrupt pair unchanged')
    const badMarker = await open('marker-bad-marker')
    await stageEnvelope(badMarker, first)
    await seed(badMarker, first, ACTIVE_COPY_SLOT)
    await seed(badMarker, 'future-marker', ACTIVATION_SLOT)
    equal((await commitExperimentalMarker(badMarker, first)).status, 'corrupt', 'unknown marker')
    equal(await readSlot(badMarker, ACTIVATION_SLOT), 'future-marker', 'unknown marker preserved')
    const closedMarker = await open('marker-closed')
    closedMarker.close()
    equal((await commitExperimentalMarker(closedMarker, first)).status, 'storage_failed', 'closed marker connection')
    equal(localStorage.getItem(legacyKey), first, 'legacy unchanged through all experiments')
    results.push('B2b3b corrupt pairs and closed storage refuse without legacy mutation')
    {
    // I1: test-only durable single intent, simulated bound transport.
    const scope = { subject:'synthetic-alice', code:'QA-DATA' }
    const foreign = { subject:'synthetic-bob', code:'QA-DATA' }
    const request = { p_code:scope.code,p_contract_version:1,p_expected_generation:7,
      p_expected_updated_at:'2026-12-08T05:00:00.123456+00:00',
      p_operation_id:'33333333-3333-4333-8333-000000000001',p_data:{recipes:[{id:'sample',note:'☕'}]} }
    const raw = ' ' + JSON.stringify(request) + ' '
    const changed = JSON.stringify({...request,p_data:{recipes:[]}})
    const receipt = {status:'committed',committed_generation:8,committed_updated_at:'2026-12-08T05:00:00.123457+00:00'}
    const pending = await open('outbox-pending')
    equal((await prepareProtectedOperation(pending,scope,raw)).status,'prepared','prepare before send')
    equal((await prepareProtectedOperation(pending,scope,raw)).status,'verified_repeat','exact repeat')
    equal((await prepareProtectedOperation(pending,scope,changed)).status,'divergent','changed intent refused')
    equal((await readProtectedOperation(pending,scope)).raw,raw,'raw request preserved')
    pending.close()
    const outboxReopened = await open('outbox-pending')
    let sends=0
    const transport=async input=>{
      sends++
      equal(input,raw,'transport receives exact stored bytes')
      throw new Error('simulated lost response')
    }
    equal((await resumeProtectedOperation(outboxReopened,scope,transport)).status,'unconfirmed','unknown transport result')
    equal((await readProtectedOperation(outboxReopened,scope)).raw,raw,'pending after failure')
    equal((await resumeProtectedOperation(outboxReopened,foreign,transport)).status,'scope_mismatch','wrong subject refused')
    equal((await resumeProtectedOperation(outboxReopened,{...scope,code:'OTHER'},transport)).status,'scope_mismatch','wrong dataset refused')
    equal(sends,1,'no foreign transport')
    results.push('I1 exact pending bytes across reopen, unknown response and scope mismatch')

    for (const bad of [
      {status:'conflict'},
      {...receipt,committed_generation:9},
      {...receipt,committed_updated_at:request.p_expected_updated_at},
      {...receipt,committed_updated_at:'2026-02-31T05:00:00.123457+00:00'},
      {...receipt,committed_updated_at:'2026-12-08T05:00:00.123455+00:00'},
      {...receipt,committed_updated_at:'not a timestamp'},
      null
    ]) {
      equal((await resumeProtectedOperation(outboxReopened,scope,async()=>bad)).status,'unconfirmed','invalid or noncommit response')
      equal((await readProtectedOperation(outboxReopened,scope)).status,'pending','not acknowledged')
    }
    equal((await resumeProtectedOperation(outboxReopened,scope,async input=>{
      equal(input,raw,'same retry request')
      return receipt
    })).status,'committed','receipt accepted')
    outboxReopened.close()
    const acknowledged=await open('outbox-pending')
    const confirmed=await readProtectedOperation(acknowledged,scope)
    equal(confirmed.status,'committed','committed after reopen')
    equal(confirmed.raw,raw,'retained intent after receipt')
    equal(JSON.stringify(confirmed.receipt),JSON.stringify(receipt),'historical exact token')
    equal((await resumeProtectedOperation(acknowledged,scope,async()=>{sends++;return receipt})).status,'committed','already committed no send')
    equal(sends,1,'no new network on committed slot')
    equal((await prepareProtectedOperation(acknowledged,scope,changed)).status,'divergent','no automatic slot rotation')
    results.push('I1 receipt validation, microsecond precision, historical acknowledgement survives reopen')

    const concurrentA=await open('outbox-race')
    const concurrentB=await open('outbox-race')
    const candidates=await Promise.all([prepareProtectedOperation(concurrentA,scope,raw),prepareProtectedOperation(concurrentB,scope,changed)])
    equal(candidates.filter(r=>r.status==='prepared').length,1,'one prepared intent')
    equal(candidates.filter(r=>r.status==='divergent').length,1,'one refused intent')
    const chosen=(await readProtectedOperation(concurrentA,scope)).raw
    equal(chosen,candidates[0].status==='prepared'?raw:changed,'winning bytes')
    let arrived=0
    let release
    const both=new Promise(resolve=>{release=resolve})
    const duplicateTransport=async input=>{
      equal(input,chosen,'both requests same intent')
      if(++arrived===2)release()
      await both
      return receipt
    }
    const outcomes=await Promise.all([resumeProtectedOperation(concurrentA,scope,duplicateTransport),resumeProtectedOperation(concurrentB,scope,duplicateTransport)])
    equal(outcomes.filter(r=>r.status==='committed').length,2,'two matching acknowledgements')
    equal((await readProtectedOperation(concurrentA,scope)).status,'committed','single durable receipt')
    results.push('I1 competing prepare and simultaneous exact acknowledgements across two connections')

    const failPrepare=await open('outbox-abort-prepare')
    const addBefore=IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add=function(...args){
      const req=addBefore.apply(this,args)
      if(args[1]===OUTBOX_SLOT)this.transaction.abort()
      return req
    }
    try{
      equal((await prepareProtectedOperation(failPrepare,scope,raw)).status,'aborted','prepare rollback')
    } finally {IDBObjectStore.prototype.add=addBefore}
    equal((await readProtectedOperation(failPrepare,scope)).status,'absent','aborted prepare absent')
    equal((await resumeProtectedOperation(failPrepare,scope,async()=>{sends++;return receipt})).status,'absent','no intent no transport')
    equal(sends,1,'no network without intent')
    equal((await prepareProtectedOperation(failPrepare,scope,raw)).status,'prepared','prepare retry')
    const putBefore=IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put=function(...args){
      const req=putBefore.apply(this,args)
      if(args[1]===OUTBOX_SLOT)this.transaction.abort()
      return req
    }
    try {
      equal((await resumeProtectedOperation(failPrepare,scope,async()=>receipt)).status,'aborted','receipt persistence abort')
    } finally {IDBObjectStore.prototype.put=putBefore}
    equal((await readProtectedOperation(failPrepare,scope)).status,'pending','receipt abort preserves intent')
    equal((await readProtectedOperation(failPrepare,scope)).raw,raw,'receipt abort preserves exact bytes')
    equal((await resumeProtectedOperation(failPrepare,scope,async()=>receipt)).status,'committed','retry receipt')
    results.push('I1 actual IndexedDB prepare and acknowledgement rollback, safe repeat')

    const invalid=await open('outbox-invalid')
    for (const bad of ['', '{}', JSON.stringify({...request,p_contract_version:2}),
      JSON.stringify({...request,p_code:'OTHER'}),JSON.stringify({...request,p_expected_generation:2147483647}),
      JSON.stringify({...request,p_operation_id:'bad'}),JSON.stringify({...request,authorization:'private'})]) {
      equal((await prepareProtectedOperation(invalid,scope,bad)).status,'invalid','invalid request')
    }
    equal((await readProtectedOperation(invalid,scope)).status,'absent','invalid intent not stored')
    await seed(invalid,{version:999},OUTBOX_SLOT)
    equal((await resumeProtectedOperation(invalid,scope,async()=>{sends++;return receipt})).status,'corrupt','corrupt slot refused')
    equal((await prepareProtectedOperation(invalid,scope,raw)).status,'corrupt','corrupt slot not overwritten')
    equal(JSON.stringify(await readSlot(invalid,OUTBOX_SLOT)),'{"version":999}','corrupt bytes unchanged')
    invalid.close()
    equal((await resumeProtectedOperation(invalid,scope,async()=>{sends++;return receipt})).status,'storage_failed','closed storage refusal')
    equal(sends,1,'no network on corrupt or closed storage')
    equal(localStorage.getItem(legacyKey),first,'legacy unchanged')
    results.push('I1 invalid, corrupt and unavailable storage fail closed without transport')
    }
    return results
  } finally {
    for (const db of databases) db.close()
    localStorage.removeItem(legacyKey)
    // Each run uses a random test-only name in a disposable browser context.
  }
}
