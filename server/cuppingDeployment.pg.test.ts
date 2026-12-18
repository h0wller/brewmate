import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expect,test } from 'vitest'
import { cuppingDeployment } from './cuppingDeployment'

test.skipIf(!process.env.BM_QA_PGLITE).each(['sca-104-2024','sca-103-2024'] as const)(
  'production-shaped HTTP and isolated SQL: %s survives restart and keeps the selected method',async method => {
  const {PGlite} = await import(process.env.BM_QA_PGLITE!)
  const db = new PGlite()
  try {
    await db.exec('create role anon; create role authenticated;')
    await db.exec(await readFile(new URL('../experiments/cupping-room/deployment-storage.sql',import.meta.url),'utf8'))
    const hash = (v:string) => createHash('sha256').update(v).digest('hex')
    const rpcToken = 'a0'.repeat(32)
    await db.query('insert into bm_cupping_v1.access values($1)',[hash(rpcToken)])
    const grantSql = await readFile(new URL('../experiments/cupping-room/issue-organizer-code.sql',import.meta.url),'utf8')
    const { rows } = await db.query(grantSql)
    const grant: unknown = rows[0]?.organizer_code
    if (typeof grant !== 'string') throw new Error('Expected an organizer code from SQL')
    expect(grant).toMatch(/^[a-f0-9]{64}$/)
    expect((await db.query('select digest from bm_cupping_v1.organizers')).rows).toEqual([{digest:hash(grant)}])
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
    const descriptive = method === 'sca-103-2024'
    const run = () => cuppingDeployment({...env,...(descriptive ? {CUPPING_SCA103_ENABLED:'1'} : {})},fetcher,() => now)
    const endpoint = run()
    const auth = {origin,'content-type':'application/json','x-cupping-organizer':grant}
    expect(await (await endpoint(new Request(origin+'/api/cupping-room?path=/status'))).json()).toEqual({enabled:true,organizerCode:true,...(descriptive ? {groupMethods:['sca-103-2024','sca-104-2024']} : {})})
    const create = (headers:Record<string,string>) => endpoint(new Request(origin+'/api/cupping-room?path=/rooms',{
      method:'POST',headers,body:JSON.stringify({method,target:2,lots:['Кения','Руанда']}),
    }))
    if (descriptive) {
      const disabled = cuppingDeployment(env,fetcher,() => now)
      const rejected = await disabled(new Request(origin+'/api/cupping-room?path=/rooms',{
        method:'POST',headers:auth,body:JSON.stringify({method,target:2,lots:['Кения','Руанда']}),
      }))
      expect(rejected.status).toBe(422)
    }
    expect((await create({origin,'content-type':'application/json'})).status).toBe(403)
    const [one,two] = await Promise.all([create(auth),create(auth)])
    expect([one.status,two.status].sort()).toEqual([201,503])
    const created = await (one.status === 201 ? one : two).json()
    const path = origin+'/api/cupping-room?path=/rooms/'+created.id
    const post = (handler:ReturnType<typeof run>,act:string,key:string,data?:unknown,supportsDescription = descriptive) => handler(new Request(path+'/'+act,{
      method:'POST',headers:{origin,authorization:'Bearer '+key,...(supportsDescription ? {'x-bm-room-client':'cva-103-v1'} : {}),...(data ? {'content-type':'application/json'} : {})},
      body:data ? JSON.stringify(data) : undefined,
    }))
    if (descriptive) {
      const rejected = await post(endpoint,'join','11'.repeat(16),undefined,false)
      expect(rejected.status).toBe(409)
      expect(await rejected.json()).toEqual({code:'descriptive-client-required'})
      expect(await (await endpoint(new Request(path,{headers:{authorization:'Bearer '+created.hostKey}}))).json())
        .toMatchObject({joined:0})
    }
    expect((await post(endpoint,'join','11'.repeat(16))).status).toBe(200)
    expect((await post(endpoint,'join','22'.repeat(16))).status).toBe(200)
    expect(await (await post(run(),'start',created.hostKey)).json()).toMatchObject({joined:2,phase:'running',clock:{stageIndex:0,current:{label:'Сухой аромат'}}})
    const card = {quality:Array(8).fill(5),uneven:Array(5).fill(false),defective:Array(5).fill(false),defect:'',reviewed:true}
    const description = {intensity:[0,1,2,3,4,5,15],tags:[['Ягоды'],[],[],[]],tagGroupsReviewed:[true,false,false,false]}
    const submission = (key = '11'.repeat(16)) => new Request(path+'/submit',{
      method:'POST',headers:{origin,authorization:'Bearer '+key,'content-type':'application/json'},
      body:JSON.stringify(descriptive ? [description,description] : [card,card]),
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
    if (descriptive) {
      expect((await endpoint(submission('22'.repeat(16)))).status).toBe(200)
      const reveal = await (await post(run(),'reveal',created.hostKey)).json()
      expect(reveal).toMatchObject({revealed:true,descriptiveResults:[{
        name:'Кения',count:2,tags:expect.arrayContaining([{title:'Аромат сухой и заваренной пробы',denominator:2,frequencies:[{label:'Ягоды',count:2}]}]),
      },{name:'Руанда',count:2}]})
      expect(reveal).not.toHaveProperty('results')
    }
    const noDirect = await db.query('select public.bm_cupping_v1_replace($1,$2,$3::jsonb,$4)',[created.id,0,'{}',rpcToken])
    expect(noDirect.rows[0].bm_cupping_v1_replace).toBe(false)
    expect((await cuppingDeployment({...env,CUPPING_ENABLED:'0'},fetcher)(new Request(origin+'/api/cupping-room?path=/status'))).status).toBe(503)
  } finally { await db.close() }
},30_000)
