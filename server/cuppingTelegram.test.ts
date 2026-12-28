// Synthetic fixtures of the GoTrue /auth/v1/user shape; not evidence about real Telegram.
import { expect, test, vi } from 'vitest'
import { cuppingDeployment } from './cuppingDeployment'

const origin = 'https://brewmate.example'
const env: NodeJS.ProcessEnv = { CUPPING_ENABLED:'1', VERCEL_ENV:'production', CUPPING_APP_ORIGIN:origin,
  CUPPING_ROOM_DB_URL:'https://'+'a'.repeat(20)+'.supabase.co',
  CUPPING_ROOM_PUBLISHABLE_KEY:'sb_publishable_TEST_ONLY', CUPPING_ROOM_RPC_TOKEN:'b'.repeat(64),
  CUPPING_HOST_AUTH_ENABLED:'1', CUPPING_HOST_SELF_SERVICE_ENABLED:'1', CUPPING_HOST_TELEGRAM_ENABLED:'1' }
const id = '00000000-0000-4000-8000-000000000001'
const sub = '9876543210123456789'
const identity = { id:sub, user_id:id, provider:'custom:telegram',
  identity_data:{ sub, iss:'https://oauth.telegram.org', preferred_username:'host' } }
const user = { id, is_anonymous:false, identities:[identity] }

async function create(current:unknown, flags:NodeJS.ProcessEnv = env) {
  let proof: unknown
  const handler = cuppingDeployment(flags, async (url, init) => {
    if (String(url).endsWith('/auth/v1/user')) return Response.json(current)
    proof = JSON.parse(String(init?.body)).p_grant_digest
    return Response.json(true)
  })
  const response = await handler(new Request(origin+'/api/cupping/rooms', { method:'POST',
    headers:{ origin, 'content-type':'application/json', authorization:'Bearer session' },
    body:JSON.stringify({ method:'sca-104-2024', lots:['Кения'], target:2 }) }))
  return { status:response.status, proof }
}

test('email-less Telegram identity yields the same subject proof on every sign-in', async () => {
  const expected = { status:201, proof:'host-telegram:'+id+':'+sub }
  expect(await create(user)).toEqual(expected)
  // Editable metadata, email and username do not take part.
  expect(await create({ ...user, email:'x@example.test', user_metadata:{ sub:'forged', iss:'forged' },
    identities:[{ ...identity, identity_data:{ ...identity.identity_data, preferred_username:'renamed' } }] })).toEqual(expected)
})

test('unverified or ambiguous identities are refused', async () => {
  const data = identity.identity_data
  for (const bad of [
    { ...user, is_anonymous:true },
    { ...user, identities:[] },
    { ...user, identities:[{ ...identity, provider:'telegram' }] },
    { ...user, identities:[{ ...identity, user_id:'other' }] },
    { ...user, identities:[{ ...identity, id:'1234' }] },
    { ...user, identities:[{ ...identity, identity_data:{ ...data, iss:'https://evil.example' } }] },
    { ...user, identities:[{ ...identity, identity_data:{ sub } }] },
    { ...user, identities:[identity, { ...identity, provider:'google' }] },
    { ...user, identities:undefined, user_metadata:data, app_metadata:{ provider:'custom:telegram' } },
  ]) expect(await create(bad)).toEqual({ status:401, proof:undefined })
})

test('Telegram needs both flags and is advertised only then; guests stay anonymous', async () => {
  for (const off of ['CUPPING_HOST_TELEGRAM_ENABLED','CUPPING_HOST_SELF_SERVICE_ENABLED','CUPPING_HOST_AUTH_ENABLED']) {
    const flags = { ...env, [off]:'0' }
    expect((await create(user, flags)).status).toBe(401)
    const status = await cuppingDeployment(flags, async () => Response.json(null))(new Request(origin+'/api/cupping/status'))
    expect((await status.json()).hostAuth?.selfServiceTelegram).toBeUndefined()
  }
  const fetcher = vi.fn(async () => Response.json(null))
  const handler = cuppingDeployment(env, fetcher)
  expect((await (await handler(new Request(origin+'/api/cupping/status'))).json()).hostAuth.selfServiceTelegram).toBe(true)
  await handler(new Request(origin+'/api/cupping/rooms/'+'a'.repeat(32)+'/join', { method:'POST',
    headers:{ origin, 'content-type':'application/json' }, body:JSON.stringify({ name:'Гость' }) }))
  expect(fetcher.mock.calls.map(call => String((call as unknown[])[0])).filter(url => url.includes('/auth/'))).toEqual([])
})
