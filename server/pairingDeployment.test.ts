import { describe, expect, it } from 'vitest'
import { pairingDeployment } from './pairingDeployment'
import type { PairingRpcClient } from './pairingRpcStore'

const origin = 'https://brewmate.example'
const dbUrl = 'https://' + 'a'.repeat(20) + '.supabase.co'
const hostKey = 'b'.repeat(32)
const qrKey = 'c'.repeat(32)
const guestKey = 'd'.repeat(32)
const sessionId = 'e'.repeat(32)
const snapshot = {
  recipes: [], sessions: [], beans: [], logs: [], grindChecks: [], dialInProfiles: [], photoProfiles: [], deleted: {},
}
const rpcToken = 'test-only-rpc-token-0123456789abcdef'
const env = {
  PAIRING_ENABLED: '1', VERCEL_ENV: 'production', PAIRING_APP_ORIGIN: origin,
  PAIRING_DB_URL: dbUrl, PAIRING_PUBLISHABLE_KEY: 'sb_publishable_TEST_ONLY', PAIRING_RPC_TOKEN: rpcToken,
}

function memoryClient() {
  const rows = new Map<string, { version: number; state: Record<string, unknown> }>()
  let sweeps = 0
  let calls = 0
  const client: PairingRpcClient = {
    async rpc(name, args) {
      calls += 1
      if (args.p_token !== rpcToken) throw new Error('RPC called without the server token: ' + name)
      const id = String(args.p_id)
      if (name === 'bm_pairing_v1_read') {
        const row = rows.get(id)
        return { data: row ? [{ version: row.version, state: row.state }] : [], error: null }
      }
      if (name === 'bm_pairing_v1_create') {
        if (rows.has(id)) return { data: false, error: null }
        rows.set(id, { version: 0, state: args.p_state as Record<string, unknown> })
        return { data: true, error: null }
      }
      if (name === 'bm_pairing_v1_replace') {
        const row = rows.get(id)
        if (!row || row.version !== args.p_version) return { data: false, error: null }
        rows.set(id, { version: row.version + 1, state: args.p_state as Record<string, unknown> })
        return { data: true, error: null }
      }
      if (name === 'bm_pairing_v1_sweep') { sweeps += 1; return { data: 0, error: null } }
      return { data: null, error: { message: 'unknown rpc ' + name } }
    },
  }
  return { client, rows, sweeps: () => sweeps, calls: () => calls }
}

const json = (body: unknown) => JSON.stringify(body)
const call = (path: string, init: RequestInit & { headers?: Record<string, string> } = {}) =>
  new Request(origin + path, init)
const admissionKey = '1'.repeat(32)
const publish = (handler: ReturnType<typeof pairingDeployment>, id = sessionId) => handler(call('/api/pairing/sessions', {
  method: 'POST',
  headers: { origin, 'content-type': 'application/json', authorization: 'Bearer ' + hostKey, 'x-pairing-admission': admissionKey },
  body: json({ id, data: snapshot, updated_at: new Date().toISOString() }),
}))

describe('pairing deployment endpoint', () => {
  it('is disabled by default and fails closed on bad configuration', async () => {
    for (const bad of [
      {},
      { ...env, PAIRING_ENABLED: '0' },
      { ...env, VERCEL_ENV: 'development' },
      { ...env, PAIRING_APP_ORIGIN: 'http://brewmate.example' },
      { ...env, PAIRING_DB_URL: 'https://other.example' },
      { ...env, VITE_SUPABASE_URL: dbUrl },
      { ...env, PAIRING_DB_URL: 'https://atdesokgnkobwwbkmthi.supabase.co' },
      { ...env, PAIRING_RPC_TOKEN: undefined },
      { ...env, PAIRING_PUBLISHABLE_KEY: 'service-role-key-is-not-allowed' },
    ]) {
      const memory = memoryClient()
      const handler = pairingDeployment(bad as NodeJS.ProcessEnv, { client: memory.client })
      const response = await handler(call('/api/pairing/sessions'))
      expect(response.status).toBe(503)
      expect(await response.json()).toEqual({ enabled: false })
      expect(memory.rows.size).toBe(0)
      expect(memory.calls()).toBe(0)
    }
  })

  it('fails closed for a foreign origin or an unrelated path', async () => {
    const memory = memoryClient()
    const handler = pairingDeployment(env, { client: memory.client })
    expect((await handler(new Request('https://other.example/api/pairing/sessions'))).status).toBe(503)
    expect((await handler(call('/api/other'))).status).toBe(503)
    expect(memory.calls()).toBe(0)
  })

  it('keeps the Vercel 4.5 MB body limit even when the environment asks for more', async () => {
    const memory = memoryClient()
    const handler = pairingDeployment({ ...env, PAIRING_MAX_BODY: String(64 * 1024 * 1024) }, { client: memory.client })
    const oversized = await handler(call('/api/pairing/sessions', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json', authorization: 'Bearer ' + hostKey },
      body: json({
        id: sessionId,
        data: { ...snapshot, big: 'y'.repeat(4 * 1024 * 1024) },
        updated_at: new Date().toISOString(),
      }),
    }))
    expect(oversized.status).toBe(413)
    expect(memory.rows.size).toBe(0)
  })

  it('serves the one-time QR protocol through the existing RPC adapter', async () => {
    const memory = memoryClient()
    const handler = pairingDeployment(env, { client: memory.client })
    expect((await publish(handler)).status).toBe(201)

    const host = { authorization: 'Bearer ' + hostKey }
    const qr = await handler(call(`/api/pairing/sessions/${sessionId}/qr`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json', ...host }, body: json({ qrKey }),
    }))
    expect(qr.status).toBe(200)
    expect(await qr.json()).toHaveProperty('expiresAt')

    const preview = await handler(call(`/api/pairing/sessions/${sessionId}/preview`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: json({ qrKey }),
    }))
    const previewBody = await preview.text()
    expect(JSON.parse(previewBody)).toMatchObject({ counts: { recipes: 0, deleted: 0 } })
    expect(previewBody).not.toContain('"data"')

    const claim = await handler(call(`/api/pairing/sessions/${sessionId}/claim`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: json({ qrKey, guestKey }),
    }))
    expect(claim.status).toBe(200)
    const read = await handler(call(`/api/pairing/sessions/${sessionId}`, { headers: { authorization: 'Bearer ' + guestKey } }))
    expect(read.status).toBe(200)
    expect(await read.json()).toMatchObject({ updatedAt: expect.any(String) })
  })

  it('normalizes the Vercel rewrite path and rejects anything else', async () => {
    const memory = memoryClient()
    const handler = pairingDeployment(env, { client: memory.client })
    await publish(handler)
    // POST с телом через rewrite: method, заголовки и тело должны сохраниться.
    const rewriteId = 'f'.repeat(32)
    const rewriteBody = { id: rewriteId, data: snapshot, updated_at: new Date().toISOString() }
    const rewritePublish = await handler(call('/api/pairing?path=/sessions', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json', authorization: 'Bearer ' + hostKey, 'x-pairing-admission': admissionKey },
      body: json(rewriteBody),
    }))
    expect(rewritePublish.status).toBe(201)
    expect(memory.rows.has(rewriteId)).toBe(true)
    // Vercel может сохранить публичный путь rewrite вместе с query destination.
    const publicRewriteId = '1'.repeat(32)
    const publicRewrite = await handler(call('/api/pairing/sessions?path=/sessions', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json', authorization: 'Bearer ' + hostKey, 'x-pairing-admission': admissionKey },
      body: json({ ...rewriteBody, id: publicRewriteId }),
    }))
    expect(publicRewrite.status).toBe(201)
    expect(memory.rows.has(publicRewriteId)).toBe(true)
    const foreignPath = await handler(call('/api/pairing/other?path=/sessions', {
      headers: { authorization: 'Bearer ' + hostKey },
    }))
    expect(foreignPath.status).toBe(503)
    const rewritten = await handler(call(`/api/pairing?path=/sessions/${sessionId}`, {
      headers: { authorization: 'Bearer ' + hostKey },
    }))
    expect(rewritten.status).toBe(200)
    for (const path of ['/other', '/sessions/not-a-session', '/sessions/' + sessionId + '/unknown']) {
      const response = await handler(call('/api/pairing?path=' + encodeURIComponent(path), {
        headers: { authorization: 'Bearer ' + hostKey },
      }))
      expect(response.status).toBe(503)
    }
    expect((await handler(call('/api/pairing/other', { headers: { authorization: 'Bearer ' + hostKey } }))).status).toBe(404)
  })

  it('sweeps lazily at most once per interval and applies the configured rate limit', async () => {
    let time = 1_000_000
    const memory = memoryClient()
    const handler = pairingDeployment({ ...env, PAIRING_RATE_LIMIT: '3' }, { client: memory.client, now: () => time })
    await publish(handler)
    await publish(handler)
    expect(memory.sweeps()).toBe(1)
    time += 10 * 60_000
    await publish(handler)
    expect(memory.sweeps()).toBe(2)

    const read = () => handler(call(`/api/pairing/sessions/${sessionId}`, { headers: { authorization: 'Bearer ' + hostKey } }))
    expect((await read()).status).toBe(200)
    expect((await read()).status).toBe(200)
    const limited = await read()
    expect(limited.status).toBe(429)
    expect(limited.headers.get('retry-after')).toBe('60')
  })
})
