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
