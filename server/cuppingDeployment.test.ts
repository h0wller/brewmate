import { expect, test, vi } from 'vitest'
import { cuppingDeployment } from './cuppingDeployment'
const origin = 'https://brewmate.example'
const env = { CUPPING_ENABLED:'1', VERCEL_ENV:'production', CUPPING_APP_ORIGIN:origin,
  CUPPING_ROOM_DB_URL:'https://'+'a'.repeat(20)+'.supabase.co',
  CUPPING_ROOM_PUBLISHABLE_KEY:'sb_publishable_TEST_ONLY', CUPPING_ROOM_RPC_TOKEN:'b'.repeat(64),
}
const status = () => new Request(origin+'/api/cupping-room?path=/status')
test('configured route is unavailable unless isolated storage responds to an authorized probe',async () => {
  const fail = vi.fn(async () => new Response(null,{status:403}))
  const handler = cuppingDeployment(env,fail)
  expect((await handler(status())).status).toBe(503)
  expect((await handler(status())).status).toBe(503)
  expect(fail).toHaveBeenCalledTimes(1)
})
test('authorized empty RPC probe enables the guarded UI; flag and main DB both fail closed',async () => {
  const fetcher = vi.fn(async () => Response.json(null))
  const handler = cuppingDeployment(env,fetcher)
  expect(await (await handler(status())).json()).toEqual({enabled:true,organizerCode:true})
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect((await cuppingDeployment({...env,CUPPING_ENABLED:'0'},fetcher)(status())).status).toBe(503)
  expect((await cuppingDeployment({...env,VITE_SUPABASE_URL:env.CUPPING_ROOM_DB_URL},fetcher)(status())).status).toBe(503)
  expect(fetcher).toHaveBeenCalledTimes(1)
})

test('Vercel original route with injected path stays canonical and preserves the request body', async () => {
  const calls: unknown[] = []
  const h = cuppingDeployment(env,async (_url, init) => {
    calls.push(JSON.parse(String(init?.body)))
    return Response.json(true)
  })
  const response = await h(new Request(origin+'/api/cupping/rooms?path=%2Frooms',{
    method:'POST',headers:{origin,'content-type':'application/json','x-cupping-organizer':'c'.repeat(64)},
    body:JSON.stringify({method:'sca-104-2024',lots:['Кения'],target:2}),
  }))
  expect(response.status).toBe(201)
  expect(calls).toHaveLength(1)
  expect((await h(new Request(origin+'/api/cupping/status?path=%2Frooms'))).status).toBe(503)
})

test('room login is opt-in and accepts only a confirmed non-anonymous room identity',async () => {
  const id = '00000000-0000-4000-8000-000000000001'
  const user = {id,email:'host@example.test',email_confirmed_at:'2026-01-01T00:00:00Z',is_anonymous:false}
  const create = (extra:Record<string,string> = {}) => new Request(origin+'/api/cupping/rooms',{
    method:'POST',headers:{origin,'content-type':'application/json',authorization:'Bearer session',...extra},
    body:JSON.stringify({method:'sca-104-2024',lots:['Кения'],target:2}),
  })
  const fetcher = vi.fn(async () => Response.json(user))
  expect((await cuppingDeployment(env,fetcher)(create())).status).toBe(401)
  const enabled = {...env,CUPPING_HOST_AUTH_ENABLED:'1'}
  expect((await cuppingDeployment(enabled,fetcher)(create({'x-cupping-organizer':'c'.repeat(64)}))).status).toBe(401)
  expect(fetcher).not.toHaveBeenCalled()
  for (const invalid of [{email_confirmed_at:null},{is_anonymous:true},{id:'invalid'},{email:null}]) {
    const verify = vi.fn(async () => Response.json({...user,...invalid}))
    expect((await cuppingDeployment(enabled,verify)(create())).status).toBe(401)
    expect(verify).toHaveBeenCalledExactlyOnceWith(env.CUPPING_ROOM_DB_URL+'/auth/v1/user',
      expect.objectContaining({headers:{apikey:env.CUPPING_ROOM_PUBLISHABLE_KEY,authorization:'Bearer session'},redirect:'error'}))
  }
  const route = cuppingDeployment(enabled,async (url,init) => {
    if (url === env.CUPPING_ROOM_DB_URL+'/auth/v1/user') return Response.json(user)
    expect(new Headers(init?.headers).has('authorization')).toBe(false)
    expect(JSON.parse(String(init?.body)).p_grant_digest).toBe('host:'+id)
    return Response.json(true)
  })
  expect((await route(create())).status).toBe(201)
})
