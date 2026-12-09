import {test,expect,type Page} from '@playwright/test'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
const origin='http://127.0.0.1:4173',path='/api/qa131-recovery'
const build='890e4289465d6ec1156552c251a6e9375bcea1e0'
const entryHash='2095273460902b01e4c98cc0d368162ed199e1e063b938b5ad7d8aab39742ba7'
const indexHash='d677c3ebc0caf2f9a6899a71455c40f10f70ec0ae73b72e718772b336702121e'
const html='<!doctype html><html lang="en"><meta charset="utf-8"><title>QA recovery</title><h1>QA inert recovery document</h1></html>'
const code=readFileSync('qa/131-recovery-envelope.js','utf8')
const fixed=['recipes','cupping','beans','logs','deleted','grindchecks','photo-grind-profiles','dial-in-profiles','grinder','extraction-records'].map(x=>'brewmate.'+x+'.v1')
const drafts=['brewmate.active-brew.v1:qa-existing','brewmate.active-brew.v1:qa-orphan']
const fixture:Record<string,string> = {
 [fixed[0]]:' [ '+JSON.stringify({id:'qa-existing',title:'QA recovery recipe',method:'v60',doseG:15,waterG:250,tempC:93,steps:[],createdAt:100,updatedAt:110,favorite:false})+' ] ',
 [fixed[1]]:'null',[fixed[2]]:'[{"id":"bean","unknown":true}]',[fixed[3]]:'[broken journal',
 [fixed[4]]:'{ "qa-tombstone": 70 }',[fixed[5]]:JSON.stringify(Array.from({length:201},(_,i)=>({id:'check-'+i,unknown:i}))),
 [fixed[6]]:'[]',[fixed[7]]:'{"version":99}',[fixed[9]]:' { "version": 99, "opaque": true } ',
 [drafts[0]]:' { "version": 99, "recipeId": "qa-existing" } ',
 [drafts[1]]:' { "version": 99, "recipeId": "qa-orphan" } ',
 'qa131-excluded':'EXCLUDED_CANARY'
}
const hash=(x:Buffer|string)=>createHash('sha256').update(x).digest('hex')
const call=(p:Page,method:string,...args:unknown[]):Promise<any>=>p.evaluate(({method,args})=>(window as any).recoveryLab[method](...args),{method,args})
const snapshot=(p:Page)=>p.evaluate(()=>Object.fromEntries(Array.from({length:localStorage.length},(_,i)=>localStorage.key(i)!).sort().map(k=>[k,localStorage.getItem(k)])))
const cachesSnapshot=(p:Page)=>p.evaluate(async()=>{
 const result:Record<string,Record<string,string>>={}
 for(const name of (await caches.keys()).sort()){
  const cache=await caches.open(name),items:Record<string,string>={}
  for(const req of await cache.keys()){
   const res=await cache.match(req)
   if(!res)throw new Error('cache entry disappeared')
   const bytes=await crypto.subtle.digest('SHA-256',await res.arrayBuffer())
   items[req.url]=Array.from(new Uint8Array(bytes)).map(x=>x.toString(16).padStart(2,'0')).join('')
  }
  result[name]=items
 }
 return result
})
for(const offlineFirst of [false,true]){
 test('excluded route: '+(offlineFirst?'offline navigation observation then online recovery':'online recovery without old App mount'),async({playwright,browser},info)=>{
  const http=await playwright.request.newContext()
  let manifest:any
  try{manifest=await (await http.get(origin+'/__health')).json()}finally{await http.dispose()}
  expect(manifest.sha256).toBe(entryHash)
  const profile=await mkdtemp(join(tmpdir(),'brewmate-qa131-excluded-'))
  const opts={baseURL:origin,serviceWorkers:'allow' as const,headless:true}
  try{
   const first=await playwright.chromium.launchPersistentContext(profile,opts)
   let before:any,cacheBefore:any
   try{
    const p=first.pages()[0]??await first.newPage()
    const entry=p.waitForResponse(r=>new URL(r.url()).pathname===manifest.entry&&r.request().resourceType()==='script')
    expect(hash(await (await p.goto('/'))!.body())).toBe(indexHash)
    expect(hash(await (await entry).body())).toBe(entryHash)
    await expect(p.locator('#root').locator('*').first()).toBeVisible()
    await p.evaluate(async()=>{await navigator.serviceWorker.ready})
    await expect.poll(()=>p.evaluate(()=>navigator.serviceWorker.controller?.scriptURL??null)).toBe(origin+'/sw.js')
    cacheBefore=await cachesSnapshot(p)
    expect(Object.values(cacheBefore).some((x:any)=>Object.values(x).includes(indexHash)&&Object.values(x).includes(entryHash))).toBe(true)
    await p.evaluate(({fixture,absent})=>{for(const [key,value] of Object.entries(fixture))localStorage.setItem(key,value);localStorage.removeItem(absent)},{fixture,absent:fixed[8]})
    before=await snapshot(p)
    for(const [k,v] of Object.entries(fixture))expect(before[k]).toBe(v)
    expect(Object.hasOwn(before,fixed[8])).toBe(false)
   }finally{await first.close()}
   const second=await playwright.chromium.launchPersistentContext(profile,opts)
   try{
    await second.addInitScript(({origin})=>{
     if(location.origin!==origin)return
     const reads=Object.fromEntries(Array.from({length:localStorage.length},(_,i)=>localStorage.key(i)!).sort().map(k=>[k,localStorage.getItem(k)]))
     const writes:unknown[]=[]
     ;(window as any).qaExcluded={reads,writes,controller:navigator.serviceWorker.controller?.scriptURL??null}
     for(const method of ['setItem','removeItem','clear'] as const){
      const native=(Storage.prototype as any)[method]
      ;(Storage.prototype as any)[method]=function(...args:unknown[]){
       if(this===localStorage)writes.push([method,String(args[0]??'')])
       return native.apply(this,args)
      }
     }
    },{origin})
    let p=second.pages()[0]??await second.newPage()
    const appResponses:string[]=[]
    second.on('response',r=>{if(new URL(r.url()).pathname===manifest.entry)appResponses.push(r.url())})
    let offlineError:string|null=null
    let offlineOutcome:'not-attempted'|'network-error'|'timeout-cancelled'='not-attempted'
    const offlineDocuments:{url:string,status:number,fromSW:boolean}[]=[]
    const offlineFailures:{url:string,error:string|null}[]=[]
    if(offlineFirst){
     p.on('response',r=>{if(r.request().resourceType()==='document')offlineDocuments.push({url:r.url(),status:r.status(),fromSW:r.fromServiceWorker()})})
     p.on('requestfailed',r=>offlineFailures.push({url:r.url(),error:r.failure()?.errorText??null}))
     await second.setOffline(true)
     try{await p.goto(path,{waitUntil:'commit',timeout:10000})}catch(e){offlineError=String(e)}
     expect(offlineError).not.toBeNull()
     if(/ERR_INTERNET_DISCONNECTED|ERR_FAILED|ERR_NETWORK_CHANGED/.test(offlineError!))offlineOutcome='network-error'
     else if(/TimeoutError/.test(offlineError!))offlineOutcome='timeout-cancelled'
     else throw new Error('Unexpected offline navigation failure: '+offlineError)
     await p.close()
     expect(offlineDocuments).toEqual([])
     expect(appResponses).toEqual([])
     await second.setOffline(false)
     p=await second.newPage()
    }
    const doc=await p.goto(path)
    expect(doc?.status()).toBe(200)
    expect(doc?.headers()['content-type']).toMatch(/^text\/html(?:;|$)/)
    const documentHash=hash(await doc!.body())
    expect(documentHash).toBe(hash(html))
    expect(documentHash).not.toBe(indexHash)
    const documentFromSW=doc!.fromServiceWorker()
    expect(new URL(p.url()).origin).toBe(origin)
    await expect(p.getByRole('heading',{name:'QA inert recovery document'})).toBeVisible()
    await expect(p.locator('#root')).toHaveCount(0)
    const observed=await p.evaluate(()=>(window as any).qaExcluded)
    expect(observed.reads).toEqual(before)
    expect(observed.controller).toBe(origin+'/sw.js')
    expect(observed.writes).toEqual([])
    await p.addScriptTag({content:code})
    const e=await call(p,'capture','legacy',build)
    expect(e.payload).toMatchObject({complete:true,unexpectedExtraction:true,atomicSource:false,canPromote:false})
    expect(e.payload.slots.map((s:any)=>s.key)).toEqual([...fixed,...drafts])
    for(const s of e.payload.slots)expect(s).toEqual(Object.hasOwn(fixture,s.key)?{key:s.key,state:'present',raw:fixture[s.key]}:{key:s.key,state:'absent'})
    expect(e.sha256).toBe(hash(JSON.stringify(e.payload)))
    expect(JSON.stringify(e)).not.toContain('EXCLUDED_CANARY')
    const downloading=p.waitForEvent('download');await call(p,'download',e)
    const file=info.outputPath('excluded-recovery.json');await (await downloading).saveAs(file)
    expect(JSON.parse(readFileSync(file,'utf8'))).toEqual(e)
    expect(await snapshot(p)).toEqual(before)
    expect(await p.evaluate(()=>(window as any).qaExcluded.writes)).toEqual([])
    expect(await cachesSnapshot(p)).toEqual(cacheBefore)
    expect(await p.evaluate(()=>navigator.serviceWorker.controller?.scriptURL)).toBe(origin+'/sw.js')
    expect(appResponses).toEqual([])
    const dest=await browser.newContext({baseURL:origin,serviceWorkers:'block'})
    try{
     const q=await dest.newPage();await q.goto(path);await q.addScriptTag({content:code})
     expect(await snapshot(q)).toEqual({})
     await expect(call(q,'read','recovered')).rejects.toThrow('missing envelope')
     await q.locator('input[type=file]').setInputFiles(file)
     await expect(q.locator('#import-status')).toHaveText('stored')
     expect(await call(q,'read','recovered')).toEqual(e)
     expect(await snapshot(q)).toEqual({})
    }finally{await dest.close()}
    const evidence={offlineFirst,offlineError,offlineOutcome,offlineDocuments,offlineFailures,explicitOfflineRefusalProven:false,build,entryHash,indexHash,documentHash,documentFromSW,controller:observed.controller,sourceUnchanged:true,sourceWrites:[],appResponses,cacheUnchanged:true,slots:e.payload.slots.length,rawChecks:201,sha256:e.sha256,canPromote:false,atomicSource:false,importExact:true}
    console.log('QA131_EXCLUDED_ROUTE',JSON.stringify(evidence))
    await info.attach('evidence.json',{body:JSON.stringify(evidence,null,2),contentType:'application/json'})
   }finally{await second.close()}
  }finally{await rm(profile,{recursive:true,force:true})}
 })
}
