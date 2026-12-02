import assert from 'node:assert/strict'
import { createClient } from '@supabase/supabase-js'
import { createHmac } from 'node:crypto'

const baseUrl = process.env.POSTGREST_URL ?? 'http://127.0.0.1:3000'
const jwtSecret = process.env.PGRST_JWT_SECRET ?? 'ci-only-postgrest-jwt-secret-long-enough-1234567890'
const syncCode = 'QA-SYNTHETIC-SBJS'

function signedJwt(role) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const head = encode({ alg: 'HS256', typ: 'JWT' })
  const payload = encode({ role, aud: role, exp: Math.floor(Date.now() / 1000) + 3600 })
  const input = head + '.' + payload
  const signature = createHmac('sha256', jwtSecret).update(input).digest('base64url')
  return input + '.' + signature
}

const anonKey = signedJwt('anon')

/* supabase-js expects a Supabase REST root; our disposable PostgREST serves
   from the root, so proxy /rest/v1/* to it. */
const proxyFetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input.url)
  const path = url.pathname.replace(/^\/rest\/v1/, '') || '/'
  const target = new URL(baseUrl)
  target.pathname = path
  target.search = url.search
  return fetch(target, init)
}

const sb = createClient(baseUrl, anonKey, {
  global: {
    headers: { 'x-sync-code': syncCode },
    fetch: proxyFetch,
  },
  auth: { persistSession: false, autoRefreshToken: false },
})

async function readVersion() {
  const { data, error } = await sb
    .from('sync')
    .select('data, updated_at')
    .eq('id', syncCode)
    .maybeSingle()
  assert.equal(error, null, 'read failed: ' + JSON.stringify(error))
  assert.ok(data, 'row must exist')
  return data
}

async function main() {
  // First-time insert works through the real client and receives server time.
  const inserted = await sb
    .from('sync')
    .insert({ id: syncCode, data: { value: 1 } })
    .select('id, updated_at')
    .maybeSingle()
  assert.equal(inserted.error, null, 'insert failed: ' + JSON.stringify(inserted.error))
  assert.equal(inserted.data?.id, syncCode)
  assert.ok(
    Number.isFinite(Date.parse(inserted.data?.updated_at ?? '')),
    'insert did not receive a finite server updated_at',
  )

  const first = await readVersion()
  const firstVersion = first.updated_at

  // Conditional PATCH through supabase-js must use x-sync-expected-updated-at.
  const updated = await sb
    .from('sync')
    .update({ data: { value: 2 }, updated_at: 'infinity' })
    .eq('id', syncCode)
    .eq('updated_at', firstVersion)
    .setHeader('x-sync-expected-updated-at', firstVersion)
    .select('id')
    .maybeSingle()
  assert.equal(updated.error, null, 'PATCH failed: ' + JSON.stringify(updated.error))
  assert.equal(updated.data?.id, syncCode, 'PATCH did not update the row')

  const second = await readVersion()
  assert.ok(
    Date.parse(second.updated_at) > Date.parse(firstVersion),
    'server did not advance updated_at',
  )
  assert.ok(
    Number.isFinite(Date.parse(second.updated_at)),
    'server stored a non-finite updated_at',
  )

  // The legacy upsert path is rejected at the Data API boundary.
  const legacy = await sb
    .from('sync')
    .upsert({ id: syncCode, data: { value: 99 } }, { onConflict: 'id' })
    .select('id')
    .maybeSingle()
  assert.ok(legacy.error, 'legacy upsert unexpectedly succeeded')
  assert.equal(legacy.error?.code, 'P0001', 'legacy upsert did not return P0001: ' + JSON.stringify(legacy.error))
  assert.ok(
    String(legacy.error?.message ?? '').startsWith('SYNC_CLIENT_UPGRADE_REQUIRED:'),
    'unexpected legacy upsert error: ' + legacy.error?.message,
  )
  assert.equal((await readVersion()).data.value, 2, 'rejected legacy upsert changed the row')

  // A stale version token is rejected; the client must not treat it as success.
  // The row filter uses the current version so the UPDATE reaches the trigger,
  // while the CAS token is stale and must be rejected by the server.
  const stale = await sb
    .from('sync')
    .update({ data: { value: 5 } })
    .eq('id', syncCode)
    .eq('updated_at', second.updated_at)
    .setHeader('x-sync-expected-updated-at', firstVersion)
    .select('id')
    .maybeSingle()
  assert.ok(stale.error, 'stale PATCH unexpectedly succeeded')
  assert.equal(stale.error?.code, 'P0001', 'stale PATCH did not return P0001')
  assert.ok(String(stale.error?.message ?? '').startsWith('SYNC_CAS_CONFLICT:'))
  assert.ok(stale.data == null, 'stale PATCH reported a successful row')

  console.log('PASS: supabase-js real client sync path (insert, conditional PATCH, legacy upsert, CAS conflict)')
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
