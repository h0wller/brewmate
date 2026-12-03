import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'

const baseUrl = process.env.POSTGREST_URL ?? 'http://127.0.0.1:3000'
const jwtSecret = process.env.PGRST_JWT_SECRET ?? 'ci-only-postgrest-jwt-secret-long-enough-1234567890'

function signedJwt(role) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const header = encode({ alg: 'HS256', typ: 'JWT' })
  const payload = encode({ role, aud: role, exp: Math.floor(Date.now() / 1000) + 3600 })
  const input = header + '.' + payload
  const signature = createHmac('sha256', jwtSecret).update(input).digest('base64url')
  return input + '.' + signature
}

async function request(path, { role = 'anon', ...options } = {}) {
  const headers = new Headers(options.headers ?? {})
  if (role === 'authenticated') {
    headers.set('authorization', 'Bearer ' + signedJwt('authenticated'))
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
    result.body?.message ?? '',
    /permission denied for (schema|table)/i,
    label + ' must fail because the caller lacks access to the private source: ' + JSON.stringify(result.body),
  )
}

async function waitForProbe() {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      const result = await request('/platform_acl_probe_table?select=id')
      if (result.status === 200) return
    } catch {
      // The schema cache may still be reloading after NOTIFY pgrst.
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000))
  }
  assert.fail('PostgREST did not expose the newly-created public probe relation')
}

async function main() {
  await waitForProbe()

  // Direct table grants + exposed schema + no RLS make the row readable.
  const tableRead = await request('/platform_acl_probe_table?select=id,payload')
  assert.equal(tableRead.status, 200, JSON.stringify(tableRead.body))
  assert.deepEqual(tableRead.body, [{ id: 1, payload: 'public-platform-owned-row' }])

  // The same default ACL is applied to an owner-rights view. Its owner is the
  // platform superuser, so it can read the private FORCE-RLS source relation.
  const viewRead = await request('/platform_acl_probe_view?select=id,secret')
  assert.equal(viewRead.status, 200, JSON.stringify(viewRead.body))
  assert.deepEqual(viewRead.body, [{ id: 1, secret: 'platform-private-sentinel' }])

  // security_invoker=true switches base-table checks and RLS to the API caller.
  assertPermissionDenied(
    await request('/platform_acl_probe_view_invoker?select=id,secret'),
    'security_invoker view',
  )

  // An RPC in an exposed schema with EXECUTE for anon is an HTTP endpoint.
  // SECURITY DEFINER executes with the superuser function owner's rights.
  const definerRpc = await request('/rpc/platform_acl_probe_definer')
  assert.equal(definerRpc.status, 200, JSON.stringify(definerRpc.body))
  assert.equal(definerRpc.body, 'platform-private-sentinel')

  // SECURITY INVOKER still requires the caller's own access to the private
  // schema/table; EXECUTE alone does not grant those underlying privileges.
  assertPermissionDenied(
    await request('/rpc/platform_acl_probe_invoker'),
    'SECURITY INVOKER RPC',
  )

  // RLS is an independent row gate for both API roles. With RLS enabled and
  // no policies, neither role can see the inserted sentinel row.
  for (const role of ['anon', 'authenticated']) {
    const rlsRead = await request('/platform_acl_probe_rls?select=id,payload', { role })
    assert.equal(rlsRead.status, 200, role + ': ' + JSON.stringify(rlsRead.body))
    assert.deepEqual(rlsRead.body, [], role + ' must see no rows without an RLS policy')
  }

  // Both API roles inherit the same platform-owned public defaults.
  const authenticatedRead = await request('/platform_acl_probe_table?select=id,payload', {
    role: 'authenticated',
  })
  assert.equal(authenticatedRead.status, 200, JSON.stringify(authenticatedRead.body))
  assert.deepEqual(authenticatedRead.body, [{ id: 1, payload: 'public-platform-owned-row' }])

  const authenticatedDefiner = await request('/rpc/platform_acl_probe_definer', {
    role: 'authenticated',
  })
  assert.equal(authenticatedDefiner.status, 200, JSON.stringify(authenticatedDefiner.body))
  assert.equal(authenticatedDefiner.body, 'platform-private-sentinel')

  assertPermissionDenied(
    await request('/rpc/platform_acl_probe_invoker', { role: 'authenticated' }),
    'authenticated SECURITY INVOKER RPC',
  )

  // public-schema defaults are not applied to another schema, and PostgREST
  // rejects schemas not in PGRST_DB_SCHEMAS even if an object exists there.
  const notExposed = await request('/platform_acl_probe_unexposed', {
    headers: { 'accept-profile': 'extensions' },
  })
  assert.equal(notExposed.status, 406, JSON.stringify(notExposed.body))
  assert.equal(notExposed.body?.code, 'PGRST106')

  console.log(
    'PASS: PostgreSQL 17 platform-owner default ACL model; exposed table/view/RPC reachability; RLS, SECURITY INVOKER and unexposed schema controls',
  )
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
