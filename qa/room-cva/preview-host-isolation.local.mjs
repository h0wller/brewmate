import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { renderPreviewHostSql,previewHostNamespace } from '../../experiments/cupping-room/preview-host-sql.mjs'

const hash=value=>createHash('sha256').update(value).digest('hex')
const engine=process.env.BM_QA_PGLITE
if(!engine)throw new Error('Provide an installed PGlite entry point using BM_QA_PGLITE (local isolated database only).')
const { PGlite }=await import(engine)

test('preview migration preserves old room RPC and data; separate token, room and grant', async()=>{
 const db=new PGlite()
 try{
  await db.exec('create role anon; create role authenticated; create schema auth; create table auth.users(id uuid primary key);')
  await db.exec(await readFile(new URL('../../experiments/cupping-room/deployment-storage.sql',import.meta.url),'utf8'))
  const legacyToken='aa'.repeat(32),previewToken='bb'.repeat(32),organizer='cc'.repeat(32),roomId='11'.repeat(16),userId='00000000-0000-4000-8000-000000000001'
  await db.query('insert into bm_cupping_v1.access values($1)',[hash(legacyToken)])
  await db.query("insert into bm_cupping_v1.organizers values ($1,now()+interval '1 hour')",[hash(organizer)])
  await db.exec('set role anon')
  assert.equal((await db.query('select public.bm_cupping_v1_create($1,$2::jsonb,$3,$4) as ok',[roomId,JSON.stringify({name:'legacy'}),hash(organizer),legacyToken])).rows[0].ok,true)
  await db.exec('reset role')
  const proc=()=>db.query("select proname,pg_get_functiondef(oid) as def,proacl from pg_proc where proname like 'bm_cupping_v1_%' order by proname")
  const oldProc=(await proc()).rows,oldRows=(await db.query('select * from bm_cupping_v1.rooms')).rows
  const sql=renderPreviewHostSql(); assert.equal(sql.includes('bm_cupping_v1'),false)
  await db.exec(sql)
  assert.deepEqual((await proc()).rows,oldProc)
  assert.deepEqual((await db.query('select * from bm_cupping_v1.rooms')).rows,oldRows)
  assert.equal((await db.query("select to_regclass('bm_cupping_v1.hosts') as r")).rows[0].r,null)
  await db.query(`insert into ${previewHostNamespace}.access values($1)`,[hash(previewToken)])
  await db.query('insert into auth.users values($1::uuid)',[userId])
  await db.exec('set role anon')
  const create=(prefix,id,state,proof,token)=>db.query(`select public.${prefix}_create($1,$2::jsonb,$3,$4) as ok`,[id,JSON.stringify(state),proof,token])
  const read=(prefix,token)=>db.query(`select public.${prefix}_read($1,$2) as data`,[roomId,token])
  // Bare synthetic identity deliberately exercised only in isolated DB,
  // matching how the application authorizes identity before calling RPC.
  const proof='host-google:'+userId+':testsub'
  assert.equal((await create(previewHostNamespace,roomId,{name:'preview'},proof,previewToken)).rows[0].ok,true)
  assert.equal((await read('bm_cupping_v1',legacyToken)).rows[0].data.state.name,'legacy')
  assert.equal((await read(previewHostNamespace,previewToken)).rows[0].data.state.name,'preview')
  await assert.rejects(read('bm_cupping_v1',previewToken),/forbidden/)
  await assert.rejects(read(previewHostNamespace,legacyToken),/forbidden/)
  await assert.rejects(create(previewHostNamespace,'22'.repeat(16),{},proof,legacyToken),/forbidden/)
  await assert.rejects(create('bm_cupping_v1','22'.repeat(16),{},proof,previewToken),/forbidden/)
  await assert.rejects(db.query(`select * from ${previewHostNamespace}.hosts`),/permission denied/)
  await db.exec('reset role')
  assert.equal((await db.query(`select count(*)::int as n from ${previewHostNamespace}.hosts`)).rows[0].n,1)
  assert.deepEqual((await db.query('select * from bm_cupping_v1.rooms')).rows,oldRows)
  const policies=(await db.query("select relname,relrowsecurity from pg_class where relnamespace=(select oid from pg_namespace where nspname=$1) and relkind='r'",[previewHostNamespace])).rows
  assert.equal(policies.length,5);assert.ok(policies.every(t=>t.relrowsecurity))
  await assert.rejects(db.exec(sql),/already exists/)
  await db.exec('rollback')
  assert.deepEqual((await proc()).rows,oldProc)
 } finally {await db.close()}
})
