import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expect,test } from 'vitest'
import { cuppingDeployment } from './cuppingDeployment'

test.skipIf(!process.env.BM_QA_PGLITE)('production-shaped HTTP and exact isolated SQL redeem a host code once and restore a room',async () => {
  const {PGlite} = await import(process.env.BM_QA_PGLITE!)
  const db = new PGlite()
  try {
    await db.exec('create role anon; create role authenticated;')
    await db.exec(await readFile(new URL('../experiments/cupping-room/deployment-storage.sql',import.meta.url),'utf8'))
    const hash = (v:string) => createHash('sha256').update(v).digest('hex')
    const rpcToken = 'a0'.repeat(32), grant = 'b0'.repeat(32)
    await db.query('insert into bm_cupping_v1.access values($1)',[hash(rpcToken)])
    await db.query("insert into bm_cupping_v1.organizers values($1,statement_timestamp()+interval '1 hour')",[hash(grant)])
    await db.exec('set role anon')
    const origin = 'https://brewmate.example'
    const env = {
      CUPPING_ENABLED:'1', VERCEL_ENV:'production', CUPPING_APP_ORIGIN:origin,
      CUPPING_ROOM_DB_URL:'https://'+'a'.repeat(20)+'.supabase.co',
      CUPPING_ROOM_PUBLISHABLE_KEY:'sb_publishable_TEST_ONLY', CUPPING_ROOM_RPC_TOKEN:rpcToken,
    }
    const fetcher: typeof fetch = async (target,init) => {
      const action = String(target).split('_').at(-1)
      const p = JSON.parse(String(init?.body))
      const q = action === 'read'
        ? ['select public.bm_cupping_v1_read($1,$2) as data',[p.p_id,p.p_token]]
        : action === 'create'
        ? ['select public.bm_cupping_v1_create($1,$2::jsonb,$3,$4) as data',[p.p_id,JSON.stringify(p.p_state),p.p_grant_digest,p.p_token]]
        : ['select public.bm_cupping_v1_replace($1,$2,$3::jsonb,$4) as data',[p.p_id,p.p_version,JSON.stringify(p.p_state),p.p_token]]
      try { return Response.json((await db.query(q[0],q[1])).rows[0].data) }
      catch { return Response.json({}, {status:403}) }
    }
    let now = Date.now()
    const run = () => cuppingDeployment(env,fetcher,() => now)
    const endpoint = run()
    const auth = {origin,'content-type':'application/json','x-cupping-organizer':grant}
    expect(await (await endpoint(new Request(origin+'/api/cupping-room?path=/status'))).json()).toEqual({enabled:true,organizerCode:true})
    const create = (headers:Record<string,string>) => endpoint(new Request(origin+'/api/cupping-room?path=/rooms',{
      method:'POST',headers,body:JSON.stringify({method:'sca-104-2024',target:2,lots:['Кения','Руанда']}),
    }))
    expect((await create({origin,'content-type':'application/json'})).status).toBe(403)
    const [one,two] = await Promise.all([create(auth),create(auth)])
    expect([one.status,two.status].sort()).toEqual([201,503])
    const created = await (one.status === 201 ? one : two).json()
    const path = origin+'/api/cupping-room?path=/rooms/'+created.id
    const post = (handler:ReturnType<typeof run>,act:string,key:string,data?:unknown) => handler(new Request(path+'/'+act,{
      method:'POST',headers:{origin,authorization:'Bearer '+key,...(data ? {'content-type':'application/json'} : {})},
      body:data ? JSON.stringify(data) : undefined,
    }))
    expect((await post(endpoint,'join','11'.repeat(16))).status).toBe(200)
    expect((await post(endpoint,'join','22'.repeat(16))).status).toBe(200)
    expect(await (await post(run(),'start',created.hostKey)).json()).toMatchObject({joined:2,phase:'running',clock:{stageIndex:0,current:{label:'Сухой аромат'}}})
    const card = {quality:Array(8).fill(5),uneven:Array(5).fill(false),defective:Array(5).fill(false),defect:'',reviewed:true}
    const submission = () => new Request(path+'/submit',{
      method:'POST',headers:{origin,authorization:'Bearer '+'11'.repeat(16),'content-type':'application/json'},
      body:JSON.stringify([card,card]),
    })
    expect(await (await endpoint(submission())).json()).toEqual({code:'submission-not-open'})
    expect((await post(endpoint,'pause',created.hostKey)).status).toBe(200)
    now += 20_000
    expect(await (await post(run(),'resume',created.hostKey)).json()).toMatchObject({clock:{paused:false,stageElapsedMs:0}})
    for (let stageIndex=0; stageIndex<6; stageIndex++) {
      if (stageIndex === 1) now += 180_000
      expect((await post(run(),'advance',created.hostKey,{stageIndex})).status).toBe(200)
    }
    expect((await endpoint(submission())).status).toBe(200)
    expect(await (await run()(submission())).json()).toMatchObject({submitted:true})
    expect((await db.query('select public.bm_cupping_v1_read($1,$2) as data',[created.id,rpcToken])).rows[0].data.version).toBe(12)
    const noDirect = await db.query('select public.bm_cupping_v1_replace($1,$2,$3::jsonb,$4)',[created.id,0,'{}',rpcToken])
    expect(noDirect.rows[0].bm_cupping_v1_replace).toBe(false)
    expect((await cuppingDeployment({...env,CUPPING_ENABLED:'0'},fetcher)(new Request(origin+'/api/cupping-room?path=/status'))).status).toBe(503)
  } finally { await db.close() }
},30_000)
