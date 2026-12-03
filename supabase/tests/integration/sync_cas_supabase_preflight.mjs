import assert from 'node:assert/strict'

const supabaseUrl = process.env.SUPABASE_URL
const origin = process.env.SUPABASE_ORIGIN

assert.ok(supabaseUrl, 'SUPABASE_URL must be configured')
assert.ok(origin, 'SUPABASE_ORIGIN must be configured')

const requestHeaders = [
  'apikey',
  'authorization',
  'content-type',
  'x-client-info',
  'x-sync-code',
  'x-sync-expected-updated-at',
  'prefer',
]
const response = await fetch(new URL('/rest/v1/sync', supabaseUrl), {
  method: 'OPTIONS',
  redirect: 'manual',
  headers: {
    Origin: origin,
    'Access-Control-Request-Method': 'PATCH',
    'Access-Control-Request-Headers': requestHeaders.join(','),
  },
})

const allowOrigin = response.headers.get('access-control-allow-origin')
const allowMethods = (response.headers.get('access-control-allow-methods') ?? '')
  .split(',')
  .map((value) => value.trim().toUpperCase())
const allowHeaders = (response.headers.get('access-control-allow-headers') ?? '')
  .split(',')
  .map((value) => value.trim().toLowerCase())

assert.ok(
  response.status >= 200 && response.status < 300,
  'Supabase OPTIONS preflight failed with HTTP ' + response.status,
)
assert.ok(
  allowOrigin === '*' || allowOrigin === origin,
  'Supabase CORS did not allow the production origin: ' + String(allowOrigin),
)
assert.ok(
  allowMethods.includes('PATCH'),
  'Supabase CORS did not allow PATCH: ' + String(response.headers.get('access-control-allow-methods')),
)

for (const name of requestHeaders) {
  assert.ok(
    allowHeaders.includes(name),
    'Supabase CORS did not allow request header "' + name + '": ' +
      String(response.headers.get('access-control-allow-headers')),
  )
}

console.log(
  'PASS: Supabase REST OPTIONS preflight allows production origin, PATCH and application headers',
)
