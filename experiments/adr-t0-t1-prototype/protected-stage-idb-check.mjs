import { stageEnvelope, STAGE_STORE, STAGE_SLOT } from './protected-stage-idb.mjs'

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

function readSlot(db) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STAGE_STORE, 'readonly')
    const request = tx.objectStore(STAGE_STORE).get(STAGE_SLOT)
    tx.oncomplete = () => resolve(request.result)
    tx.onabort = () => reject(new Error('test read aborted'))
  })
}

function seed(db, value) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STAGE_STORE, 'readwrite')
    tx.objectStore(STAGE_STORE).add(value, STAGE_SLOT)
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
    return results
  } finally {
    for (const db of databases) db.close()
    localStorage.removeItem(legacyKey)
    // Each run uses a random test-only name in a disposable browser context.
  }
}
