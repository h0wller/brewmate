import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createPairingService, PairingAdmissionError, PairingQuotaError, snapshotCounts } from './pairing'
import type { PairingRecord } from './pairing'
import { pairingHttp } from './pairingHttp'

const id = 'a'.repeat(32)
const hostKey = 'b'.repeat(32)
const qrKey = 'c'.repeat(32)
const guestKey = 'd'.repeat(32)
const otherGuest = 'e'.repeat(32)
const otherQr = 'f'.repeat(32)
const admissionKey = '1'.repeat(32)
const iso = (ms: number) => new Date(ms).toISOString()
const snapshot = (extra: Record<string, unknown> = {}) => ({
  recipes: [{ id: 'r1', title: 'V60', updatedAt: 1 }],
  sessions: [],
  beans: [],
  logs: [],
  grindChecks: [],
  dialInProfiles: [],
  photoProfiles: [],
  deleted: { old: 2 },
  ...extra,
})

function fixture(options: { maxSnapshotBytes?: number; failQuotaOnce?: boolean } = {}) {
  let time = 1_000_000
  const rows = new Map<string, { version: number; state: unknown }>()
  const admissions = new Map<string, { usedAt: number | null }>([
    [createHash('sha256').update(admissionKey).digest('hex'), { usedAt: null }],
  ])
  const store = {
    async read(key: string) {
      const row = rows.get(key)
      return row ? structuredClone(row) : null
    },
    async create(key: string, state: PairingRecord, admission: string) {
      if (rows.has(key)) {
        const existing = rows.get(key)!.state as PairingRecord
        return existing.hostDigest === state.hostDigest &&
          JSON.stringify(existing.snapshot) === JSON.stringify(state.snapshot) &&
          existing.updatedAt === state.updatedAt
      }
      const digest = createHash('sha256').update(admission).digest('hex')
      const entry = admissions.get(digest)
      if (!entry) throw new PairingAdmissionError('admission-required')
      if (entry.usedAt !== null) throw new PairingAdmissionError('admission-used')
      if (options.failQuotaOnce) {
        options.failQuotaOnce = false
        throw new PairingQuotaError('pairing session limit reached')
      }
      entry.usedAt = time
      rows.set(key, { version: 0, state: structuredClone(state) })
      return true
    },
    async replace(key: string, version: number, state: PairingRecord) {
      if (rows.get(key)?.version !== version) return false
      rows.set(key, { version: version + 1, state: structuredClone(state) })
      return true
    },
  }
  const api = createPairingService({
    store, now: () => time, ...(options.maxSnapshotBytes ? { maxSnapshotBytes: options.maxSnapshotBytes } : {}),
  })
  const publish = (updatedAt = iso(time), data: object = snapshot(), key = hostKey) =>
    api.publish(key, admissionKey, { id, data, updated_at: updatedAt })
  return {
    api, rows, admissions, publish,
    setTime: (value: number) => { time = value },
    rowJson: () => JSON.stringify(rows.get(id)?.state ?? null),
  }
}

describe('pairing service: publish, QR and one-time claim', () => {
  it('publishes before QR, keeps only key digests and exposes counts without the snapshot', async () => {
    const f = fixture()
    expect((await f.publish()).status).toBe(201)
    expect(f.rows.has(id)).toBe(true)
    const stored = f.rowJson()
    for (const raw of [hostKey, qrKey, guestKey]) expect(stored).not.toContain(raw)
    expect(JSON.parse(stored)).toMatchObject({ hostDigest: expect.stringMatching(/^[a-f0-9]{64}$/), snapshot: expect.any(Object) })

    expect(await f.api.issueQr(id, hostKey, { qrKey })).toEqual({
      status: 200, body: { expiresAt: 1_000_000 + 10 * 60_000 },
    })
    // повтор с тем же ключом не создаёт новый QR
    f.setTime(1_000_000 + 30_000)
    expect(await f.api.issueQr(id, hostKey, { qrKey })).toEqual({
      status: 200, body: { expiresAt: 1_000_000 + 10 * 60_000 },
    })
    // чужой ключ не может выдать QR
    expect((await f.api.issueQr(id, otherQr, { qrKey: otherQr })).status).toBe(403)

    const preview = await f.api.preview(id, { qrKey })
    expect(preview.status).toBe(200)
    expect(preview.body).toEqual({
      counts: { recipes: 1, beans: 0, logs: 0, sessions: 0, grindChecks: 0, dialInProfiles: 0, photoProfiles: 0, deleted: 1 },
    })
    expect(JSON.stringify(preview.body)).not.toContain('V60')
    expect(preview.body).not.toHaveProperty('data')
    expect(snapshotCounts({ recipes: [{}, {}], deleted: { a: 1, b: 2 } })).toMatchObject({ recipes: 2, deleted: 2 })
  })

  it('makes the QR single-use, lets the same guest retry and rejects another device', async () => {
    const f = fixture()
    await f.publish()
    expect((await f.api.claim(id, { qrKey, guestKey })).status).toBe(403) // QR ещё не выдан
    await f.api.issueQr(id, hostKey, { qrKey })
    expect((await f.api.claim(id, { qrKey: otherQr, guestKey })).status).toBe(403)
    expect((await f.api.claim(id, { qrKey, guestKey: 'bad' })).status).toBe(422)

    expect((await f.api.claim(id, { qrKey, guestKey })).body).toEqual({ claimed: true })
    // идемпотентный повтор того же ключа после потери ответа
    expect((await f.api.claim(id, { qrKey, guestKey })).body).toEqual({ claimed: true })
    expect((await f.api.claim(id, { qrKey, guestKey: otherGuest })).status).toBe(409)
    expect((await f.api.preview(id, { qrKey })).status).toBe(409)

    const guest = await f.api.read(id, guestKey)
    expect(guest.status).toBe(200)
    expect(guest.body).toMatchObject({ data: snapshot(), updatedAt: iso(1_000_000) })
    expect((await f.api.read(id, otherGuest)).status).toBe(403)
    expect((await f.api.status(id, hostKey)).body).toMatchObject({
      claimed: true, guestRevoked: false, guestDone: false, hasQr: false, qrExpiresAt: null,
    })
    // Гость подтверждает завершение; повтор идемпотентен, чужой ключ отклонён.
    expect(await f.api.done(id, guestKey)).toEqual({ status: 200, body: { done: true } })
    expect(await f.api.done(id, guestKey)).toEqual({ status: 200, body: { done: true } })
    expect((await f.api.done(id, otherGuest)).status).toBe(403)
    expect((await f.api.status(id, hostKey)).body).toMatchObject({ guestDone: true })
    // Ключи не попадают в сохранённую строку даже после QR и claim.
    const storedAfter = f.rowJson()
    for (const raw of [hostKey, qrKey, guestKey]) expect(storedAfter).not.toContain(raw)
  })

  it('expires the QR after its TTL and the session after 24 hours', async () => {
    const f = fixture()
    await f.publish()
    await f.api.issueQr(id, hostKey, { qrKey })
    f.setTime(1_000_000 + 10 * 60_000)
    expect((await f.api.preview(id, { qrKey })).status).toBe(410)
    expect((await f.api.claim(id, { qrKey, guestKey })).status).toBe(410)
    expect((await f.api.status(id, hostKey)).body).toMatchObject({ hasQr: false, qrExpiresAt: null })
    await f.api.issueQr(id, hostKey, { qrKey: otherQr })
    expect((await f.api.claim(id, { qrKey: otherQr, guestKey })).status).toBe(200)

    f.setTime(1_000_000 + 24 * 60 * 60_000)
    expect((await f.api.read(id, hostKey)).status).toBe(410)
    expect((await f.api.status(id, hostKey)).status).toBe(410)
    expect((await f.api.update(id, hostKey, { data: snapshot(), updated_at: iso(1_000_001) }, iso(1_000_000))).status).toBe(410)
  })

  it('rejects oversized snapshots before creating a row', async () => {
    const f = fixture({ maxSnapshotBytes: 200 })
    const result = await f.publish(iso(1), { recipes: [{ id: 'x', title: 'y'.repeat(300) }] })
    expect(result).toEqual({ status: 413, body: { code: 'snapshot-too-large' } })
    expect(f.rows.has(id)).toBe(false)
  })
})

describe('pairing service: single-use admission at session creation', () => {
  it('requires the admission and refuses unknown or already used admissions', async () => {
    const f = fixture()
    expect((await f.api.publish(hostKey, '2'.repeat(32), { id, data: snapshot(), updated_at: iso(1_000_000) })).status).toBe(403)
    await f.publish()
    // Тот же допуск не принимает вторую сессию.
    expect((await f.api.publish(hostKey, admissionKey, { id: 'b'.repeat(32), data: snapshot(), updated_at: iso(1_000_000) })).status).toBe(403)
    expect((await f.api.publish(hostKey, admissionKey, { id: 'b'.repeat(32), data: snapshot(), updated_at: iso(1_000_000) })).body).toEqual({ code: 'admission-used' })
  })

  it('does not burn the admission on a quota refusal', async () => {
    const f = fixture({ failQuotaOnce: true })
    expect((await f.publish()).status).toBe(429)
    expect(f.rows.has(id)).toBe(false)
    // Тот же допуск ещё не расходован и создаёт сессию после снятия отказа.
    expect((await f.publish()).status).toBe(201)
  })

  it('does not burn the admission on a validation refusal', async () => {
    const f = fixture({ maxSnapshotBytes: 200 })
    expect((await f.publish(iso(1), { recipes: [{ id: 'x', title: 'y'.repeat(300) }] })).status).toBe(413)
    expect(f.rows.has(id)).toBe(false)
    expect((await f.publish()).status).toBe(201)
  })

  it('lets exactly one of two concurrent creates with the same admission win', async () => {
    const f = fixture()
    const body = (sessionId: string) => ({ id: sessionId, data: snapshot(), updated_at: iso(1_000_000) })
    const results = await Promise.all([
      f.api.publish(hostKey, admissionKey, body('c'.repeat(32))),
      f.api.publish(hostKey, admissionKey, body('d'.repeat(32))),
    ])
    expect(results.map(result => result.status).sort()).toEqual([201, 403])
    expect(results.find(result => result.status === 403)?.body).toEqual({ code: 'admission-used' })
  })

  it('allows an idempotent replay of the same session but not a foreign host or payload', async () => {
    const f = fixture()
    const body = (data: object = snapshot()) => ({ id, data, updated_at: iso(1_000_000) })
    expect((await f.api.publish(hostKey, admissionKey, body())).status).toBe(201)
    // Повтор после потерянного ответа — та же сессия, те же host-credentials и payload.
    expect((await f.api.publish(hostKey, admissionKey, body())).status).toBe(201)
    // Другой host-ключ той же сессии — общий конфликт без раскрытия.
    expect((await f.api.publish(otherQr, admissionKey, body())).status).toBe(409)
    // Тот же host, но изменённый payload — тот же общий конфликт.
    expect((await f.api.publish(hostKey, admissionKey, body({ recipes: [] }))).status).toBe(409)
    // Исходная сессия не изменилась.
    expect((await f.api.read(id, hostKey)).body).toMatchObject({ data: snapshot() })
  })
})

describe('pairing service: updates, revoke and equal-version protection', () => {
  it('requires the current updated_at for updates and advances only forward', async () => {
    const f = fixture()
    await f.publish(iso(1_000_000))
    const next = { data: snapshot({ recipes: [{ id: 'r2', updatedAt: 2 }] }), updated_at: iso(1_000_001) }
    expect((await f.api.update(id, hostKey, next, iso(1))).body).toEqual({ code: 'SYNC_CAS_CONFLICT' })
    expect((await f.api.update(id, hostKey, next, iso(1_000_000))).status).toBe(200)
    expect((await f.api.update(id, hostKey, next, iso(1_000_001))).body).toEqual({ code: 'SYNC_CAS_CONFLICT' })
    expect((await f.api.update(id, otherGuest, next, iso(1_000_001))).status).toBe(403)
    expect((await f.api.read(id, hostKey)).body).toMatchObject({ updatedAt: iso(1_000_001) })
  })

  it('lets the host revoke a guest and the guest revoke its own access idempotently', async () => {
    const f = fixture()
    await f.publish()
    await f.api.issueQr(id, hostKey, { qrKey })
    await f.api.claim(id, { qrKey, guestKey })

    // гость не может отозвать QR
    expect((await f.api.revoke(id, guestKey, { target: 'qr' })).status).toBe(403)
    // гость отзывает собственный доступ, повтор безопасен
    expect((await f.api.revoke(id, guestKey, { target: 'guest' })).status).toBe(200)
    expect((await f.api.revoke(id, guestKey, { target: 'guest' })).status).toBe(200)
    expect((await f.api.read(id, guestKey)).status).toBe(403)
    expect((await f.api.update(id, guestKey, { data: snapshot(), updated_at: iso(1_000_002) }, iso(1_000_000))).status).toBe(403)
    expect((await f.api.status(id, hostKey)).body).toMatchObject({ claimed: false, guestRevoked: true })

    // хост выдаёт новый QR — старый ключ гостя не воскресает
    await f.api.issueQr(id, hostKey, { qrKey: otherQr })
    expect((await f.api.read(id, guestKey)).status).toBe(403)
    expect((await f.api.claim(id, { qrKey: otherQr, guestKey: otherGuest })).status).toBe(200)
    expect((await f.api.read(id, otherGuest)).status).toBe(200)
    // Новый гость начинает с чистого маркера завершения.
    expect((await f.api.status(id, hostKey)).body).toMatchObject({ guestDone: false })

    // старый отозванный ключ не может управлять новой сессией
    expect((await f.api.revoke(id, guestKey, { target: 'guest' })).status).toBe(403)
    // хост отзывает нового гостя
    expect((await f.api.revoke(id, hostKey, { target: 'guest' })).status).toBe(200)
    expect((await f.api.revoke(id, hostKey, { target: 'guest' })).body).toEqual({ revoked: true })
    expect((await f.api.read(id, otherGuest)).status).toBe(403)
    expect((await f.api.read(id, hostKey)).status).toBe(200)
  })

  it('cancels an unused QR by host and never revives an already claimed session without revoke', async () => {
    const f = fixture()
    await f.publish()
    await f.api.issueQr(id, hostKey, { qrKey })
    expect((await f.api.revoke(id, hostKey, { target: 'qr' })).status).toBe(200)
    expect((await f.api.preview(id, { qrKey })).status).toBe(403)
    expect((await f.api.claim(id, { qrKey, guestKey })).status).toBe(403)

    await f.api.issueQr(id, hostKey, { qrKey: otherQr })
    await f.api.claim(id, { qrKey: otherQr, guestKey })
    expect((await f.api.issueQr(id, hostKey, { qrKey })).body).toEqual({ code: 'already-claimed' })
    expect((await f.api.issueQr(id, guestKey, { qrKey })).status).toBe(403)
  })
})

describe('pairing HTTP boundary', () => {
  const origin = 'https://brewmate.example'
  function httpFixture(options: { maxBody?: number; maxSnapshotBytes?: number; rateLimit?: number; now?: () => number } = {}) {
    const f = fixture(options)
    const http = pairingHttp({
      service: f.api, origin, trustProxyHeaders: true,
      ...(options.maxBody ? { maxBody: options.maxBody } : {}),
      ...(options.rateLimit ? { rateLimit: options.rateLimit } : {}),
      ...(options.now ? { now: options.now } : {}),
    })
    const call = (path: string, init: RequestInit & { headers?: Record<string, string> } = {}) =>
      http(new Request(origin + path, init))
    return { ...f, http, call }
  }

  it('refuses non-canonical origins and non-loopback http', () => {
    const f = fixture()
    for (const bad of ['http://brewmate.example', 'http://other.example', 'https://brewmate.example/', 'not-a-url']) {
      expect(() => pairingHttp({ service: f.api, origin: bad })).toThrow()
    }
    for (const good of ['https://other.example', 'http://localhost:4173', 'http://127.0.0.1:4173']) {
      expect(() => pairingHttp({ service: f.api, origin: good })).not.toThrow()
    }
  })

  it('enforces origin, content type, query ban, headers and body limits', async () => {
    const { call } = httpFixture({ maxSnapshotBytes: 600, maxBody: 512 })
    const publishBody = JSON.stringify({ id, data: snapshot(), updated_at: iso(1_000_000) })
    const publish = (headers: Record<string, string>, body = publishBody) => call('/api/pairing/sessions', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + hostKey, ...headers }, body,
    })

    expect((await publish({})).status).toBe(403)
    expect((await publish({ origin, 'content-type': 'text/plain' })).status).toBe(400)
    // Без заголовка допуска создание отклоняется до разбора тела.
    expect((await publish({ origin })).status).toBe(403)
    expect(await (await publish({ origin })).json()).toEqual({ code: 'admission-required' })
    expect((await publish({ origin, 'x-pairing-admission': admissionKey })).status).toBe(201)
    expect((await call('/api/pairing/sessions?x=1', {
      method: 'POST', headers: { origin, 'content-type': 'application/json', authorization: 'Bearer ' + hostKey,
        'x-pairing-admission': admissionKey }, body: publishBody,
    })).status).toBe(404)

    const previewUrl = `/api/pairing/sessions/${id}/qr`
    expect((await call(previewUrl, {
      method: 'POST', headers: { origin, 'content-type': 'application/json', authorization: 'Bearer ' + 'bad' }, body: '{}',
    })).status).toBe(403)
    expect((await call(previewUrl, {
      method: 'POST', headers: { origin, 'content-type': 'application/json', authorization: 'Bearer ' + hostKey },
      body: JSON.stringify({ qrKey }),
    })).status).toBe(200)

    // управляющие запросы ограничены 16 КиБ (в тесте maxBody меньше, чтобы не зависеть от размера)
    const hugeControl = JSON.stringify({ qrKey, pad: 'x'.repeat(17 * 1024) })
    const huge = await call(`/api/pairing/sessions/${id}/claim`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json', authorization: 'Bearer ' + hostKey }, body: hugeControl,
    })
    expect(huge.status).toBe(413)
    expect(await huge.json()).toEqual({ code: 'request-too-large' })

    const hugeSnapshot = await call(`/api/pairing/sessions/${id}`, {
      method: 'PATCH',
      headers: {
        origin, 'content-type': 'application/json', authorization: 'Bearer ' + hostKey,
        'x-pair-expected-updated-at': iso(1_000_000),
      },
      body: JSON.stringify({ data: { ...snapshot(), pad: 'y'.repeat(700) }, updated_at: iso(1_000_001) }),
    })
    expect(hugeSnapshot.status).toBe(413)
    expect(await hugeSnapshot.json()).toEqual({ code: 'snapshot-too-large' })
  })

  it('limits request frequency per client and reports retry-after', async () => {
    let time = 1_000
    const { call, api } = httpFixture({ rateLimit: 2, now: () => time })
    await api.publish(hostKey, admissionKey, { id, data: snapshot(), updated_at: iso(1_000_000) })
    const read = () => call(`/api/pairing/sessions/${id}`, {
      method: 'GET', headers: { authorization: 'Bearer ' + hostKey },
    })
    expect((await read()).status).toBe(200)
    expect((await read()).status).toBe(200)
    const limited = await read()
    expect(limited.status).toBe(429)
    expect(await limited.json()).toEqual({ code: 'rate-limited' })
    expect(limited.headers.get('retry-after')).toBe('60')
    time += 60_000
    expect((await read()).status).toBe(200)
  })

  it('shares the limit across session ids and keeps active client buckets when the map fills', async () => {
    const { call } = httpFixture({ rateLimit: 2, now: () => 1_000 })
    const read = (sessionId: string, headers: Record<string, string> = {}) => call(`/api/pairing/sessions/${sessionId}`, {
      method: 'GET', headers: { authorization: 'Bearer ' + hostKey, ...headers },
    })

    // Произвольные id сессий не создают отдельные корзины одному клиенту.
    expect((await read('1'.repeat(32))).status).toBe(404)
    expect((await read('2'.repeat(32))).status).toBe(404)
    expect((await read('3'.repeat(32))).status).toBe(429)

    // Разные адреса заполняют ограниченную карту, но активная корзина не вытесняется.
    const active = { 'x-forwarded-for': '203.0.113.7' }
    const churnIp = (index: number) => '10.' + [(index >> 16) & 255, (index >> 8) & 255, index & 255].join('.')
    expect((await read(id, active)).status).toBe(404)
    expect((await read(id, active)).status).toBe(404)
    for (let index = 0; index < 1100; index++) await read(id, { 'x-forwarded-for': churnIp(index) })
    expect((await read(id, active)).status).toBe(429)
    expect((await read(id, { 'x-forwarded-for': '198.51.100.9' })).status).toBe(429)
  })

  it('ignores client-supplied IP headers unless the proxy is trusted', async () => {
    const f = fixture()
    const http = pairingHttp({ service: f.api, origin, rateLimit: 1, now: () => 1_000 })
    const read = (ip: string) => http(new Request(origin + `/api/pairing/sessions/${id}`, {
      headers: { authorization: 'Bearer ' + hostKey, 'x-real-ip': ip, 'x-forwarded-for': ip },
    }))
    expect((await read('203.0.113.1')).status).toBe(404)
    expect((await read('203.0.113.2')).status).toBe(429)
  })

  it('bounds the done marker body and accepts it only from the claimed guest', async () => {
    const { call, api } = httpFixture()
    await api.publish(hostKey, admissionKey, { id, data: snapshot(), updated_at: iso(1_000_000) })
    await api.issueQr(id, hostKey, { qrKey })
    await api.claim(id, { qrKey, guestKey })
    const done = (key: string, body?: string) => call(`/api/pairing/sessions/${id}/done`, {
      method: 'POST',
      headers: { origin, authorization: 'Bearer ' + key, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body } : {}),
    })
    expect((await done(hostKey)).status).toBe(403)
    expect((await done(guestKey)).status).toBe(200)
    expect((await done(guestKey)).status).toBe(200)
    expect((await done(guestKey, JSON.stringify({ pad: 'x'.repeat(17 * 1024) }))).status).toBe(413)
    expect((await api.status(id, hostKey)).body).toMatchObject({ guestDone: true })
  })

  it('returns no-store/no-referrer, hides keys and never accepts credentials in the URL', async () => {
    const { call, api } = httpFixture()
    const response = await call('/api/pairing/sessions', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json', authorization: 'Bearer ' + hostKey, 'x-pairing-admission': admissionKey },
      body: JSON.stringify({ id, data: snapshot(), updated_at: iso(1_000_000) }),
    })
    expect(response.status).toBe(201)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('referrer-policy')).toBe('no-referrer')
    expect(JSON.stringify(await response.json())).not.toContain(hostKey)
    expect(await api.status(id, hostKey)).toMatchObject({
      status: 200, body: { counts: { recipes: 1, deleted: 1 } },
    })
    expect((await call(`/api/pairing/sessions/${id}`, { method: 'GET' })).status).toBe(403)
    expect((await call(`/api/pairing/sessions/${id}`, {
      method: 'DELETE', headers: { authorization: 'Bearer ' + hostKey },
    })).status).toBe(405)
  })
})
