import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blankRoomCard } from './affective.mjs'
import { cuppingRoomServer } from './room.mjs'

test('SQLite remembers a room across restart, never acknowledges a blocked write, and keeps reveal private', { timeout: 15_000 }, async t => {
  const temp = await mkdtemp(join(tmpdir(), 'cup-room-restart-'))
  const databasePath = join(temp, 'staging.sqlite')
  let server, port, time = 0
  const stop = async () => {
    if (!server?.listening) return
    const closed = once(server, 'close')
    server.close()
    await closed
  }
  t.after(async () => { await stop(); await rm(temp, { recursive: true, force: true }) })
  async function start() {
    server = cuppingRoomServer({ databasePath, now: () => time }).listen(0, '127.0.0.1')
    await once(server, 'listening')
    port = server.address().port
  }
  await start()
  const a = 'a'.repeat(32), b = 'b'.repeat(32), spectator = 'c'.repeat(32)
  async function call(path, method = 'GET', key, payload) {
    const headers = {}
    if (key) headers['x-cup-key'] = key
    if (payload) headers['content-type'] = 'application/json'
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers, body: JSON.stringify(payload) })
    return [response.status, await response.json()]
  }
  const [created, { id, host }] = await call('/rooms', 'POST')
  assert.equal(created, 201)
  const path = '/rooms/' + id
  const cards = n => ['A', 'B'].map(lot => ({ ...blankRoomCard(lot), quality: Array(8).fill(n), reviewed: true }))
  const submit = (key, n) => call(path + '/submit', 'POST', key, { cards: cards(n) })
  const reveal = key => call(path + '/reveal', 'POST', key)
  const view = async key => (await call(path, 'GET', key))[1]

  assert.equal((await call(path + '/create-cupping', 'POST', host, { count: 2 }))[0], 201)
  assert.equal((await submit(a, 5))[0], 201)
  await stop(); await start()
  assert.equal((await submit(a, 5))[0], 200)
  assert.equal((await submit(a, 7))[0], 409)
  assert.equal((await view(host)).received, 1)
  assert.equal((await view(a)).own[0].quality[0], 5)
  assert.equal((await view(host)).results, undefined)

  const blocker = new DatabaseSync(databasePath)
  try {
    blocker.exec('BEGIN IMMEDIATE')
    assert.equal((await submit(b, 7))[0], 503)
    assert.equal((await view(host)).received, 1)
  } finally { blocker.close() }

  const fault = new DatabaseSync(databasePath)
  try {
    fault.exec("CREATE TRIGGER deny_update BEFORE UPDATE ON cupping_room_v1 BEGIN SELECT raise(ABORT, 'qa-write-failure'); END")
    assert.equal((await submit(b, 7))[0], 503)
    assert.equal((await view(host)).received, 1)
    fault.exec('DROP TRIGGER deny_update')
  } finally { fault.close() }

  assert.equal((await submit(b, 7))[0], 201)
  assert.equal((await view(b)).results, undefined)
  assert.equal((await reveal(host))[0], 200)
  await stop(); await start()
  assert.equal((await view(host)).received, 2)
  assert.deepEqual((await view(a)).results.map(card => card[0].quality[0]), [5, 7])
  assert.equal((await view(spectator)).results, undefined)

  time = 4 * 60 * 60_000
  assert.equal((await call(path, 'GET', host))[0], 404)
  assert.equal((await call('/rooms', 'POST'))[0], 201)
  assert.equal((await call(path, 'GET', host))[0], 404)
})
