import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPairingService } from './pairing'
import type { PairingRecord } from './pairing'
import { pairingHttp } from './pairingHttp'
import { exchangePairJournal } from '../src/pairingSession'
import { applyLocalData } from '../src/sync/applyLocal'
import { emptyData } from '../src/sync/merge'
import type { AppData } from '../src/sync/merge'
import {
  countData, issueQrPair, loadPairGuestKey, loadPairHost, newPairKey, pairCountsFrom,
  pairInviteUrl, pairStatus, previewPair, claimPair, revokePair, savePairGuestKey, pairDone,
  savePairHost, PairRejectedError, PAIR_HOST_KEY, validPairToken,
} from '../src/sync/pairing'
import { DIAL_IN_PROFILES_KEY } from '../src/beans/dialInProfile'

let id = '1'.repeat(32)
const hostKey = '2'.repeat(32)
const admissionKey = '9'.repeat(32)
const qrKey = '3'.repeat(32)
const origin = 'http://127.0.0.1:4191'

class FakeStorage {
  map = new Map<string, string>()
  failKey: string | null = null
  failOnce = false
  getItem(key: string) { return this.map.get(key) ?? null }
  setItem(key: string, value: string) {
    if (this.failKey === key) {
      if (this.failOnce) this.failKey = null
      throw new Error('QuotaExceededError')
    }
    this.map.set(key, value)
  }
  removeItem(key: string) { this.map.delete(key) }
  install() {
    Object.defineProperty(globalThis, 'localStorage', { value: this, configurable: true, writable: true })
    return this
  }
  raw(key: string) { return this.map.get(key) ?? null }
  json<T>(key: string): T { return JSON.parse(this.raw(key) ?? 'null') as T }
}

const recipe = (id: string, title: string, updatedAt: number) => ({
  id, title, method: 'v60', doseG: 15, waterG: 250, tempC: 93,
  steps: [{ duration: 30, pourTo: 50 }], createdAt: 1, updatedAt,
})
const log = (id: string, title: string, updatedAt: number) => ({
  id, title, method: 'v60', doseG: 15, waterG: 250, tempC: 93, steps: [],
  startedAt: 1, durationS: 150, createdAt: 1, updatedAt,
})
const session = (id: string, title: string, updatedAt: number) => ({
  id, title, form: 'sca' as const, createdAt: 1, updatedAt, lots: [],
})
const appData = (patch: Partial<AppData> = {}): AppData => ({ ...emptyData(), ...patch })

function fixture(options: { qrTtlMs?: number; sessionTtlMs?: number } = {}) {
  let clock = Date.now()
  let drop: ((url: string, method: string, body: string) => boolean) | null = null
  const rows = new Map<string, { version: number; state: unknown }>()
  const service = createPairingService({
    store: {
      async read(key) { return structuredClone(rows.get(key) ?? null) },
      async create(key, state: PairingRecord, _admission: string) {
        if (rows.has(key)) return false
        rows.set(key, { version: 0, state: structuredClone(state) })
        return true
      },
      async replace(key, version, state) {
        if (rows.get(key)?.version !== version) return false
        rows.set(key, { version: version + 1, state: structuredClone(state) })
        return true
      },
    },
    now: () => clock,
    ...options,
  })
  const http = pairingHttp({ service, origin })
  // В браузере очередь журнала защищена Web Locks; в тесте исполняем операцию сразу.
  vi.stubGlobal('navigator', {
    locks: {
      request: async (name: string, _options: LockOptions, callback: LockGrantedCallback<unknown>) =>
        callback({ name, mode: 'exclusive' }),
    },
  })
  const requests: Array<{ url: string; method: string; body: string }> = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    const url = new URL(typeof input === 'string' ? input : input.toString(), origin).toString()
    const body = typeof init?.body === 'string' ? init.body : ''
    requests.push({ url, method, body })
    const headers = new Headers(init?.headers)
    if (method !== 'GET' && !headers.has('origin')) headers.set('origin', origin)
    const response = await http(new Request(url, {
      method, headers,
      ...(init?.body !== undefined ? { body: init.body } : {}),
      ...(init?.signal ? { signal: init.signal } : {}),
    }))
    if (drop?.(url, method, body)) { drop = null; throw new TypeError('Failed to fetch') }
    return response
  })
  return {
    rows, requests,
    setTime: (value: number) => { clock = value },
    advance: (ms: number) => { clock += ms },
    dropOnce: (rule: (url: string, method: string, body: string) => boolean) => { drop = rule },
  }
}

let storages: FakeStorage[] = []
function device(storage = new FakeStorage()) {
  storages.push(storage)
  return storage.install()
}

afterEach(() => {
  vi.unstubAllGlobals()
  storages = []
  id = '1'.repeat(32)
})

const noBeans = () => undefined

async function hostPublish(host: FakeStorage, data: AppData, key = hostKey, qr = qrKey) {
  host.install()
  applyLocalData(data)
  const result = await exchangePairJournal({ role: 'host', id, key, admission: admissionKey, allowCreate: true, assertBeansIdle: noBeans, onMerged: () => undefined })
  expect(result.apply).toBe(true)
  const expiresAt = await issueQrPair(id, key, qr)
  return { result, expiresAt }
}

async function guestClaimAndExchange(guest: FakeStorage, key: string, qr = qrKey) {
  guest.install()
  await claimPair(id, qr, key)
  return exchangePairJournal({ role: 'guest', id, key, assertBeansIdle: noBeans, onMerged: () => undefined })
}

describe('pairing client storage and URL helpers', () => {
  it('stores host/guest credentials, validates inputs and keeps tokens in the hash', () => {
    const s = device()
    expect(validPairToken('a'.repeat(32))).toBe(true)
    expect(validPairToken('A'.repeat(32))).toBe(false)
    expect(validPairToken('a'.repeat(31))).toBe(false)
    expect(newPairKey()).toMatch(/^[a-f0-9]{32}$/)

    expect(loadPairHost()).toBeNull()
    const host = { id, hostKey, qrKey, qrExpiresAt: 123, paired: true }
    expect(savePairHost(host)).toBe(true)
    expect(loadPairHost()).toEqual(host)
    // Reject incidental/legacy admission properties at the write boundary too.
    const widerHost = { ...host, admissionKey }
    expect(savePairHost(widerHost)).toBe(true)
    expect(s.map.get(PAIR_HOST_KEY)).not.toContain(admissionKey)
    expect(loadPairHost()).toEqual(host)
    s.map.set(PAIR_HOST_KEY, JSON.stringify({ id, hostKey, revoked: true }))
    expect(loadPairHost()).toEqual({ id, hostKey, revoked: true })
    s.map.set(PAIR_HOST_KEY, '{"id":"bad"}')
    expect(loadPairHost()).toBeNull()

    s.failKey = PAIR_HOST_KEY
    expect(savePairHost(null)).toBe(true) // removeItem не блокируется
  })

  it('stores guest keys per session and reports failed writes without inventing success', () => {
    const s = device()
    expect(loadPairGuestKey(id)).toBeNull()
    expect(savePairGuestKey(id, hostKey)).toBe(true)
    expect(loadPairGuestKey(id)).toBe(hostKey)
    expect(loadPairGuestKey('4'.repeat(32))).toBeNull()
    s.map.set('brewmate.pairing.guest.v1.' + id, JSON.stringify('not-a-key'))
    expect(loadPairGuestKey(id)).toBeNull()

    s.failKey = 'brewmate.pairing.guest.v1.' + id
    expect(savePairGuestKey(id, hostKey)).toBe(false)
    expect(savePairGuestKey(id, null)).toBe(true)
    expect(loadPairGuestKey(id)).toBeNull()
  })

  it('builds only https or loopback invite links and counts all shared sections', () => {
    expect(pairInviteUrl('https://brewmate.example', id, qrKey))
      .toBe(`https://brewmate.example/#/pair/${id}/${qrKey}`)
    expect(pairInviteUrl('http://127.0.0.1:4191', id, qrKey))
      .toBe(`http://127.0.0.1:4191/#/pair/${id}/${qrKey}`)
    expect(pairInviteUrl('http://localhost:4191', id, qrKey)).toContain('/#/pair/')
    expect(() => pairInviteUrl('http://192.168.1.5:4191', id, qrKey)).toThrow()
    expect(() => pairInviteUrl('https://brewmate.example', 'bad', qrKey)).toThrow()
    expect(() => pairInviteUrl('https://brewmate.example', id, 'bad')).toThrow()

    const counts = countData(appData({
      recipes: [recipe('r', 'A', 1)], logs: [log('l', 'B', 1)], deleted: { l: 2 },
    }))
    expect(counts).toMatchObject({ recipes: 1, logs: 1, deleted: 1, beans: 0, sessions: 0 })
    expect(pairCountsFrom(counts)).toEqual(counts)
    expect(pairCountsFrom({ recipes: -1, logs: 'x' })).toEqual({
      recipes: 0, beans: 0, logs: 0, sessions: 0, grindChecks: 0, dialInProfiles: 0, photoProfiles: 0, deleted: 0,
    })
  })
})

describe('one-time QR exchange across two devices', () => {
  it('only a host with explicit create authorization and valid admission can create a missing session', async () => {
    const server = fixture()
    device()
    applyLocalData(appData({ recipes: [recipe('h', 'Host', 10)] }))
    const args = { id, key: hostKey, assertBeansIdle: noBeans, onMerged: () => undefined }
    for (const attempt of [
      { role: 'host' as const, admission: admissionKey },
      { role: 'host' as const, allowCreate: true },
      { role: 'host' as const, allowCreate: true, admission: 'invalid' },
      { role: 'guest' as const, allowCreate: true, admission: admissionKey },
    ]) {
      await expect(exchangePairJournal({ ...args, ...attempt })).rejects.toThrow()
      expect(server.rows.size).toBe(0)
    }
    expect(server.requests.filter(r => r.method === 'POST')).toHaveLength(0)
    expect((await exchangePairJournal({ ...args, role: 'host', allowCreate: true, admission: admissionKey })).apply).toBe(true)
    expect(server.requests.filter(r => r.method === 'POST')).toHaveLength(1)
    expect(server.rows.size).toBe(1)
  })

  it('publishes before QR, previews only counts, merges two journals and applies deletions', async () => {
    const server = fixture()
    const host = device(new FakeStorage())
    const hostData = appData({
      recipes: [recipe('shared', 'Old', 10), recipe('host-only', 'Host', 10)],
      logs: [log('keep', 'Host brew', 10)],
      sessions: [session('s-host', 'Host cupping', 10)],
      deleted: { 'gone-log': 500 },
    })
    const { result: published } = await hostPublish(host, hostData)
    expect(countData(published.merged ?? published.snapshot)).toMatchObject({ recipes: 2, logs: 1, sessions: 1, deleted: 1 })
    expect(server.rows.has(id)).toBe(true)

    // до подтверждения сервер отдаёт только состав; сам снимок в ответе preview отсутствует
    const counts = await previewPair(id, qrKey)
    expect(counts).toMatchObject({ recipes: 2, logs: 1, sessions: 1, deleted: 1 })
    const previewRequest = server.requests.find(request => request.url.endsWith('/preview'))
    expect(previewRequest).toBeDefined()
    expect(previewRequest!.body).not.toContain('Host brew')
    const storedSnapshot = JSON.stringify(server.rows.get(id)?.state)
    for (const secret of [hostKey, qrKey]) expect(storedSnapshot).not.toContain(secret)
    for (const request of server.requests) expect(request.url).not.toContain(qrKey)

    const guest = device(new FakeStorage())
    guest.install()
    applyLocalData(appData({
      recipes: [recipe('guest-only', 'Guest', 10), recipe('shared', 'Guest update', 20)],
      logs: [log('gone-log', 'Deleted on host', 100), log('guest-log', 'Guest brew', 10)],
      deleted: {},
    }))
    const guestKey = '5'.repeat(32)
    const exchanged = await guestClaimAndExchange(guest, guestKey)
    expect(exchanged.apply).toBe(true)
    const merged = exchanged.merged!
    expect(merged.recipes.map(r => [r.id, r.title]).sort()).toEqual([
      ['guest-only', 'Guest'], ['host-only', 'Host'], ['shared', 'Guest update'],
    ])
    expect(merged.logs.map(l => l.id).sort()).toEqual(['guest-log', 'keep'])
    expect(merged.sessions.map(s => s.id)).toEqual(['s-host'])
    expect(merged.deleted).toEqual({ 'gone-log': 500 })
    // гостевая запись 'gone-log' удалена меткой хоста и на устройстве
    expect(JSON.parse(guest.raw('brewmate.logs.v1') ?? '[]')).toHaveLength(2)
    expect(JSON.parse(guest.raw('brewmate.deleted.v1') ?? '{}')).toEqual({ 'gone-log': 500 })

    // старое устройство возвращается позже и забирает записи гостя
    host.install()
    expect(await pairStatus(id, hostKey)).toMatchObject({ claimed: true, guestDone: false })
    await pairDone(id, guestKey)
    await expect(pairDone(id, guestKey)).resolves.toBeUndefined() // повтор после потери ответа
    await expect(pairDone(id, hostKey)).rejects.toMatchObject({ status: 403 })
    const status = await pairStatus(id, hostKey)
    expect(status).toMatchObject({ claimed: true, guestDone: true, hasQr: false, counts: { recipes: 3, logs: 2, deleted: 1 } })
    const later = await exchangePairJournal({ role: 'host', id, key: hostKey, admission: admissionKey, assertBeansIdle: noBeans, onMerged: () => undefined })
    expect(later.apply).toBe(true)
    expect(later.merged!.recipes.map(r => r.id).sort()).toEqual(['guest-only', 'host-only', 'shared'])
    expect(later.merged!.logs.map(l => l.id).sort()).toEqual(['guest-log', 'keep'])
    expect(host.json<{ id: string }[]>('brewmate.recipes.v1').map(r => r.id).sort()).toEqual(['guest-only', 'host-only', 'shared'])
  })

  it('recovers from lost publish and claim responses, and keeps the same guest retry idempotent', async () => {
    const server = fixture()
    const host = device(new FakeStorage())
    host.install()
    applyLocalData(appData({ recipes: [recipe('h1', 'Host', 10)] }))
    server.dropOnce((url, method) => method === 'POST' && url.endsWith('/api/pairing/sessions'))
    await expect(exchangePairJournal({ role: 'host', id, key: hostKey, admission: admissionKey, allowCreate: true, assertBeansIdle: noBeans, onMerged: () => undefined }))
      .rejects.toThrow(/Нет связи с сервером/)
    expect(server.rows.has(id)).toBe(true) // сервер уже создал строку, ответ потерян

    const retried = await exchangePairJournal({ role: 'host', id, key: hostKey, assertBeansIdle: noBeans, onMerged: () => undefined })
    expect(retried.apply).toBe(true)
    const expiresAt = await issueQrPair(id, hostKey, qrKey)
    expect(Number.isFinite(expiresAt)).toBe(true)
    // повторная выдача того же QR идемпотентна
    expect(await issueQrPair(id, hostKey, qrKey)).toBe(expiresAt)
    expect(server.rows.size).toBe(1)
    expect(server.requests.filter(r => r.method === 'POST' && r.url.endsWith('/api/pairing/sessions'))).toHaveLength(1)

    const guest = device(new FakeStorage())
    guest.install()
    applyLocalData(appData({ recipes: [recipe('g1', 'Guest', 10)] }))
    const guestKey = '6'.repeat(32)
    // ключ гостя сохраняется до claim
    expect(savePairGuestKey(id, guestKey)).toBe(true)
    server.dropOnce((url, method) => method === 'POST' && url.endsWith('/claim'))
    await expect(claimPair(id, qrKey, guestKey)).rejects.toThrow(/Нет связи с сервером/)
    expect(loadPairGuestKey(id)).toBe(guestKey)
    // повтор с тем же ключом проходит, хотя QR уже израсходован
    await expect(claimPair(id, qrKey, guestKey)).resolves.toBeUndefined()
    await expect(claimPair(id, qrKey, '7'.repeat(32))).rejects.toMatchObject({ status: 409, code: 'qr-used' })
    const exchanged = await exchangePairJournal({ role: 'guest', id, key: guestKey, assertBeansIdle: noBeans, onMerged: () => undefined })
    expect(exchanged.apply).toBe(true)
    expect(exchanged.merged!.recipes.map(r => r.id).sort()).toEqual(['g1', 'h1'])
  })

  it('blocks equal updatedAt conflicts instead of silently diverging between devices', async () => {
    const server = fixture()
    const host = device(new FakeStorage())
    await hostPublish(host, appData({ recipes: [recipe('same', 'Host version', 100)] }))

    const guest = device(new FakeStorage())
    guest.install()
    applyLocalData(appData({ recipes: [recipe('same', 'Guest version', 100)] }))
    const afterLocal = guest.raw('brewmate.recipes.v1')
    const beforeServer = JSON.stringify(server.rows.get(id)?.state)

    await expect(guestClaimAndExchange(guest, '8'.repeat(32))).rejects.toThrow(/Конфликт обмена/)
    expect(guest.raw('brewmate.recipes.v1')).toBe(afterLocal)
    expect(JSON.parse(afterLocal!)[0].title).toBe('Guest version')
    const afterState = server.rows.get(id)?.state as { snapshot: unknown } | undefined
    expect(afterState).toBeDefined()
    expect(JSON.stringify(afterState!.snapshot))
      .toBe(JSON.stringify((JSON.parse(beforeServer) as { snapshot: unknown }).snapshot))
  })

  it('does not report success when local write fails partially, then converges on retry', async () => {
    fixture()
    const host = device(new FakeStorage())
    const hostData = appData({
      recipes: [recipe('host-r', 'Host', 10)],
      sessions: [session('host-s', 'Host cupping', 10)],
      logs: [log('host-l', 'Host log', 10)],
    })
    await hostPublish(host, hostData)
    // персонализируем hostData для проверки, что сервер принял объединение
    const guest = device(new FakeStorage())
    guest.install()
    applyLocalData(appData({ recipes: [recipe('guest-r', 'Guest', 10)] }))
    const guestKey = '9'.repeat(32)
    guest.failKey = DIAL_IN_PROFILES_KEY
    guest.failOnce = true

    await claimPair(id, qrKey, guestKey)
    const failed = await exchangePairJournal({ role: 'guest', id, key: guestKey, assertBeansIdle: noBeans, onMerged: () => undefined })
    expect(failed.apply).toBe(false)
    expect(failed.failed).toContain('dial-in профили')
    expect(failed.merged).toBeNull()

    // повтор после сбоя не теряет записи и не плодит дубли
    const retried = await exchangePairJournal({ role: 'guest', id, key: guestKey, assertBeansIdle: noBeans, onMerged: () => undefined })
    expect(retried.apply).toBe(true)
    expect(retried.failed).toEqual([])
    const recipes = JSON.parse(guest.raw('brewmate.recipes.v1') ?? '[]') as Array<{ id: string }>
    expect(recipes.map(r => r.id).sort()).toEqual(['guest-r', 'host-r'])
    expect(new Set(recipes.map(r => r.id)).size).toBe(2)
    expect((JSON.parse(guest.raw('brewmate.cupping.v1') ?? '[]') as Array<{ id: string }>).map(s => s.id)).toEqual(['host-s'])
    expect((JSON.parse(guest.raw('brewmate.logs.v1') ?? '[]') as Array<{ id: string }>).map(l => l.id).sort()).toEqual(['host-l'])
  })

  it('stops retrying when the host revokes the guest or the guest revokes its own access', async () => {
    fixture()
    const host = device(new FakeStorage())
    await hostPublish(host, appData({ recipes: [recipe('h', 'Host', 10)] }))
    const guest = device(new FakeStorage())
    guest.install()
    applyLocalData(appData({ recipes: [recipe('g', 'Guest', 10)] }))
    const guestKey = 'a'.repeat(32)
    const first = await guestClaimAndExchange(guest, guestKey)
    expect(first.apply).toBe(true)

    host.install()
    await revokePair(id, hostKey, 'guest')
    await expect(pairStatus(id, hostKey)).resolves.toMatchObject({ claimed: false, guestRevoked: true })
    guest.install()
    const before = guest.raw('brewmate.recipes.v1')
    await expect(exchangePairJournal({ role: 'guest', id, key: guestKey, assertBeansIdle: noBeans, onMerged: () => undefined }))
      .rejects.toMatchObject({ status: 403, code: 'key-rejected' })
    expect(guest.raw('brewmate.recipes.v1')).toBe(before)

    // новая сессия: гость сам отзывает свой доступ
    id = 'f'.repeat(32)
    const host2 = device(new FakeStorage())
    const qr2 = 'b'.repeat(32)
    await hostPublish(host2, appData({ recipes: [recipe('h2', 'Host 2', 10)] }), 'c'.repeat(32), qr2)
    const guest2 = device(new FakeStorage())
    guest2.install()
    applyLocalData(appData({ recipes: [recipe('g2', 'Guest 2', 10)] }))
    const guestKey2 = 'd'.repeat(32)
    await claimPair(id, qr2, guestKey2)
    await revokePair(id, guestKey2, 'guest')
    // отзыв удаляет QR: повтор по нему уже невозможен
    await expect(claimPair(id, qr2, guestKey2)).rejects.toMatchObject({ status: 403, code: 'qr-rejected' })
    await expect(previewPair(id, qr2)).rejects.toMatchObject({ status: 403, code: 'qr-rejected' })
    await expect(pairStatus(id, 'c'.repeat(32))).resolves.toMatchObject({ claimed: false, guestRevoked: true })
  })

  it('rejects expired QR and expired session', async () => {
    const server = fixture({ qrTtlMs: 1_000, sessionTtlMs: 10_000 })
    const host = device(new FakeStorage())
    await hostPublish(host, appData({ recipes: [recipe('h', 'Host', 10)] }))
    const guest = device(new FakeStorage())
    guest.install()
    applyLocalData(appData({ recipes: [recipe('g', 'Guest', 10)] }))
    server.advance(1_001)
    await expect(previewPair(id, qrKey)).rejects.toMatchObject({ status: 410, code: 'qr-expired' })
    await expect(claimPair(id, qrKey, 'e'.repeat(32))).rejects.toMatchObject({ status: 410, code: 'qr-expired' })
    await expect(pairStatus(id, hostKey)).resolves.toMatchObject({ hasQr: false, qrExpiresAt: null })
    server.advance(10_000)
    await expect(exchangePairJournal({ role: 'host', id, key: hostKey, admission: admissionKey, assertBeansIdle: noBeans, onMerged: () => undefined }))
      .rejects.toBeInstanceOf(PairRejectedError)
  })
})
