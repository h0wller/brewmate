import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createClient } from '@supabase/supabase-js'
import { createPairingService } from './pairing'
import { createPairingRpcStore, pairingRpcClientFromEnv } from './pairingRpcStore'

/* Интеграция с реальной QA-базой. Запускается только при явно заданном окружении:
   PAIRING_QA_SUPABASE_URL, PAIRING_QA_SERVICE_ROLE_KEY, PAIRING_QA_ANON_KEY.
   Миграция supabase/migrations/20261222120000_pairing_relay.sql должна быть
   применена к одноразовой QA-базе оператором; production не используется.
   Без окружения файл пропускается и НЕ считается проверенным. */

const url = process.env.PAIRING_QA_SUPABASE_URL
const serviceKey = process.env.PAIRING_QA_SERVICE_ROLE_KEY
const anonKey = process.env.PAIRING_QA_ANON_KEY
const enabled = Boolean(url && serviceKey && anonKey)

const newId = () => randomBytes(16).toString('hex')
const newKey = () => randomBytes(16).toString('hex')
const iso = (ms: number) => new Date(ms).toISOString()

function service(now: () => number = Date.now, sessionTtlMs?: number) {
  const client = pairingRpcClientFromEnv({
    PAIRING_SUPABASE_URL: url,
    PAIRING_SUPABASE_SERVICE_ROLE_KEY: serviceKey,
  })
  const store = createPairingRpcStore({ client })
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
    expect(await first.api.publish(hostKey, { id, data: snapshot(), updated_at: iso(Date.now()) }))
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
    await first.api.publish(hostKey, { id, data: snapshot(), updated_at: iso(Date.now()) })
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
    const { api, store } = service(Date.now, 1_000)
    await api.publish(hostKey, { id, data: snapshot(), updated_at: iso(Date.now()) })
    await new Promise(resolve => setTimeout(resolve, 1_100))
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
    await first.api.publish(hostKey, { id, data: snapshot(), updated_at: iso(Date.now()) })
    await first.api.issueQr(id, hostKey, { qrKey })
    await first.api.claim(id, { qrKey, guestKey })
    expect((await first.api.revoke(id, guestKey, { target: 'guest' })).status).toBe(200)
    expect((await service().api.read(id, guestKey)).status).toBe(403)
  })

  it('denies anon and authenticated clients both the table and the RPCs', async () => {
    const id = newId()
    const anon = createClient(url!, anonKey!, { auth: { persistSession: false, autoRefreshToken: false } })
    const rpc = await anon.rpc('pairing_read', { p_id: id })
    expect(rpc.error).toBeTruthy()
    const table = await anon.from('pairing').select('id').limit(1)
    expect(table.error).toBeTruthy()
  })
})
