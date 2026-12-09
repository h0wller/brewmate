// #146: disposable-only characterization and legacy endpoint fence.
// Not a deployable migration, product activation, or #225 raw-JSON test.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHmac, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { runScopedBrowser } from './scoped-browser.mjs'
import { runConcurrentApply } from './concurrent-apply.mjs'
import { runLocalNamespace } from './local-namespace.mjs'
import { runLocalAdmission } from './local-admission.mjs'
import { runRecoveryImport } from './recovery-import.mjs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { setTimeout as sleep } from 'node:timers/promises'

const OLD = 'fb513d9c39afba40751ae77d4d765c53e1ca0a99'
const CURRENT = '3569702de02a53c09a97cbf8011045ab0d55fbe4'
const PROTECTED = 'd88440851ec340a58a23112503036e41418b033f'
const ORIGIN = 'http://127.0.0.1:4173'
const FAKE = 'https://release-safety-146.invalid'
const DELETE_APPLY = process.env.BREWMATE_QA146_CONCURRENT_DELETE === '1'
const APPLY = process.env.BREWMATE_QA146_CONCURRENT_APPLY === '1' || DELETE_APPLY
const SCOPED = process.env.BREWMATE_QA146_SCOPED_BROWSER === '1' || APPLY
const RECOVERY_IMPORT = process.env.BREWMATE_QA146_RECOVERY_IMPORT === '1'
const ADMISSION = process.env.BREWMATE_QA146_LOCAL_ADMISSION === '1' || RECOVERY_IMPORT
const LOCAL = process.env.BREWMATE_QA146_LOCAL_NAMESPACE === '1' || ADMISSION
assert.ok(!(SCOPED&&LOCAL),'choose one experiment mode')
const DB = SCOPED ? 'brewmate_release_146_scoped' : 'brewmate_release_146'
const SECRET = 'ci-only-release-146-' + randomUUID()
const SUBJECT = '11111111-1111-4111-8111-111111111111'
const logsKey = 'brewmate.logs.v1'
const recordsKey = 'brewmate.extraction-records.v1'
const deletedKey = 'brewmate.deleted.v1'
const cup = {id:'qa-146-cup',title:'QA 146 V60',method:'v60',doseG:15,waterG:250,
  tempC:92,finalG:220,steps:[{duration:30,pourTo:250}],startedAt:1,createdAt:2,updatedAt:3,durationS:150}
const recipe = {id:'qa-146-recipe',title:'QA 146 recipe',method:'v60',doseG:15,waterG:250,
  tempC:92,steps:[{duration:45,pourTo:250}],createdAt:2,updatedAt:3}
const marker = {'qa-146-retired-control':4}
const exec = (cmd,args,options={}) => execFileSync(cmd,args,{encoding:'utf8',...options}).trim()
const root = exec('git',['rev-parse','--show-toplevel'])
const git = (...args) => exec('git',['-C',root,...args])
const run = (cmd,args,options={}) => execFileSync(cmd,args,{stdio:'inherit',...options})
const docker = (...args) => exec('docker',args)
const nonce = randomUUID().slice(0,8)
const network = 'brewmate-release-146-' + nonce
const dbContainer = network + '-db'
const apiContainer = network + '-api'
const tmp = mkdtempSync(join(tmpdir(),'brewmate-release-146-'))
const oldTree = join(tmp,'old')
const currentTree = join(tmp,'current')
let server, browser, upstream
const owned = {network:false,db:false,api:false,old:false,current:false}
const enc = value => Buffer.from(JSON.stringify(value)).toString('base64url')
function token(role,sub) {
  const payload = {role,exp:Math.floor(Date.now()/1000)+3600}
  if(sub) payload.sub=sub
  const body=enc({alg:'HS256',typ:'JWT'})+'.'+enc(payload)
  return body+'.'+createHmac('sha256',SECRET).update(body).digest('base64url')
}
const anon=token('anon'), auth=token('authenticated',SUBJECT)
function sql(query) {
  assert.equal(owned.db,true)
  assert.equal(docker('inspect','--format','{{index .Config.Labels "brewmate.release146"}}',dbContainer),'yes')
  return exec('docker',['exec','-i',dbContainer,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','postgres','-d',DB],{input:query})
}
function source(ref,path) { return execFileSync('git',['-C',root,'show',ref+':'+path],{encoding:'utf8'}) }
function snapshot() {
  return JSON.parse(sql("SELECT jsonb_build_object('legacy',(SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY id),'[]') FROM public.sync s),'protected',(SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY code),'[]') FROM public.protected_dataset d),'receipts',(SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY code,operation_id),'[]') FROM protected_contract_test.operation_receipts r));"))
}
const legacyRow=(s,code)=>s.legacy.find(row=>row.id===code)
const protectedRow=(s,code)=>s.protected.find(row=>row.code===code)
async function until(label,check,ms=60000) {
  const end=Date.now()+ms
  do { try { if(await check())return } catch {} await sleep(500) } while(Date.now()<end)
  throw Error('Timed out: '+label)
}
async function request(path,jwt,method='GET',body,extra={}) {
  assert.ok(upstream.startsWith('http://127.0.0.1:'))
  const res=await fetch(upstream+path,{method,headers:{Authorization:'Bearer '+jwt,
    ...(body===undefined?{}:{'Content-Type':'application/json'}),...extra},
    ...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(15000)})
  return {status:res.status,body:await res.json()}
}
function assertDenied(result) {
  assert.ok([401,403].includes(result.status),JSON.stringify(result))
  assert.equal(result.body.code,'42501',JSON.stringify(result))
}
const stored=(page,key)=>page.evaluate(k=>JSON.parse(localStorage.getItem(k)??'null'),key)
const modules=page=>page.evaluate(()=>Array.from(document.querySelectorAll('script[type="module"][src]'),s=>s.getAttribute('src')))
async function switchBuild(version) {
  const res=await fetch(ORIGIN+'/__e2e/switch',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({version})})
  assert.ok(res.ok)
}
async function device(code, protectedClient=false) {
  const context=await browser.newContext({serviceWorkers:'block'})
  const traffic=[]
  const loss={dropNext:false,dropped:0}
  // Deny unrelated egress. Actual Supabase-js data calls reach real local
  // PostgREST; only the Supabase prefix and browser CORS are adapted.
  await context.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url())
    if(u.origin===ORIGIN)return route.continue()
    if(LOCAL)return route.abort()
    const rpc = protectedClient && ['/rest/v1/rpc/protected_read_probe','/rest/v1/rpc/protected_write_receipt_probe'].includes(u.pathname)
    if(u.origin!==FAKE||(!rpc&&u.pathname!=='/rest/v1/sync'))return route.abort()
    const headers=await req.allHeaders()
    const cors={'access-control-allow-origin':ORIGIN,'access-control-allow-methods':'GET,POST,PATCH,OPTIONS',
      'access-control-allow-headers':headers['access-control-request-headers']??'*',
      'access-control-expose-headers':'content-range,location,preference-applied'}
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers:cors})
    assert.ok(['GET','POST','PATCH'].includes(req.method()))
    const forwarded={}
    for(const key of ['authorization','apikey','content-type','prefer','x-sync-code','x-sync-expected-updated-at','accept','accept-profile','content-profile']) {
      if(headers[key]!==undefined)forwarded[key]=headers[key]
    }
    const raw=req.postDataBuffer()
    const path=u.pathname.slice('/rest/v1'.length)+u.search
    const res=await fetch(upstream+path,{method:req.method(),headers:forwarded,
      ...(raw?{body:raw}:{}),signal:AbortSignal.timeout(15000)})
    const body=Buffer.from(await res.arrayBuffer())
    let decoded
    try {decoded=JSON.parse(body.toString('utf8'))}catch {decoded=null}
    traffic.push({method:req.method(),status:res.status,code:decoded?.code,
      path,expected:forwarded['x-sync-expected-updated-at'],body:raw?JSON.parse(raw.toString('utf8')):undefined,
      ...(protectedClient&&raw?{raw:raw.toString('utf8'),reply:decoded}: {})})
    if(rpc&&u.pathname.endsWith('/protected_write_receipt_probe')&&loss.dropNext&&req.method()==='POST'){
      loss.dropNext=false;loss.dropped++;return route.abort('failed')
    }
    for(const k of ['content-type','content-range','location','preference-applied']) {
      if(res.headers.has(k))cors[k]=res.headers.get(k)
    }
    return route.fulfill({status:res.status,headers:cors,body})
  })
  await context.addInitScript(({cup,recipe,marker,code,anon,origin,fake,logsKey,deletedKey})=>{
    if(location.origin!==origin||localStorage.getItem('__qa146_seeded'))return
    localStorage.setItem(logsKey,JSON.stringify([cup]))
    localStorage.setItem('brewmate.recipes.v1',JSON.stringify([recipe]))
    localStorage.setItem(deletedKey,JSON.stringify(marker))
    localStorage.setItem('brewmate.sync.v1',JSON.stringify({url:fake,anonKey:anon,code}))
    localStorage.setItem('__qa146_seeded','yes')
  },{cup,recipe,marker,code,anon:protectedClient?auth:anon,origin:ORIGIN,fake:FAKE,logsKey,deletedKey})
  const page=await context.newPage()
  await page.goto(ORIGIN+'/#/journal/'+cup.id)
  await page.getByRole('heading',{name:cup.title}).waitFor()
  return {context,page,traffic,loss,modules:await modules(page)}
}
async function networkProof(page,online) {
  const result=await page.evaluate(async()=>{
    try {
      const r=await fetch('/__e2e/health?qa='+crypto.randomUUID(),{cache:'no-store',signal:AbortSignal.timeout(5000)})
      return {online:navigator.onLine,status:r.status}
    } catch(e) {return {online:navigator.onLine,error:e.name}}
  })
  assert.deepEqual(result,online?{online:true,status:200}:{online:false,error:'TypeError'})
}
async function sync(device,denied=false) {
  const {page}=device
  await page.goto(ORIGIN+'/#/settings')
  assert.deepEqual(await modules(page),device.modules,'document changed builds before sync')
  await page.getByRole('button',{name:/Синхронизировать/}).click()
  if(denied) {
    await page.getByText(/Недостаточно прав на запись данных синхронизации/).waitFor()
    assert.equal(await page.getByText(/Готово: данные синхронизированы/).count(),0)
  } else await page.getByText(/Готово: данные синхронизированы/).waitFor()
}
async function scenario(code,fenced) {
  await switchBuild('v1')
  const old=await device(code)
  let current
  try {
    assert.ok(old.modules.length>0)
    assert.equal(await old.page.getByRole('region',{name:'Экстракция'}).count(),0)
    await networkProof(old.page,true)
    await old.context.setOffline(true)
    await networkProof(old.page,false)
    await old.page.getByRole('button',{name:'Удалить запись'}).click()
    await old.page.waitForURL(/#\/journal$/)
    await until('legacy local deletion',async()=>JSON.stringify(await stored(old.page,logsKey))==='[]')
    const offlineLogs=await stored(old.page,logsKey), offlineDeleted=await stored(old.page,deletedKey)
    assert.ok(offlineDeleted[cup.id]>cup.updatedAt)
    assert.equal(offlineDeleted['qa-146-retired-control'],4)
    assert.equal(old.traffic.length,0,'offline device issued sync request')
    await switchBuild('v2')
    current=await device(code)
    assert.ok(current.modules.length>0)
    assert.notDeepEqual(old.modules,current.modules,'expected distinct build modules')
    const panel=current.page.getByRole('region',{name:'Экстракция'})
    await panel.getByLabel('TDS 1, %',{exact:true}).fill('1,38')
    await panel.getByRole('button',{name:'Сохранить измерение',exact:true}).click()
    await panel.getByText('Измерение сохранено на устройстве.',{exact:true}).waitFor()
    const observations=await stored(current.page,recordsKey)
    assert.equal(observations.length,1)
    assert.equal(observations[0].logId,cup.id)
    assert.deepEqual(observations[0].cupAnchor,{createdAt:cup.createdAt,startedAt:cup.startedAt})
    await sync(current)
    const written=legacyRow(snapshot(),code)
    assert.ok(written)
    assert.equal(written.data.logs.length,1)
    assert.equal(written.data.logs[0].id,cup.id)
    assert.ok(offlineDeleted[cup.id]>=written.data.logs[0].updatedAt,'fixture did not create winning legacy deletion')
    assert.deepEqual(written.data.extractionRecords,observations)
    assert.equal(written.data.deleted['qa-146-retired-control'],4)
    if(fenced) {
      // Trusted, disposable activation surrogate; existing #220 RPC fixture
      // is reused. Global legacy write freeze is intentionally stronger than
      // a per-dataset rollout and is NOT a proposed production migration.
      sql("BEGIN; INSERT INTO public.protected_dataset(code,generation,data,owner_subject) SELECT id,1,data,'"+SUBJECT+"' FROM public.sync WHERE id='"+code+"'; REVOKE INSERT, UPDATE ON public.sync FROM anon; COMMIT;")
      assert.equal(sql("SELECT has_any_column_privilege('anon','public.sync','INSERT,UPDATE') OR has_table_privilege('anon','public.sync','INSERT,UPDATE');"),'f')
      assert.deepEqual(protectedRow(snapshot(),code).data,written.data)
    }
    const before=snapshot()
    await old.context.setOffline(false)
    await networkProof(old.page,true)
    assert.deepEqual(await modules(old.page),old.modules)
    await sync(old,fenced)
    const after=snapshot()
    const writes=old.traffic.filter(x=>x.method==='PATCH')
    assert.equal(writes.length,1,'must observe actual legacy PATCH')
    assert.equal(writes[0].expected,written.updated_at,'legacy used newly read row revision')
    assert.deepEqual(writes[0].body.data.logs,[])
    assert.deepEqual(writes[0].body.data.extractionRecords,observations)
    assert.equal(writes[0].body.data.deleted[cup.id],offlineDeleted[cup.id])
    if(!fenced) {
      assert.equal(writes[0].status,200)
      const row=legacyRow(after,code)
      assert.notEqual(row.updated_at,written.updated_at)
      assert.deepEqual(row.data.logs,[])
      assert.deepEqual(row.data.extractionRecords,observations)
      assert.equal(row.data.deleted[cup.id],offlineDeleted[cup.id])
      assert.equal(row.data.deleted['qa-146-retired-control'],4)
      assert.deepEqual(after.protected,before.protected)
      assert.deepEqual(after.receipts,before.receipts)
      assert.deepEqual(after.legacy.filter(x=>x.id!==code),before.legacy.filter(x=>x.id!==code))
      console.log(JSON.stringify({phase:'legacy reconnect CHARACTERIZED (orphan)',oldModules:old.modules,currentModules:current.modules,before:written,after:row}))
      return
    }
    assertDenied({status:writes[0].status,body:{code:writes[0].code}})
    assert.deepEqual(after,before,'rejected old sync changed server state')
    assert.deepEqual(await stored(old.page,logsKey),offlineLogs)
    assert.deepEqual(await stored(old.page,deletedKey),offlineDeleted)
    // Same ordinary legacy write, directly at the real old endpoint, not
    // through the browser adapter. First-insert and old upsert are also denied.
    const rejected=await request(writes[0].path,anon,'PATCH',writes[0].body,{'x-sync-code':code,'x-sync-expected-updated-at':writes[0].expected,Prefer:'return=representation'})
    assertDenied(rejected)
    const fresh='BM-Q146-FRST-TEST'
    assertDenied(await request('/sync',anon,'POST',{id:fresh,data:written.data},{'x-sync-code':fresh,Prefer:'return=representation'}))
    assertDenied(await request('/sync?on_conflict=id',anon,'POST',{id:code,data:writes[0].body.data},{'x-sync-code':code,Prefer:'resolution=merge-duplicates,return=representation'}))
    assert.deepEqual(snapshot(),before,'direct old endpoint rejection changed server state')
    console.log(JSON.stringify({phase:'fenced legacy denied',status:writes[0].status,sqlstate:writes[0].code,unchanged:true,oldLocalRetained:true,oldModules:old.modules,currentModules:current.modules,before,after}))
    // Existing protected contract positive control, not a claim that #143
    // app runtime has switched to the protected endpoint.
    const read=await request('/rpc/protected_read_probe',auth,'POST',{p_code:code,p_contract_version:1})
    assert.equal(read.status,200)
    assert.equal(read.body.status,'ok')
    assert.deepEqual(read.body.data,written.data)
    const desired={...read.body.data,recipes:[...read.body.data.recipes,{...recipe,id:'qa-146-compatible-recipe',title:'Compatible write'}]}
    const operationId=randomUUID()
    const accepted=await request('/rpc/protected_write_receipt_probe',auth,'POST',{
      p_code:code,p_contract_version:1,p_expected_generation:read.body.generation,
      p_expected_updated_at:read.body.updated_at,p_operation_id:operationId,p_data:desired})
    assert.equal(accepted.status,200)
    assert.equal(accepted.body.status,'committed')
    assert.equal(accepted.body.committed_generation,read.body.generation+1)
    const committed=snapshot(), row=protectedRow(committed,code)
    assert.equal(row.generation,read.body.generation+1)
    assert.equal(row.updated_at,accepted.body.committed_updated_at)
    assert.notEqual(row.updated_at,read.body.updated_at)
    assert.deepEqual(row.data,desired)
    assert.deepEqual(row.data.extractionRecords,observations)
    assert.deepEqual(committed.legacy,before.legacy)
    assert.deepEqual(committed.protected.filter(x=>x.code!==code),before.protected.filter(x=>x.code!==code))
    assert.equal(committed.receipts.length,before.receipts.length+1)
    assert.deepEqual(committed.receipts.filter(x=>x.operation_id!==operationId),before.receipts)
    assert.equal(committed.receipts.find(x=>x.operation_id===operationId).code,code)
    console.log(JSON.stringify({phase:'compatible protected RPC committed',generation:row.generation,operationId,oldEndpointUnchanged:true,recordCount:row.data.extractionRecords.length}))
  } finally {await current?.context.close();await old.context.close()}
}
async function startBuildServer(){
  server=spawn(process.execPath,['scripts/e2e/pwa-server.mjs'],{cwd:currentTree,env:{...process.env,BREWMATE_E2E_BASE_DIR:oldTree},stdio:'inherit'})
  let serverFailure
  server.once('error',error=>{serverFailure=error})
  const buildDeadline=Date.now()+300000
  for(;;){
    if(serverFailure)throw serverFailure
    if(server.exitCode!==null||server.signalCode!==null)throw Error('Build server exited before readiness: '+(server.exitCode??server.signalCode))
    let ready=false
    try{ready=(await fetch(ORIGIN+'/__e2e/health',{signal:AbortSignal.timeout(1000)})).ok}catch{}
    if(ready)break
    if(Date.now()>=buildDeadline)throw Error('Timed out: actual build server')
    await sleep(500)
  }
}
try {
  assert.equal(process.platform,'linux','use disposable Linux runner')
  for(const name of ['git',...(LOCAL?[]:['docker']),'npm'])run(name,['--version'])
  // No preexisting service at the fixed port used by the checked-in PWA harness.
  let occupied=false
  try {await fetch(ORIGIN+'/__e2e/health',{signal:AbortSignal.timeout(1000)});occupied=true}catch {}
  assert.equal(occupied,false,'PWA test port already occupied')
  for(const ref of [OLD,CURRENT,PROTECTED]) {
    try {git('cat-file','-e',ref+'^{commit}')}catch {run('git',['-C',root,'fetch','--no-tags','origin',ref])}
  }
  run('git',['-C',root,'worktree','add','--detach',oldTree,OLD]);owned.old=true
  run('git',['-C',root,'worktree','add','--detach',currentTree,CURRENT]);owned.current=true
  assert.equal(exec('git',['-C',oldTree,'rev-parse','HEAD']),OLD)
  assert.equal(exec('git',['-C',currentTree,'rev-parse','HEAD']),CURRENT)
  console.log(JSON.stringify({old:OLD,current:CURRENT,protectedFixture:PROTECTED,testCommit:git('rev-parse','HEAD')}))
  if(SCOPED){
    // Patch only our fresh detached disposable worktree, never a repository branch.
    const dest=join(currentTree,'src','sync','__qa146')
    mkdirSync(dest)
    for(const name of ['protected-stage-idb.mjs','protected-stage-idb-outbox.mjs']){
      writeFileSync(join(dest,name),source(PROTECTED,'experiments/adr-t0-t1-prototype/'+name),{flag:'wx'})
    }
    writeFileSync(join(dest,'transport.ts'),readFileSync(join(root,'experiments/release-safety-146/protected-transport.ts')),{flag:'wx'})
    for(const name of ['protected-stage-idb.d.mts','protected-stage-idb-outbox.d.mts']){
      writeFileSync(join(dest,name),readFileSync(join(root,'experiments/release-safety-146',name)),{flag:'wx'})
    }
    const file=join(currentTree,'src','sync','sync.ts')
    const original=readFileSync(file,'utf8')
    assert.equal(original,source(CURRENT,'src/sync/sync.ts'))
    const anchor='export async function syncAll(cfg: SyncConfig, local: LocalSyncData | (() => LocalSyncData)): Promise<SyncData> {'
    assert.equal(original.split(anchor).length,2)
    writeFileSync(file,"import { qa146ProtectedSync } from './__qa146/transport'\n"+
      original.replace(anchor,anchor.replace('function syncAll','function legacySyncAll'))+
      '\n'+anchor+'\n  return qa146ProtectedSync(cfg, local, syncWithStore)\n}\n')
    const settings=join(currentTree,'src','SyncSettings.tsx')
    let settingsSource=readFileSync(settings,'utf8')
    assert.equal(settingsSource,source(CURRENT,'src/SyncSettings.tsx'))
    const edits=[
      ["      const result = await runSync({","      let confirmed: SyncData | undefined\n      let observationDrift = false\n      const result = await runSync({"],
      ["        fetchMerged: () => syncAll(c, readLocal),","        fetchMerged: async () => (confirmed = await syncAll(c, readLocal)),"],
      ["        onMerged: merged => onMerged(readLocalSyncData(merged)),","        onMerged: merged => {\n          const fresh = readLocalSyncData(merged)\n          observationDrift = qa146ObservationDrift(merged, fresh)\n          onMerged(fresh)\n        },"],
      ["      setMsg(result.message)","      const finalized = !result.apply || (confirmed !== undefined && await qa146MarkApplied(confirmed))\n      const message = result.apply && observationDrift ? result.message.replace('✅ Готово: данные синхронизированы с сервером и сохранены на устройстве.', '⚠️ Серверная синхронизация завершена для подтверждённой операции. Состояние локальных измерений отличается от подтверждённого сервером; новые локальные изменения не синхронизированы. Повторите синхронизацию.') : result.message\n      setMsg(finalized ? message : '⚠️ Серверная синхронизация завершена, но локальное подтверждение операции не сохранено. Повторите синхронизацию.' + (observationDrift ? ' Состояние локальных измерений отличается от подтверждённого сервером.' : ''))"]
    ]
    for(const [from,to] of edits){assert.equal(settingsSource.split(from).length,2);settingsSource=settingsSource.replace(from,to)}
    if(APPLY){
      const lock='        withLocalMutation: withJournalMutation,'
      assert.equal(settingsSource.split(lock).length,2)
      // Test-only scheduling seam: pause after transport returns, before
      // the actual local mutation lock is acquired. No write-path mock.
      settingsSource=settingsSource.replace(lock,`        withLocalMutation: async operation => {
          if (document.documentElement.dataset.qa146PauseApply === 'yes') {
            delete document.documentElement.dataset.qa146PauseApply
            document.documentElement.dataset.qa146ApplyWaiting = 'yes'
            await new Promise<void>(resolve => document.addEventListener('qa146-resume-apply', () => resolve(), { once: true }))
            delete document.documentElement.dataset.qa146ApplyWaiting
          }
          return withJournalMutation(operation)
        },`)
    }
    writeFileSync(settings,"import { qa146MarkApplied, qa146ObservationDrift } from './sync/__qa146/transport'\n"+settingsSource)
    console.log('QA-only current worktree transport wired; not the unchanged #143 artifact')
  }
  if(LOCAL){
    // Test-only namespace for four already-preseeded collections. No
    // automatic copy, marker activation, fallback or production migration.
    const keys=['brewmate.recipes.v1',logsKey,deletedKey,recordsKey]
    // Refuse to silently omit a direct runtime reference outside the
    // known storage module. Inventory the pinned source, not a local guess.
    const references=exec('git',['-C',currentTree,'grep','-l','-F',...keys.flatMap(key=>['-e',key]),'--','src'])
      .split('\n').filter(Boolean)
    const runtime=references.filter(path=>!/(?:\.test|\.spec)\.[cm]?[jt]sx?$/.test(path)&&!path.includes('/__tests__/'))
    console.log(JSON.stringify({phase:'namespace literal inventory',references,runtime}))
    const audited={
      'src/App.tsx':[logsKey,deletedKey], // error-report labels, not storage writes
      'src/extraction/ExtractionPanel.tsx':[logsKey,deletedKey], // storage-event subscription
      'src/storage.ts':keys, // authoritative storage-key declarations
    }
    assert.deepEqual(runtime,Object.keys(audited),'unexpected direct storage-key runtime references; audit before patching')
    for(const [path,expectedKeys] of Object.entries(audited)){
      const file=join(currentTree,path)
      let original=readFileSync(file,'utf8')
      assert.equal(original,source(CURRENT,path))
      for(const key of keys){
        const literal="'"+key+"'"
        assert.equal(original.split(literal).length,expectedKeys.includes(key)?2:1,'unexpected key occurrence in '+path+': '+key)
        if(expectedKeys.includes(key))original=original.replace(literal,"'qa146.protected."+key+"'")
      }
      writeFileSync(file,original)
    }
    assert.deepEqual(exec('git',['-C',currentTree,'diff','--name-only']).split('\n'),Object.keys(audited))
    assert.equal(exec('git',['-C',oldTree,'status','--porcelain']),'')
    console.log('QA-only four-key namespace in disposable current worktree; old build unchanged; no migration')
  }
  if(ADMISSION){
    // Separate recovery-only build: do NOT import/mount App before a
    // validated positive admission contract exists. The other experiment
    // modes retain their previously reviewed bootstrap and assertions.
    const entry=join(currentTree,'src','main.tsx')
    assert.equal(readFileSync(entry,'utf8'),source(CURRENT,'src/main.tsx'))
    const gate=join(currentTree,'src','__qa146_local_recovery.ts')
    writeFileSync(gate,readFileSync(join(root,'experiments/release-safety-146/local-recovery.ts')),{flag:'wx'})
    writeFileSync(entry,"import './index.css'\nimport { mountRecoveryOnly } from './__qa146_local_recovery'\nmountRecoveryOnly()\n")
    console.log('QA-only recovery bootstrap; writable App deliberately unavailable pending verified activation contract')
  }
  for(const cwd of [oldTree,currentTree])run('npm',['ci'],{cwd})
  run('npm',['exec','--','playwright','install','--with-deps','chromium'],{cwd:currentTree})
  const {chromium}=createRequire(join(currentTree,'package.json'))('@playwright/test')
  if(LOCAL){
    await startBuildServer()
    browser=await chromium.launch()
    const harness={device,switchBuild,stored,modules,until,logsKey,recordsKey,deletedKey,cup,recipe,ORIGIN}
    if(RECOVERY_IMPORT)await runRecoveryImport(harness)
    else if(ADMISSION)await runLocalAdmission(harness)
    else await runLocalNamespace(harness)
  }else{
  docker('network','create',network);owned.network=true
  docker('run','-d','--name',dbContainer,'--label','brewmate.release146=yes','--network',network,
    '-e','POSTGRES_USER=postgres','-e','POSTGRES_PASSWORD=ci-only-release-146','-e','POSTGRES_DB='+DB,'postgres:17.6-alpine');owned.db=true
  await until('disposable PostgreSQL',()=>sql('SELECT 1;')==='1')
  assert.equal(sql('SELECT current_database();'),DB)
  sql(source(CURRENT,'supabase/tests/integration/postgrest_bootstrap.sql'))
  for(const name of ['20261123213157_sync_rls_by_code.sql','20261130165000_enforce_sync_cas_write.sql','20261130192000_restrict_sync_client_privileges.sql','20261201120000_harden_sync_cas_write.sql','20261201130000_revoke_service_role_sync_destructive.sql','20261203063600_optimize_sync_rls_initplan.sql']) {
    sql(source(CURRENT,'supabase/migrations/'+name))
  }
  const fixture='supabase/tests/integration/'
  sql(source(PROTECTED,fixture+'protected_dataset_fixture.sql'))
  sql(['protected_shared_transition.sql','protected_extraction_transition.sql','protected_retirement_transition.sql','protected_guarded_write.sql','protected_http_write_fixture.sql'].map(name=>source(PROTECTED,fixture+name)).join('\n'))
  if(SCOPED){
    // Reuse the exact DDL from the accepted scoped SQL probe, excluding its
    // sequential test cases and fault-only CHECK. Do not repeat those tests.
    const fixtureSQL=readFileSync(join(root,'experiments/release-safety-146/scoped-check.sql'),'utf8')
    const boundary='-- Inject failure after protected INSERT'
    assert.equal(fixtureSQL.split(boundary).length,2)
    sql("SET qa.release146_scoped='yes';\n"+fixtureSQL.split(boundary)[0]+"\nCOMMIT;")
  }
  docker('run','-d','--name',apiContainer,'--network',network,'-p','127.0.0.1::3000',
    '-e','PGRST_DB_URI=postgres://authenticator:ci-only-authenticator-password@'+dbContainer+':5432/'+DB,
    '-e','PGRST_DB_SCHEMAS=public','-e','PGRST_DB_ANON_ROLE=anon','-e','PGRST_JWT_SECRET='+SECRET,'postgrest/postgrest:v14.17');owned.api=true
  upstream='http://'+docker('port',apiContainer,'3000/tcp')
  assert.match(upstream,/^http:\/\/127\.0\.0\.1:\d+$/)
  await until('disposable PostgREST',async()=>(await fetch(upstream+'/',{signal:AbortSignal.timeout(1000)})).ok)
  await startBuildServer()
  browser=await chromium.launch()
  if(SCOPED){
    const harness={sql,snapshot,legacyRow,protectedRow,device,switchBuild,networkProof,sync,stored,modules,until,logsKey,recordsKey,deletedKey,cup,SUBJECT,ORIGIN}
    if(APPLY)await runConcurrentApply(harness,DELETE_APPLY?'deletion':'measurement')
    else await runScopedBrowser(harness)
  }else{
    await scenario('BM-Q146-BASE-TEST',false)
    await scenario('BM-Q146-GARD-TEST',true)
    console.log('PASS #146 isolated fixture: actual old reconnect orphan characterized; global legacy ACL freeze rejects old and direct writes; existing protected RPC commits. NOT release acceptance.')
  }
  }
} finally {
  await browser?.close()
  if(server&&server.exitCode===null){server.kill('SIGTERM');await Promise.race([new Promise(resolve=>server.once('exit',resolve)),sleep(5000)])}
  if(owned.api)run('docker',['rm','-f',apiContainer])
  if(owned.db)run('docker',['rm','-f',dbContainer])
  if(owned.network)run('docker',['network','rm',network])
  if(owned.old)run('git',['-C',root,'worktree','remove','--force',oldTree])
  if(owned.current)run('git',['-C',root,'worktree','remove','--force',currentTree])
  rmSync(tmp,{recursive:true,force:true})
}
