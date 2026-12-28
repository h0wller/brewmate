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

test('self-service is opt-in and only server-verified Google identity yields an eligible proof',async () => {
  const id = '00000000-0000-4000-8000-000000000001'
  const subject = '123456789012345678901'
  const email = 'host@example.test'
  const user = {id,email,email_confirmed_at:'2026-01-01T00:00:00Z',is_anonymous:false,
    identities:[{id:subject,user_id:id,provider:'google',identity_data:{sub:subject,email,email_verified:true}}]}
  const create = (extra:Record<string,string> = {}) => new Request(origin+'/api/cupping/rooms',{
    method:'POST',headers:{origin,'content-type':'application/json',authorization:'Bearer session',...extra},
    body:JSON.stringify({method:'sca-104-2024',lots:['Кения'],target:2}),
  })
  const enabled: { [key:string]: string } = {...env,CUPPING_HOST_AUTH_ENABLED:'1',CUPPING_HOST_SELF_SERVICE_ENABLED:'1'}
  async function proof(current:unknown, flags:NodeJS.ProcessEnv, expected:string) {
    const request = vi.fn(async (url:URL|string|Request,init?:RequestInit) => {
      if (String(url).endsWith('/auth/v1/user')) return Response.json(current)
      expect(new Headers(init?.headers).has('authorization')).toBe(false)
      expect(JSON.parse(String(init?.body)).p_grant_digest).toBe(expected)
      return Response.json(true)
    })
    expect((await cuppingDeployment(flags,request)(create())).status).toBe(201)
    expect(request).toHaveBeenCalledTimes(2)
  }
  await proof(user,enabled,'host-google:'+id+':'+subject)
  await proof(user,{...enabled,CUPPING_HOST_SELF_SERVICE_ENABLED:'0'},'host:'+id)
  for (const raw of [
    {...user,identities:[],user_metadata:{provider:'google',sub:subject,email_verified:true}},
    {...user,identities:[{...user.identities[0],provider:'github'}]},
    {...user,identities:[{...user.identities[0],user_id:'00000000-0000-4000-8000-000000000002'}]},
    {...user,identities:[{...user.identities[0],id:'another-subject'}]},
    {...user,identities:[{...user.identities[0],identity_data:{sub:subject,email,email_verified:false}}]},
    {...user,identities:[{...user.identities[0],identity_data:{sub:subject,email:'other@example.test',email_verified:true}}]},
  ]) await proof(raw,enabled,'host:'+id)
  const probe = cuppingDeployment(enabled,async () => Response.json(null))
  expect((await (await probe(status())).json()).hostAuth).toEqual({url:env.CUPPING_ROOM_DB_URL,publishableKey:env.CUPPING_ROOM_PUBLISHABLE_KEY,selfServiceGoogle:true})
  const disabled = cuppingDeployment({...enabled,CUPPING_HOST_AUTH_ENABLED:'0'},async()=>Response.json(null))
  expect((await (await disabled(status())).json()).hostAuth).toBeUndefined()
})

test('isolated self-service preview routes only to its fixed namespace and token',async () => {
  const previewOnly = {...env,VERCEL_ENV:'preview',CUPPING_HOST_AUTH_ENABLED:'1',CUPPING_HOST_SELF_SERVICE_ENABLED:'1',CUPPING_PREVIEW_HOST_ISOLATED:'1',CUPPING_PREVIEW_HOST_RPC_TOKEN:'d'.repeat(64)}
  const fetcher = vi.fn(async (_url:URL|string|Request,_init?:RequestInit) => Response.json(null))
  expect((await cuppingDeployment(previewOnly,fetcher)(status())).status).toBe(200)
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(env.CUPPING_ROOM_DB_URL+'/rest/v1/rpc/bm_cupping_preview_host_read',expect.objectContaining({body:expect.stringContaining('d'.repeat(64))}))
  fetcher.mockClear()
  for(const flags of [
    {...previewOnly,VERCEL_ENV:'production'},
    {...previewOnly,CUPPING_HOST_TELEGRAM_ENABLED:'1'},
    {...previewOnly,CUPPING_PREVIEW_HOST_ISOLATED:'0'},
    {...previewOnly,CUPPING_PREVIEW_HOST_RPC_TOKEN:undefined},
    {...previewOnly,CUPPING_PREVIEW_HOST_RPC_TOKEN:env.CUPPING_ROOM_RPC_TOKEN},
  ]) expect((await cuppingDeployment(flags,fetcher)(status())).status).toBe(503)
  expect(fetcher).not.toHaveBeenCalled()
  // Existing production endpoint and its token are unchanged when no preview flag is supplied.
  expect((await cuppingDeployment(env,fetcher)(status())).status).toBe(200)
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(env.CUPPING_ROOM_DB_URL+'/rest/v1/rpc/bm_cupping_v1_read',expect.objectContaining({body:expect.stringContaining(env.CUPPING_ROOM_RPC_TOKEN)}))
})


test('isolated Preview verifies real-session boundary before using its own create RPC',async () => {
  const id='00000000-0000-4000-8000-000000000001', subject='preview-user', email='host@example.test'
  const flags={...env,VERCEL_ENV:'preview',CUPPING_HOST_AUTH_ENABLED:'1',CUPPING_HOST_SELF_SERVICE_ENABLED:'1',CUPPING_PREVIEW_HOST_ISOLATED:'1',CUPPING_PREVIEW_HOST_RPC_TOKEN:'d'.repeat(64)}
  const calls:string[]=[]
  const handler=cuppingDeployment(flags,async (url,init)=>{
    calls.push(String(url))
    if(String(url).endsWith('/auth/v1/user'))return Response.json({id,email,email_confirmed_at:'2026-01-01T00:00:00Z',is_anonymous:false,identities:[{id:subject,user_id:id,provider:'google',identity_data:{sub:subject,email,email_verified:true}}]})
    expect(new Headers(init?.headers).has('authorization')).toBe(false)
    expect(JSON.parse(String(init?.body))).toMatchObject({p_token:flags.CUPPING_PREVIEW_HOST_RPC_TOKEN,p_grant_digest:'host-google:'+id+':'+subject})
    return Response.json(true)
  })
  expect((await handler(new Request(origin+'/api/cupping/rooms',{method:'POST',headers:{origin,'content-type':'application/json',authorization:'Bearer synthetic-session'},body:JSON.stringify({method:'sca-104-2024',lots:['Кения'],target:2})}))).status).toBe(201)
  expect(calls).toEqual([env.CUPPING_ROOM_DB_URL+'/auth/v1/user',env.CUPPING_ROOM_DB_URL+'/rest/v1/rpc/bm_cupping_preview_host_create'])
})
