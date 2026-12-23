// C1 (#146/#158): disposable PostgREST checks for the protected dataset fence.
//
// This exercises the local PostgreSQL/PostgREST container started by
// run_postgrest_integration.sh. It is not a Supabase Gateway or production
// test. The fixture provisions rows with trusted owner SQL; this suite proves
// that real API roles can only read by row code and cannot create, update,
// upsert, delete or downgrade the protected store. The x-protected-code header
// scopes a read; it is not authentication.
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'

const baseUrl = process.env.POSTGREST_URL ?? 'http://127.0.0.1:3000'
const jwtSecret = process.env.PGRST_JWT_SECRET ?? 'ci-only-postgrest-jwt-secret-long-enough-1234567890'

const codeA = 'QA-PROTECTED-DATASET'
const codeB = 'QA-PROTECTED-OTHER'
const missingCode = 'QA-PROTECTED-MISSING'
const rowA = {
  code: codeA,
  generation: 1,
  data: { schema: 'protected-v1', sentinel: 'alpha' },
}
const rowB = {
  code: codeB,
  generation: 1,
  data: { schema: 'protected-v1', sentinel: 'beta' },
}

function signedJwt(role) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const head = encode({ alg: 'HS256', typ: 'JWT' })
  const payload = encode({ role, aud: role, exp: Math.floor(Date.now() / 1000) + 3600 })
  const input = head + '.' + payload
  const signature = createHmac('sha256', jwtSecret).update(input).digest('base64url')
  return input + '.' + signature
}

async function request(path, { role = 'anon', headers: extraHeaders = {}, ...options } = {}) {
  const headers = new Headers(extraHeaders)
  if (role !== 'anon') {
    const token = signedJwt(role)
    headers.set('authorization', 'Bearer ' + token)
    headers.set('apikey', token)
  }
  const response = await fetch(baseUrl + path, { ...options, headers })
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

function protectedHeaders(code = codeA) {
  return { 'x-protected-code': code }
}

function assertPermissionDenied(result, label) {
  assert.ok(
    [401, 403].includes(result.status),
    label + ' must be denied, got HTTP ' + result.status + ': ' + JSON.stringify(result.body),
  )
  assert.equal(
    result.body?.code,
    '42501',
    label + ' must fail at PostgreSQL privilege enforcement: ' + JSON.stringify(result.body),
  )
  assert.match(
    String(result.body?.message ?? ''),
    /permission denied/i,
    label + ' must fail on a missing table privilege: ' + JSON.stringify(result.body),
  )
}

async function readRows(code = codeA) {
  const result = await request(
    '/protected_dataset?select=code,generation,data,updated_at&order=code',
    { headers: protectedHeaders(code) },
  )
  assert.equal(result.status, 200, 'read failed: ' + JSON.stringify(result.body))
  assert.ok(Array.isArray(result.body), 'PostgREST read response must be an array')
  return result.body
}

async function waitForProtectedDataset() {
  for (let attempt = 0; attempt < 45; attempt += 1) {
    try {
      const result = await request('/protected_dataset?select=code&limit=1', {
        headers: protectedHeaders(),
      })
      if (result.status === 200) return
    } catch {
      // The schema cache may still be reloading.
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000))
  }
  assert.fail('PostgREST did not expose protected_dataset within 45 seconds')
}

function writeAttempts(role) {
  const jsonHeaders = {
    ...protectedHeaders(codeA),
    'content-type': 'application/json',
    Prefer: 'return=representation',
  }
  const rowPath = '/protected_dataset?code=eq.' + encodeURIComponent(codeA)

  return [
    [
      'INSERT',
      () => request('/protected_dataset', {
        role,
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({
          code: 'QA-PROTECTED-CLIENT-INSERT',
          generation: 1,
          data: { schema: 'protected-v1', sentinel: 'client' },
        }),
      }),
    ],
    [
      'upsert',
      () => request('/protected_dataset?on_conflict=code', {
        role,
        method: 'POST',
        headers: { ...jsonHeaders, Prefer: 'resolution=merge-duplicates,return=representation' },
        body: JSON.stringify({
          code: codeA,
          generation: 2,
          data: { schema: 'protected-v1', sentinel: 'client' },
        }),
      }),
    ],
    [
      'UPDATE',
      () => request(rowPath, {
        role,
        method: 'PATCH',
        headers: jsonHeaders,
        body: JSON.stringify({ generation: 2, data: { tampered: true } }),
      }),
    ],
    [
      'downgrade UPDATE',
      () => request(rowPath, {
        role,
        method: 'PATCH',
        headers: jsonHeaders,
        body: JSON.stringify({ generation: 1, data: { tampered: true } }),
      }),
    ],
    [
      'PUT',
      () => request(rowPath, {
        role,
        method: 'PUT',
        headers: jsonHeaders,
        body: JSON.stringify({ code: codeA, generation: 2, data: { tampered: true } }),
      }),
    ],
    [
      'DELETE',
      () => request(rowPath, {
        role,
        method: 'DELETE',
        headers: { ...protectedHeaders(codeA), Prefer: 'return=representation' },
      }),
    ],
  ]
}

async function main() {
  assert.equal(baseUrl, 'http://127.0.0.1:3000', 'C1 requires the disposable local integration endpoint')
  await waitForProtectedDataset()

  // Trusted initial provisioning is visible only through the matching code.
  const alpha = await readRows(codeA)
  assert.deepEqual(
    alpha.map(({ code, generation, data }) => ({ code, generation, data })),
    [rowA],
    'matching code must read exactly the provisioned alpha row',
  )
  const beta = await readRows(codeB)
  assert.deepEqual(
    beta.map(({ code, generation, data }) => ({ code, generation, data })),
    [rowB],
    'second matching code must read exactly the provisioned beta row',
  )
  assert.deepEqual(await readRows(missingCode), [], 'an unknown code must not read a protected row')

  const noHeader = await request('/protected_dataset?select=code')
  assert.equal(noHeader.status, 200, 'missing header read failed: ' + JSON.stringify(noHeader.body))
  assert.deepEqual(noHeader.body, [], 'a missing x-protected-code must not read protected rows')

  // The header is a read scope, not authentication. A matching code still
  // receives no write privilege.
  const before = await readRows(codeA)
  const beforeRow = before[0]
  assert.ok(beforeRow?.updated_at, 'provisioned row must have a server-owned updated_at')

  for (const role of ['anon', 'authenticated', 'service_role']) {
    for (const [label, attempt] of writeAttempts(role)) {
      assertPermissionDenied(await attempt(), `${role} ${label}`)
      assert.deepEqual(
        await readRows(codeA),
        before,
        `${role} ${label} changed the protected row`,
      )
    }
  }

  assert.deepEqual(await readRows(codeA), before, 'denied writes changed the alpha row')
  assert.deepEqual(await readRows(codeB), beta, 'denied writes changed the beta row')
  assert.deepEqual(
    await readRows('QA-PROTECTED-CLIENT-INSERT'),
    [],
    'denied INSERT created a protected row',
  )

  // authenticated and service_role have no read access in C1. The service_role
  // default table grant is explicitly revoked by the fixture.
  for (const role of ['authenticated', 'service_role']) {
    assertPermissionDenied(
      await request('/protected_dataset?select=code', {
        role,
        headers: protectedHeaders(codeA),
      }),
      role + ' read',
    )
  }

  console.log(
    'PASS: protected dataset trusted provisioning, row-code read scope, denied anon/authenticated/service_role writes, unchanged row',
  )
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
