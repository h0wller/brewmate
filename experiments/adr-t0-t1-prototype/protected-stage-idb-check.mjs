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
    return results
  } finally {
    for (const db of databases) db.close()
    localStorage.removeItem(legacyKey)
    // Each run uses a random test-only name in a disposable browser context.
  }
}
