import { createHash, randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createClient } from '@supabase/supabase-js'
import { createPairingService } from './pairing'
import type { PairingRecord } from './pairing'
import { createPairingRpcStore } from './pairingRpcStore'
import type { PairingRpcClient, PairingRpcResult } from './pairingRpcStore'

/* Интеграция с реальной QA-базой. Запускается только при явно заданном окружении:
   PAIRING_QA_SUPABASE_URL, PAIRING_QA_ANON_KEY, PAIRING_QA_AUTHENTICATED_KEY,
   PAIRING_QA_RPC_TOKEN.
   QA-SQL qa/pairing/pairing_relay.sql должен быть применён к одноразовой
   QA-базе оператором; production не используется.
   Без окружения файл пропускается и НЕ считается проверенным. */

const url = process.env.PAIRING_QA_SUPABASE_URL
const anonKey = process.env.PAIRING_QA_ANON_KEY
const authenticatedKey = process.env.PAIRING_QA_AUTHENTICATED_KEY
const rpcToken = process.env.PAIRING_QA_RPC_TOKEN
const enabled = Boolean(url && anonKey && authenticatedKey && rpcToken)

/* Допуски сеются в QA-базу вне теста (test-host.sh) как 32 hex-символа;
   каждый publish расходует свой. */
let admissionCounter = 6
const nextAdmission = () => (++admissionCounter).toString(16).padStart(32, '0')

const newId = () => randomBytes(16).toString('hex')
const newKey = () => randomBytes(16).toString('hex')
const iso = (ms: number) => new Date(ms).toISOString()

/* PostgREST стенда обслуживает корень, supabase-js добавляет /rest/v1.
   Прокси снимает префикс, как supabase/tests/integration/sync_cas_supabase_client.mjs. */
const proxyFetch: typeof fetch = (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
  const target = new URL(url.origin)
  target.pathname = url.pathname.replace(/^\/rest\/v1/, '') || '/'
  target.search = url.search
  return fetch(target, init)
}

const clientOptions = () => ({
  global: { fetch: proxyFetch },
  auth: { persistSession: false, autoRefreshToken: false },
})
const rpcClient = (key: string): PairingRpcClient => {
  const sb = createClient(url!, key, clientOptions())
  return { rpc: (name, args) => sb.rpc(name, args) as PromiseLike<PairingRpcResult> }
}

function service(now: () => number = Date.now, sessionTtlMs?: number) {
  // Минимальные права: anon-ключ + серверный RPC-токен, без service_role.
  const store = createPairingRpcStore({ client: rpcClient(anonKey!), prefix: 'bm_pairing_v1_', token: rpcToken })
  return { api: createPairingService({ store, now, ...(sessionTtlMs ? { sessionTtlMs } : {}) }), store }
}

const snapshot = (extra: Record<string, unknown> = {}) => ({
  recipes: [{ id: 'r1', title: 'V60', updatedAt: 1 }],
  sessions: [], beans: [], logs: [], grindChecks: [], dialInProfiles: [], photoProfiles: [],
  deleted: { old: 2 },
  ...extra,
})

describe.skipIf(!enabled)('pairing RPC store on a migrated QA database', () => {
  it('survives a restart and keeps deletion markers', async () => {
    const id = newId()
    const hostKey = newKey()
    const first = service()
    expect(await first.api.publish(hostKey, nextAdmission(), { id, data: snapshot(), updated_at: iso(Date.now()) }))
      .toEqual({ status: 201, body: { id } })
    const restarted = service()
    expect(await restarted.api.read(id, hostKey)).toMatchObject({
      status: 200, body: { data: snapshot(), updatedAt: expect.any(String) },
    })
  })

  it('serializes two simultaneous claims from independent services', async () => {
    const id = newId()
    const hostKey = newKey()
    const qrKey = newKey()
    const guestA = newKey()
    const guestB = newKey()
    const first = service()
    await first.api.publish(hostKey, nextAdmission(), { id, data: snapshot(), updated_at: iso(Date.now()) })
    await first.api.issueQr(id, hostKey, { qrKey })
    const second = service()
    const results = await Promise.all([
      first.api.claim(id, { qrKey, guestKey: guestA }),
      second.api.claim(id, { qrKey, guestKey: guestB }),
    ])
    expect(results.map(result => result.status).sort()).toEqual([200, 409])
  })

  it('expires by TTL and removes the row on sweep', async () => {
    const id = newId()
    const hostKey = newKey()
    const { api, store } = service()
    const now = Date.now()
    // Детерминированно: строка уже истекла, без ожидания и гонки часов процесса и БД.
    const expired: PairingRecord = {
      kind: 'brewmate-pairing-v1',
      hostDigest: createHash('sha256').update('host:' + id + ':' + hostKey).digest('hex'),
      snapshot: snapshot(),
      updatedAt: iso(now - 2_000),
      createdAt: now - 3_000,
      expiresAt: now - 1_000,
    }
    await store.create(id, expired, nextAdmission())
    expect((await api.read(id, hostKey)).status).toBe(410)
    expect(await store.sweep()).toBeGreaterThanOrEqual(1)
    expect((await api.read(id, hostKey)).status).toBe(404)
  })

  it('persists revocation across services', async () => {
    const id = newId()
    const hostKey = newKey()
    const qrKey = newKey()
    const guestKey = newKey()
    const first = service()
    await first.api.publish(hostKey, nextAdmission(), { id, data: snapshot(), updated_at: iso(Date.now()) })
    await first.api.issueQr(id, hostKey, { qrKey })
    await first.api.claim(id, { qrKey, guestKey })
    expect((await first.api.revoke(id, guestKey, { target: 'guest' })).status).toBe(200)
    expect((await service().api.read(id, guestKey)).status).toBe(403)
  })

  it('allows only anon with the server token and denies authenticated or a missing token', async () => {
    const id = newId()
    const hostKey = newKey()
    const now = Date.now()
    // Контроль: тот же URL и прокси реально работают для anon + токена.
    const { store } = service()
    await store.create(id, {
      kind: 'brewmate-pairing-v1',
      hostDigest: createHash('sha256').update('host:' + id + ':' + hostKey).digest('hex'),
      snapshot: snapshot(),
      updatedAt: iso(now), createdAt: now, expiresAt: now + 60_000,
    }, nextAdmission())
    expect((await store.read(id))?.state).toBeTruthy()

    const denied = (error: { code?: string; message: string } | null, message = /pairing access denied/i) => {
      // Именно отказ прав (42501), а не неверный URL/сеть.
      expect(error).toBeTruthy()
      expect(error?.code).toBe('42501')
      expect(error?.message).toMatch(message)
    }
    const anon = createClient(url!, anonKey!, clientOptions())
    // p_token:null проходит сопоставление сигнатуры и доходит до проверки токена;
    // без аргумента PostgREST вернул бы PGRST202 (функция не найдена), это не отказ прав.
    denied((await anon.rpc('bm_pairing_v1_read', { p_token: null, p_id: id })).error)
    denied((await anon.rpc('bm_pairing_v1_read', { p_token: 'wrong-token', p_id: id })).error)
    // Положительный контроль по тому же RPC: правильный токен действительно читает.
    const allowed = await anon.rpc('bm_pairing_v1_read', { p_token: rpcToken, p_id: id })
    expect(allowed.error).toBeNull()
    expect(allowed.data).toEqual([expect.objectContaining({ version: 0, state: expect.objectContaining({ kind: 'brewmate-pairing-v1' }) })])
    // Authenticated не имеет EXECUTE даже с верным токеном: отказ прав 42501.
    const authenticated = createClient(url!, authenticatedKey!, clientOptions())
    // У роли нет EXECUTE: сообщение именно об отказе прав на функцию.
    const noExecute = /permission denied for function/i
    denied((await authenticated.rpc('bm_pairing_v1_read', { p_token: rpcToken, p_id: id })).error, noExecute)
    denied((await authenticated.rpc('bm_pairing_v1_create', { p_token: rpcToken, p_admission: nextAdmission(), p_id: newId(), p_state: {
      kind: 'brewmate-pairing-v1', snapshot: {}, expiresAt: now + 60_000,
    } })).error, noExecute)
    // Прямой доступ к хранилищу запрещён.
    const table = await anon.schema('bm_pairing_v1').from('sessions').select('id').limit(1)
    expect(table.error).toBeTruthy()
  })

  it('enforces the single-use admission through the RPC adapter', async () => {
    const id = newId()
    const hostKey = newKey()
    const admission = nextAdmission()
    const { api } = service()
    const body = { id, data: snapshot(), updated_at: iso(Date.now()) }
    expect(await api.publish(hostKey, admission, body)).toEqual({ status: 201, body: { id } })
    // Идемпотентный повтор той же сессии с теми же host-credentials и payload.
    expect(await api.publish(hostKey, admission, body)).toEqual({ status: 201, body: { id } })
    // Тот же допуск не принимает другую сессию.
    expect(await api.publish(hostKey, admission, { ...body, id: newId() })).toEqual({ status: 403, body: { code: 'admission-used' } })
    // Неведомый допуск отклоняется.
    expect(await api.publish(hostKey, 'f'.repeat(32), { ...body, id: newId() })).toEqual({ status: 403, body: { code: 'admission-required' } })
    // Чужой host той же сессии — общий конфликт без раскрытия.
    expect((await api.publish(newKey(), admission, body)).status).toBe(409)
  })
})
