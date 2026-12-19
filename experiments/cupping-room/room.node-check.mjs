import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { affectiveScore } from '../../src/cupping/cva.ts'
import { blankRoomCard, MAX_NOTES_LENGTH } from './affective.mjs'
import { cuppingRoomServer } from './room.mjs'

const card = (lot, quality, affectiveNotes = '') => ({
  ...blankRoomCard(lot), quality: Array(8).fill(quality), reviewed: true, affectiveNotes,
})
const A = [card('A', 5, 'Карамель-A'), card('B', 7)]
const B = [card('A', 7, 'Ягоды-B'), card('B', 5)]

test('blind reveal, independent receipts, and idempotent retry', async t => {
  let now = 0
  const server = cuppingRoomServer({ now: () => now }).listen(0, '127.0.0.1')
  t.after(() => server.close())
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port
  const a = 'a'.repeat(32), b = 'b'.repeat(32), c = 'c'.repeat(32)
  async function req(path, method = 'GET', key, payload, origin) {
    const headers = {}
    if (key) headers['x-cup-key'] = key
    if (origin) headers.origin = origin
    if (payload) headers['content-type'] = 'application/json'
    const response = await fetch(base + path, { method, headers, body: JSON.stringify(payload) })
    return [response.status, await response.json()]
  }
  const [created, { id, host }] = await req('/rooms', 'POST')
  assert.equal(created, 201)
  const room = '/rooms/' + id
  const activate = (key, count) => req(room + '/create-cupping', 'POST', key, { count })
  assert.deepEqual((await req(room, 'GET', a))[1], { lots: null, revealed: false, submitted: false })
  assert.equal((await req(room + '/submit', 'POST', a, { cards: A }))[0], 409)
  assert.equal((await activate(a, 2))[0], 403)
  assert.equal((await activate(host, 99))[0], 422)
  const [activated, { lots }] = await activate(host, 2)
  assert.equal(activated, 201)
  assert.deepEqual(lots, ['A', 'B'])
  assert.deepEqual(await activate(host, 2), [200, { lots }])
  assert.equal((await activate(host, 3))[0], 409)
  const submit = (key, cards) => req(room + '/submit', 'POST', key, { cards })
  const reveal = key => req(room + '/reveal', 'POST', key)
  assert.equal((await reveal(a))[0], 403)
  assert.equal((await reveal(host))[0], 409)
  assert.equal((await submit(a, [0, 5]))[0], 422)
  assert.equal((await submit(a, [{ ...A[0], reviewed: false }, A[1]]))[0], 422)
  assert.equal((await submit(a, [{ ...A[0], quality: [null, 5, 5, 5, 5, 5, 5, 5], score: 100 }, A[1]]))[0], 422)
  assert.equal((await submit(a, [{ ...A[0], defective: [true, false, false, false, false], defect: 'mold' }, A[1]]))[0], 422)
  assert.equal((await submit(a, [A[1], A[0]]))[0], 422)
  assert.equal((await submit(host, A))[0], 403)
  assert.equal((await req(room + '/submit', 'POST', a, { cards: A }, 'http://unrelated.invalid'))[0], 403)
  assert.equal((await submit(a, [{ ...A[0], score: 100 }, A[1]]))[0], 201)
  assert.equal((await submit(a, A))[0], 200)
  assert.equal((await submit(a, B))[0], 409)
  assert.deepEqual((await req(room, 'GET', host))[1], { lots, revealed: false, submitted: false, received: 1 })
  assert.deepEqual((await req(room, 'GET', b))[1], { lots, revealed: false, submitted: false })
  assert.deepEqual((await req(room, 'GET', a))[1], { lots, revealed: false, submitted: true, own: A })
  assert.equal((await submit(b, B))[0], 201)
  assert.equal((await reveal(host))[0], 200)
  const revealed = (await req(room, 'GET', b))[1].results
  assert.deepEqual(revealed, [A, B])
  assert.deepEqual(revealed.map(card => card.map(affectiveScore)), [[79, 89.5], [89.5, 79]])
  assert.equal((await req(room, 'GET', c))[1].results, undefined)
  assert.equal((await submit(c, B))[0], 409)
  assert.equal((await submit(a, A))[0], 200)
  const [, larger] = await req('/rooms', 'POST')
  const largeRoom = '/rooms/' + larger.id
  const [, { lots: allLots }] = await req(largeRoom + '/create-cupping', 'POST', larger.host, { count: 12 })
  const maxNotes = allLots.map(lot => card(lot, 5, '\u0001'.repeat(MAX_NOTES_LENGTH)))
  assert.equal((await req(largeRoom + '/submit', 'POST', a, { cards: maxNotes }))[0], 201)
  now = 4 * 60 * 60_000
  assert.equal((await req(room))[0], 404)
})

test('staging requires the explicit HTTPS origin and only supplies it to the host', async t => {
  const publicOrigin = 'https://cupping.example.test'
  for (const invalid of ['http://cupping.example.test', publicOrigin + '/', publicOrigin + '/room', publicOrigin + '?q=1', 'https://user@cupping.example.test']) {
    assert.throws(() => cuppingRoomServer({ publicOrigin: invalid }), /exact HTTPS origin/)
  }
  assert.throws(() => cuppingRoomServer({ publicOrigin }), /CUPPING_ROOM_DB is required/)
  assert.throws(() => cuppingRoomServer({ publicOrigin, databasePath: 'staging.sqlite' }), /absolute path/)
  const temp = await mkdtemp(join(tmpdir(), 'cup-room-origin-'))
  const server = cuppingRoomServer({ publicOrigin, databasePath: join(temp, 'staging.sqlite') }).listen(0, '127.0.0.1')
  t.after(async () => {
    const closed = once(server, 'close')
    server.close()
    await closed
    await rm(temp, { recursive: true, force: true })
  })
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port
  const post = (path, origin, payload, key) => fetch(base + path, {
    method: 'POST',
    headers: {
      ...(origin ? { origin } : {}),
      ...(payload ? { 'content-type': 'application/json' } : {}),
      ...(key ? { 'x-cup-key': key } : {}),
      'x-forwarded-host': 'cupping.example.test',
      'x-forwarded-proto': 'https',
    },
    body: JSON.stringify(payload),
  })
  for (const wrong of [undefined, 'null', publicOrigin + '.invalid', base]) {
    assert.equal((await post('/rooms', wrong, { count: 2 })).status, 403)
  }
  const created = await post('/rooms', publicOrigin, { count: 2 })
  assert.equal(created.status, 201)
  const { id, host } = await created.json()
  const path = '/rooms/' + id
  const read = async key => (await fetch(base + path, { headers: { 'x-cup-key': key } })).json()
  const player = 'a'.repeat(32)
  assert.equal((await read(host)).inviteOrigin, publicOrigin)
  assert.equal((await read(player)).inviteOrigin, undefined)
  assert.equal((await post(path + '/create-cupping', publicOrigin, { count: 2 }, player)).status, 403)
  assert.equal((await post(path + '/create-cupping', base, { count: 2 }, host)).status, 403)
  assert.equal((await post(path + '/create-cupping', publicOrigin, { count: 2 }, host)).status, 201)
  assert.equal((await post(path + '/submit', base, { cards: A }, player)).status, 403)
  assert.equal((await post(path + '/submit', publicOrigin, { cards: A }, player)).status, 201)
  assert.equal((await post(path + '/reveal', base, undefined, host)).status, 403)
  assert.equal((await post(path + '/reveal', publicOrigin, undefined, player)).status, 403)
  assert.equal((await post(path + '/reveal', publicOrigin, undefined, host)).status, 409)
})
