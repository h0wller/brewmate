import { cuppingRoomServer } from './room.mjs'
import { createServer, request } from 'node:https'
import { request as proxyRequest } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import assert from 'node:assert/strict'

test('QR lobby can be served behind real TLS on loopback without accepting other origins', { timeout: 15_000 }, async t => {
  const temp = await mkdtemp(join(tmpdir(), 'cup-qa-https-'))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const crt = join(temp, 'cert.pem'), keyFile = join(temp, 'key.pem')
  execFileSync('openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-keyout',keyFile,'-out',crt], { stdio: 'ignore', timeout: 10_000 })
  const cert = await readFile(crt), key = await readFile(keyFile)
  let upstream
  const proxy = createServer({ cert, key }, (req, res) => {
    const back = proxyRequest({ hostname: '127.0.0.1', port: upstream.address().port,
      path: req.url, method: req.method, headers: { ...req.headers, host: '127.0.0.1:' + upstream.address().port } },
    reply => { res.writeHead(reply.statusCode, reply.headers); reply.pipe(res) })
    back.on('error', () => { res.writeHead(502); res.end() })
    req.pipe(back)
  }).listen(0, '127.0.0.1')
  t.after(() => proxy.close())
  await once(proxy, 'listening')
  const origin = 'https://127.0.0.1:' + proxy.address().port
  upstream = cuppingRoomServer({ publicOrigin: origin, databasePath: join(temp, 'staging.sqlite') }).listen(0, '127.0.0.1')
  t.after(() => upstream.close())
  await once(upstream, 'listening')
  const call = (path, method, headers = {}, body) => new Promise((resolve, reject) => {
    const req = request(origin + path, { method, headers, ca: cert }, res => {
      const chunks = []
      res.on('data', x => chunks.push(x))
      res.on('end', () => resolve([res.statusCode, Buffer.concat(chunks).toString('utf8')]))
    })
    req.on('error', reject)
    req.end(body === undefined ? undefined : JSON.stringify(body))
  })
  const [httpStatus, html] = await call('/', 'GET')
  assert.equal(httpStatus, 200)
  assert.match(html, /каппинг/i)
  assert.equal((await call('/rooms', 'POST', { origin: 'https://other.invalid' }))[0], 403)
  const [roomStatus, roomBody] = await call('/rooms', 'POST', { origin })
  assert.equal(roomStatus, 201)
  const { id, host } = JSON.parse(roomBody)
  const path = '/rooms/' + id
  const [guestStatus, guest] = await call(path, 'GET', { 'x-cup-key': 'a'.repeat(32) })
  assert.equal(guestStatus, 200)
  assert.equal(JSON.parse(guest).lots, null)
  assert.equal(JSON.parse(guest).inviteOrigin, undefined)
  const [, view] = await call(path, 'GET', { 'x-cup-key': host })
  assert.equal(JSON.parse(view).inviteOrigin, origin)
  const create = key => call(path + '/create-cupping', 'POST', { origin, 'x-cup-key': key, 'content-type': 'application/json' }, { count: 2 })
  assert.equal((await create('a'.repeat(32)))[0], 403)
  assert.equal((await create(host))[0], 201)
  assert.deepEqual(JSON.parse((await call(path, 'GET'))[1]).lots, ['A', 'B'])
  const a = 'a'.repeat(32), b = 'b'.repeat(32)
  const post = (action, key, payload) => call(path + '/' + action, 'POST', { origin, 'x-cup-key': key, 'content-type': 'application/json' }, payload)
  const viewFor = async key => JSON.parse((await call(path, 'GET', { 'x-cup-key': key }))[1])
  const makeCards = (n, tag) => ['A', 'B'].map(id => ({
    id, quality: Array(8).fill(n), uneven: Array(5).fill(false), defective: Array(5).fill(false),
    defect: '', reviewed: true, affectiveNotes: tag + id,
  }))
  const cardA = makeCards(5, 'first'), cardB = makeCards(7, 'second')
  assert.equal((await post('submit', a, { cards: [{ ...cardA[0], reviewed: false }, cardA[1]] }))[0], 422)
  assert.equal((await post('submit', a, { cards: cardA }))[0], 201)
  assert.equal((await post('submit', a, { cards: cardA }))[0], 200)
  assert.equal((await post('submit', b, { cards: cardB }))[0], 201)
  assert.equal((await viewFor(host)).received, 2)
  assert.equal((await viewFor(host)).results, undefined)
  assert.equal((await viewFor(a)).results, undefined)
  assert.equal((await viewFor(a)).own[0].affectiveNotes, 'firstA')
  assert.equal((await post('reveal', b))[0], 403)
  assert.equal((await post('reveal', host))[0], 200)
  assert.deepEqual((await viewFor(a)).results.map(cards => cards[0].affectiveNotes), ['firstA', 'secondA'])
  assert.equal((await viewFor('c'.repeat(32))).results, undefined)

})
