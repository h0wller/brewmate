// NOTE: this exercises a disposable PostgREST instance, not the real Supabase
// Gateway. Gateway-specific behavior (rate limiting, JWT verification,
// connection pooling, edge TLS) is NOT covered here. Do not treat these results
// as proof of real Supabase Gateway behavior.
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'

const baseUrl = process.env.POSTGREST_URL ?? 'http://127.0.0.1:3000'
const jwtSecret = process.env.PGRST_JWT_SECRET ?? 'ci-only-postgrest-jwt-secret-long-enough-1234567890'
const syncCode = 'QA-SYNTHETIC-CAS'
const rowId = encodeURIComponent(syncCode)

const jsonHeaders = {
  'content-type': 'application/json',
  'x-sync-code': syncCode,
}

function signedJwt(role) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const head = encode({ alg: 'HS256', typ: 'JWT' })
  const payload = encode({ role, aud: role, exp: Math.floor(Date.now() / 1000) + 3600 })
  const input = head + '.' + payload
  const signature = createHmac('sha256', jwtSecret).update(input).digest('base64url')
  return input + '.' + signature
}

async function request(path, options = {}) {
  const response = await fetch(baseUrl + path, options)
  const raw = await response.text()
  let body = null
  if (raw) {
    try {
      body = JSON.parse(raw)
    } catch {
      body = raw
    }
  }
  return { status: response.status, body }
}

async function expectDatabaseError(result, expectedMessage) {
  assert.equal(result.status, 400, 'expected HTTP 400, got ' + result.status + ': ' + JSON.stringify(result.body))
  assert.equal(result.body?.code, 'P0001', 'unexpected PostgREST error: ' + JSON.stringify(result.body))
  assert.ok(
    String(result.body?.message ?? '').startsWith(expectedMessage),
    'expected ' + expectedMessage + ', got ' + result.body?.message,
  )
}

function timestampAfter(value, extraMs = 2_000) {
  const current = Date.parse(value)
  assert.ok(Number.isFinite(current), 'invalid server updated_at: ' + value)
  return new Date(Math.max(Date.now(), current) + extraMs).toISOString()
}

async function readRow(headers = jsonHeaders) {
  const result = await request('/sync?id=eq.' + rowId + '&select=id,data,updated_at', { headers })
  assert.equal(result.status, 200, 'read failed: ' + JSON.stringify(result.body))
  assert.ok(Array.isArray(result.body), 'PostgREST read response must be an array')
  return result.body[0] ?? null
}

async function patch({ token, value, updatedAt, headers = jsonHeaders }) {
  const requestHeaders = {
    ...headers,
    'content-type': 'application/json',
    Prefer: 'return=representation',
  }
  if (token !== undefined) requestHeaders['x-sync-expected-updated-at'] = token
  return request('/sync?id=eq.' + rowId, {
    method: 'PATCH',
    headers: requestHeaders,
    body: JSON.stringify({ data: { value }, updated_at: updatedAt }),
  })
}

// #146 MV-03: characterize the real database boundary, not a safe release.
// MV-02 covers actual old/current browser behavior with a fake CAS server.
// Here the checked-in migrations run in disposable PostgreSQL/PostgREST.
async function characterizeFreshCasStaleRecipe() {
  assert.equal(baseUrl, 'http://127.0.0.1:3000', 'MV-03 requires the disposable local integration endpoint')
  const code = 'QA-SYNTHETIC-MV03'
  const headers = { 'content-type': 'application/json', 'x-sync-code': code, Prefer: 'return=representation' }
  const path = '/sync?id=eq.' + encodeURIComponent(code)
  const recipe = { id: 'mv03-recipe', title: 'Synthetic recipe', createdAt: 2, updatedAt: 3 }
  const original = { recipes: [recipe], deleted: {}, unknownFuture: { retain: true } }
  const read = async () => {
    const result = await request(path + '&select=id,data,updated_at', { headers })
    assert.equal(result.status, 200, 'MV-03 read failed: ' + JSON.stringify(result.body))
    assert.equal(result.body.length, 1, 'MV-03 expected exactly one isolated row')
    return result.body[0]
  }
  const write = (data, token, predicate) => request(path + '&updated_at=eq.' + encodeURIComponent(predicate), {
    method: 'PATCH',
    headers: { ...headers, 'x-sync-expected-updated-at': token },
    body: JSON.stringify({ data }),
  })

  const inserted = await request('/sync', {
    method: 'POST', headers, body: JSON.stringify({ id: code, data: original }),
  })
  assert.equal(inserted.status, 201, 'MV-03 seed failed: ' + JSON.stringify(inserted.body))
  const before = await read()
  assert.deepEqual(before.data, original)
  assert.ok(before.updated_at)

  const deleted = { ...original, recipes: [], deleted: { [recipe.id]: 100 } }
  const deletion = await write(deleted, before.updated_at, before.updated_at)
  assert.equal(deletion.status, 200, 'MV-03 deletion failed: ' + JSON.stringify(deletion.body))
  assert.equal(deletion.body.length, 1)
  const confirmed = await read()
  assert.deepEqual(confirmed.data, deleted)
  assert.notEqual(confirmed.updated_at, before.updated_at)

  // Same stale entity intent in both requests. Only the row CAS header differs;
  // the current predicate forces the first request to reach the trigger.
  const staleIntent = { ...deleted, recipes: [{ ...recipe, favorite: true, updatedAt: 101 }] }
  await expectDatabaseError(
    await write(staleIntent, before.updated_at, confirmed.updated_at),
    'SYNC_CAS_CONFLICT:',
  )
  assert.deepEqual(await read(), confirmed, 'MV-03 rejected stale token changed the row')

  const fresh = await write(staleIntent, confirmed.updated_at, confirmed.updated_at)
  assert.equal(fresh.status, 200, 'MV-03 fresh CAS was not accepted: ' + JSON.stringify(fresh.body))
  assert.equal(fresh.body.length, 1)
  const resurrected = await read()
  assert.deepEqual(resurrected.data, staleIntent)
  assert.notEqual(resurrected.updated_at, confirmed.updated_at)
  assert.equal(resurrected.data.deleted[recipe.id], 100)
  assert.equal(resurrected.data.recipes[0].id, recipe.id)
  assert.ok(resurrected.data.recipes[0].updatedAt > resurrected.data.deleted[recipe.id])
  console.log('PASS MV-03 characterization: real PostgREST rejects stale CAS but accepts stale recipe intent with fresh CAS; confirmed tombstone remains')
}

async function main() {
  // Wait for the real PostgREST HTTP endpoint and schema cache.
  let ready = false
  for (let attempt = 0; attempt < 45; attempt += 1) {
    try {
      const response = await request('/sync?select=id&limit=1', { headers: jsonHeaders })
      if (response.status === 200) {
        ready = true
        break
      }
    } catch {
      // The server may still be starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000))
  }
  assert.ok(ready, 'PostgREST did not become ready within 45 seconds')

  // First POST/INSERT must remain available for a new sync code.
  const inserted = await request('/sync', {
    method: 'POST',
    headers: { ...jsonHeaders, Prefer: 'return=representation' },
    body: JSON.stringify({ id: syncCode, data: { value: 1 } }),
  })
  assert.equal(inserted.status, 201, 'initial insert failed: ' + JSON.stringify(inserted.body))
  assert.equal(inserted.body?.[0]?.data?.value, 1)

  const firstVersion = await readRow()
  assert.ok(firstVersion?.updated_at, 'initial INSERT must receive updated_at from the database')

  // Old supabase-js POST/upsert must fail at the HTTP/Data API boundary.
  const legacyUpsert = await request('/sync?on_conflict=id', {
    method: 'POST',
    headers: { ...jsonHeaders, Prefer: 'resolution=merge-duplicates,return=representation' },
    body: JSON.stringify({ id: syncCode, data: { value: 99 } }),
  })
  await expectDatabaseError(legacyUpsert, 'SYNC_CLIENT_UPGRADE_REQUIRED:')
  assert.equal((await readRow())?.data?.value, 1, 'rejected legacy upsert must not overwrite data')

  // A PATCH with the actual version header succeeds even without a version filter.
  const validPatch = await patch({
    token: firstVersion.updated_at,
    value: 2,
    updatedAt: timestampAfter(firstVersion.updated_at),
  })
  assert.equal(validPatch.status, 200, 'valid CAS PATCH failed: ' + JSON.stringify(validPatch.body))
  assert.equal(validPatch.body?.[0]?.data?.value, 2)
  let current = await readRow()
  assert.ok(current.updated_at !== firstVersion.updated_at, 'successful CAS must advance updated_at')

  // The trigger, not only the client's query filter, enforces CAS.
  await expectDatabaseError(
    await patch({ token: undefined, value: 3, updatedAt: timestampAfter(current.updated_at) }),
    'SYNC_CAS_TOKEN_REQUIRED:',
  )
  await expectDatabaseError(
    await patch({ token: 'not-a-timestamp', value: 4, updatedAt: timestampAfter(current.updated_at) }),
    'SYNC_CAS_TOKEN_INVALID:',
  )
  await expectDatabaseError(
    await patch({ token: firstVersion.updated_at, value: 5, updatedAt: timestampAfter(current.updated_at) }),
    'SYNC_CAS_CONFLICT:',
  )

  // A non-advancing client candidate is ignored: the server owns the version.
  const nonAdvancing = await patch({ token: current.updated_at, value: 6, updatedAt: current.updated_at })
  assert.equal(nonAdvancing.status, 200, 'server-owned version rejected valid CAS: ' + JSON.stringify(nonAdvancing.body))
  current = await readRow()
  assert.ok(
    Date.parse(current.updated_at) > Date.parse(firstVersion.updated_at),
    'server-owned version did not advance',
  )

  // infinity, -infinity and a far-future candidate must not poison the version.
  for (const [label, candidate] of [
    ['infinity', 'infinity'],
    ['-infinity', '-infinity'],
    ['far-future', '2999-01-01T00:00:00Z'],
  ]) {
    const before = await readRow()
    const poisoned = await patch({ token: before.updated_at, value: 7, updatedAt: candidate })
    assert.equal(poisoned.status, 200, label + ' PATCH was rejected: ' + JSON.stringify(poisoned.body))
    const after = await readRow()
    const parsed = Date.parse(after.updated_at)
    assert.ok(Number.isFinite(parsed), label + ' stored a non-finite updated_at: ' + after.updated_at)
    assert.ok(parsed > Date.parse(before.updated_at), label + ' did not advance the server version')
    assert.ok(parsed < Date.parse('2999-01-01T00:00:00Z'), label + ' stored a far-future value')
    current = after
  }

  // A client-supplied infinity on INSERT is replaced by server time.
  const poisonCode = 'QA-SYNTHETIC-INF'
  const poisonHeaders = { 'content-type': 'application/json', 'x-sync-code': poisonCode }
  const poisonedInsert = await request('/sync', {
    method: 'POST',
    headers: { ...poisonHeaders, Prefer: 'return=representation' },
    body: JSON.stringify({ id: poisonCode, data: { value: 1 }, updated_at: 'infinity' }),
  })
  assert.equal(poisonedInsert.status, 201, 'poisoned INSERT failed: ' + JSON.stringify(poisonedInsert.body))
  const poisonRead = await request(
    '/sync?id=eq.' + encodeURIComponent(poisonCode) + '&select=updated_at',
    { headers: poisonHeaders },
  )
  assert.equal(poisonRead.status, 200, 'poisoned row read failed: ' + JSON.stringify(poisonRead.body))
  assert.ok(
    Number.isFinite(Date.parse(poisonRead.body?.[0]?.updated_at)),
    'INSERT stored a non-finite updated_at: ' + poisonRead.body?.[0]?.updated_at,
  )

  // Prove the hardening gate sees a real PostgREST request context.
  const contextInsert = await request('/sync_context_probe', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-sync-code': 'QA-CONTEXT', Prefer: 'return=representation' },
    body: JSON.stringify({ id: 'QA-CONTEXT' }),
  })
  assert.equal(contextInsert.status, 201, 'context probe INSERT failed: ' + JSON.stringify(contextInsert.body))
  const context = contextInsert.body?.[0]
  assert.equal(context?.method, 'POST', 'request.method is not available in the Data API context')
  assert.equal(context?.path, '/sync_context_probe', 'request.path is not available in the Data API context')
  assert.ok(
    String(context?.headers ?? '').includes('x-sync-code'),
    'request.headers is not available in the Data API context',
  )
  console.log('Data API GUC evidence: ' + JSON.stringify({
    method: context?.method,
    path: context?.path,
    jwtClaims: context?.jwt_claims,
  }))

  // PUT is not an allowed write method for an existing sync row.
  const put = await request('/sync?id=eq.' + rowId, {
    method: 'PUT',
    headers: {
      ...jsonHeaders,
      'content-type': 'application/json',
      'x-sync-expected-updated-at': current.updated_at,
      Prefer: 'return=representation',
    },
    body: JSON.stringify({ id: syncCode, data: { value: 7 }, updated_at: timestampAfter(current.updated_at) }),
  })
  await expectDatabaseError(put, 'SYNC_CAS_METHOD_REQUIRED:')

  // Client roles must not have destructive DELETE access to the sync row.
  const deleteAttempt = await request('/sync?id=eq.' + rowId, {
    method: 'DELETE',
    headers: { ...jsonHeaders, Prefer: 'return=representation' },
  })
  assert.ok(
    [401, 403].includes(deleteAttempt.status),
    'client DELETE must be denied: ' + JSON.stringify(deleteAttempt.body),
  )
  assert.equal(deleteAttempt.body?.code, '42501', 'DELETE should fail on SQL privilege, not RLS filtering')
  assert.match(String(deleteAttempt.body?.message ?? ''), /permission denied/i)
  assert.equal((await readRow())?.data?.value, 7, 'denied DELETE must leave the sync row unchanged')

  // RLS continues to isolate rows by x-sync-code.
  const hidden = await readRow({ ...jsonHeaders, 'x-sync-code': 'WRONG-SYNC-CODE' })
  assert.equal(hidden, null, 'a wrong sync code must not read the row')

  // The authenticated role is guarded too, using a separate test-only table
  // because the live public.sync policy is intentionally anon-only.
  const authenticatedHeaders = {
    ...jsonHeaders,
    authorization: 'Bearer ' + signedJwt('authenticated'),
    Prefer: 'return=representation',
  }
  const authInserted = await request('/sync_auth_probe', {
    method: 'POST',
    headers: authenticatedHeaders,
    body: JSON.stringify({ id: syncCode, data: { value: 1 } }),
  })
  assert.equal(authInserted.status, 201, 'authenticated test fixture insert failed: ' + JSON.stringify(authInserted.body))

  const authenticatedLegacyUpsert = await request('/sync_auth_probe?on_conflict=id', {
    method: 'POST',
    headers: {
      ...authenticatedHeaders,
      Prefer: 'resolution=merge-duplicates,return=representation',
    },
    body: JSON.stringify({ id: syncCode, data: { value: 90 } }),
  })
  await expectDatabaseError(authenticatedLegacyUpsert, 'SYNC_CLIENT_UPGRADE_REQUIRED:')

  // Two independent HTTP requests with the same version: exactly one may win.
  const beforeRace = await readRow()
  const competing = await Promise.all([
    patch({ token: beforeRace.updated_at, value: 101, updatedAt: timestampAfter(beforeRace.updated_at, 3_000) }),
    patch({ token: beforeRace.updated_at, value: 202, updatedAt: timestampAfter(beforeRace.updated_at, 4_000) }),
  ])
  const successful = competing.filter((item) => item.status === 200)
  const rejected = competing.filter((item) => item.status === 400)
  assert.equal(successful.length, 1, 'exactly one concurrent writer must succeed: ' + JSON.stringify(competing))
  assert.equal(rejected.length, 1, 'one stale writer must fail: ' + JSON.stringify(competing))
  assert.equal(rejected[0].body?.code, 'P0001')
  assert.ok(String(rejected[0].body?.message ?? '').startsWith('SYNC_CAS_CONFLICT:'))

  const afterRace = await readRow()
  assert.ok([101, 202].includes(afterRace?.data?.value), 'final row must contain exactly one competing write')

  await characterizeFreshCasStaleRecipe()

  console.log('PASS: real PostgREST HTTP CAS, RLS, authenticated role and two-client concurrency checks')
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
