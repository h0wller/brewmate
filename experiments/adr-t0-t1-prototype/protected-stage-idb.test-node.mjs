import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stageEnvelope, STAGE_STORE, STAGE_SLOT } from './protected-stage-idb.mjs'

// A scripted event harness, not IndexedDB. It verifies acknowledgement and
// error mapping; actual serialization and rollback belong to the browser suite.
function script() {
  const cursor = {}, add = {}, readback = {}
  const calls = []
  const tx = {
    error: null,
    objectStore(name) {
      assert.equal(name, STAGE_STORE)
      return {
        openCursor(key) { calls.push(['cursor', key]); return cursor },
        add(raw, key) { calls.push(['add', raw, key]); return add },
        get(key) { calls.push(['readback', key]); return readback },
      }
    },
    abort() { this.onabort() },
  }
  const db = { transaction(name, mode) {
    assert.equal(name, STAGE_STORE)
    assert.equal(mode, 'readwrite')
    calls.push(['transaction'])
    return tx
  } }
  const send = (request, result) => {
    request.result = result
    request.onsuccess()
  }
  return { db, tx, cursor, add, readback, calls, send }
}

const raw = '{"synthetic":true}'

function queueStage(h, candidate = raw) {
  const result = stageEnvelope(h.db, candidate)
  assert.deepEqual(h.calls, [['transaction'], ['cursor', STAGE_SLOT]])
  h.send(h.cursor, null)
  assert.deepEqual(h.calls.at(-1), ['add', candidate, STAGE_SLOT])
  h.send(h.add, STAGE_SLOT)
  assert.deepEqual(h.calls.at(-1), ['readback', STAGE_SLOT])
  return result
}

test('successful requests do not acknowledge an uncommitted transaction', async () => {
  const h = script()
  const result = queueStage(h)
  let settled = false
  result.then(() => { settled = true })
  h.send(h.readback, raw)
  await Promise.resolve()
  assert.equal(settled, false)
  h.tx.oncomplete()
  assert.deepEqual(await result, { status: 'staged' })
})

test('abort even after a matching readback never acknowledges success', async () => {
  const h = script()
  const result = queueStage(h)
  h.send(h.readback, raw)
  h.tx.abort()
  assert.deepEqual(await result, { status: 'aborted' })
})

test('mismatched readback aborts and does not report success', async () => {
  const h = script()
  const result = queueStage(h)
  h.send(h.readback, 'different')
  assert.deepEqual(await result, { status: 'storage_failed' })
})

test('existing exact, divergent and corrupt slots never schedule a write', async () => {
  for (const [value, status] of [[raw, 'verified_repeat'], ['other', 'divergent'], [undefined, 'corrupt'], ['', 'corrupt']]) {
    const h = script()
    const result = stageEnvelope(h.db, raw)
    h.send(h.cursor, { value })
    h.tx.oncomplete()
    assert.deepEqual(await result, { status })
    assert.deepEqual(h.calls, [['transaction'], ['cursor', STAGE_SLOT]])
  }
})

test('invalid input, closed connection and quota are explicit failures', async () => {
  const h = script()
  assert.deepEqual(await stageEnvelope(h.db, ''), { status: 'invalid' })
  assert.deepEqual(h.calls, [])
  assert.deepEqual(await stageEnvelope({ transaction() { throw new Error('closed') } }, raw), { status: 'storage_failed' })
  const result = stageEnvelope(h.db, raw)
  h.tx.error = new DOMException('synthetic quota', 'QuotaExceededError')
  h.tx.onabort()
  assert.deepEqual(await result, { status: 'quota' })
})
