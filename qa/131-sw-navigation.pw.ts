import {test,expect,type Page} from '@playwright/test'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
const origin='http://127.0.0.1:4173'
const marker='brewmate.deleted.v1'
const draft='brewmate.active-brew.v1:qa-sw-orphan'
const recipe='brewmate.recipes.v1'
const rawMarker='{ "qa-historical-recipe": 70 }'
const rawDraft=' { "version": 99, "recipeId": "qa-sw-orphan" } '
const rawRecipe=' [ '+JSON.stringify({id:'qa-sw-orphan',title:'QA SW recipe',method:'v60',doseG:15,waterG:250,tempC:93,steps:[],createdAt:100,updatedAt:110,favorite:false})+' ] '
const fixture={[marker]:rawMarker,[draft]:rawDraft,[recipe]:rawRecipe}
const hash=(x:Buffer|string)=>createHash('sha256').update(x).digest('hex')
const root=process.env.QA_LEGACY_DIST!
const expectedIndex=hash(readFileSync(join(root,'index.html')))
const expectedEntry='2095273460902b01e4c98cc0d368162ed199e1e063b938b5ad7d8aab39742ba7'
const report=(data:unknown)=>console.log('QA131_SW_NAVIGATION',JSON.stringify(data))
test('server control: /lab really is a separate inert document with SW blocked',async({browser})=>{
 const c=await browser.newContext({baseURL:origin,serviceWorkers:'block'})
 try{
  const p=await c.newPage()
  const r=await p.goto('/lab')
  expect(r?.status()).toBe(200)
  expect(r?.fromServiceWorker()).toBe(false)
  await expect(p.getByRole('heading',{name:'Raw capture lab'})).toBeVisible()
  expect(hash(await r!.body())).not.toBe(expectedIndex)
  expect(await p.evaluate(()=>navigator.serviceWorker.controller)).toBe(null)
  report({control:'server-lab',indexSha:expectedIndex,labSha:hash(await r!.body()),fromSW:false})
 }finally{await c.close()}
})
for(const offline of [false,true]){
 test('old controlling SW: '+(offline?'offline':'online')+' same-origin recovery-like navigation after profile restart',async({playwright},info)=>{
  const manifest=await (await playwright.request.newContext()).get(origin+'/__health').then(r=>r.json())
  expect(manifest.sha256).toBe(expectedEntry)
  const profile=await mkdtemp(join(tmpdir(),'brewmate-qa131-sw-'))
  const options={baseURL:origin,serviceWorkers:'allow' as const,headless:true}
  try{
   const first=await playwright.chromium.launchPersistentContext(profile,options)
   let installed:unknown
   try{
    const p=first.pages()[0]??await first.newPage()
    const entry=p.waitForResponse(r=>new URL(r.url()).pathname===manifest.entry&&r.request().resourceType()==='script')
    const doc=await p.goto('/')
    expect(hash(await doc!.body())).toBe(expectedIndex)
    expect(hash(await (await entry).body())).toBe(expectedEntry)
    await expect(p.locator('#root').locator('*').first()).toBeVisible()
    await p.evaluate(async()=>{await navigator.serviceWorker.ready})
    await expect.poll(()=>p.evaluate(()=>navigator.serviceWorker.controller?.scriptURL??null)).toBe(origin+'/sw.js')
    installed=await p.evaluate(async({entry})=>{
     const found:Record<string,string>={}
     for(const name of await caches.keys()){
      const cache=await caches.open(name)
      for(const req of await cache.keys()){
       const path=new URL(req.url).pathname
       if(path!=='/index.html'&&path!==entry)continue
       const res=await cache.match(req)
       if(!res)continue
       const digest=await crypto.subtle.digest('SHA-256',await res.arrayBuffer())
       found[path]=Array.from(new Uint8Array(digest)).map(x=>x.toString(16).padStart(2,'0')).join('')
      }
     }
     return {controller:navigator.serviceWorker.controller?.scriptURL,found}
    },{entry:manifest.entry})
    expect(installed).toMatchObject({controller:origin+'/sw.js',found:{'/index.html':expectedIndex,[manifest.entry]:expectedEntry}})
    await p.evaluate(entries=>{for(const [key,value] of Object.entries(entries))localStorage.setItem(key,value)},fixture)
    expect(await p.evaluate(keys=>Object.fromEntries(keys.map(k=>[k,localStorage.getItem(k)])),Object.keys(fixture))).toEqual(fixture)
   }finally{await first.close()}
   const second=await playwright.chromium.launchPersistentContext(profile,options)
   try{
    await second.addInitScript(({origin,keys})=>{
     if(location.origin!==origin)return
     const writes:{method:string,key:string,before:string|null,after:string|null}[]=[]
     const before=Object.fromEntries(keys.map(k=>[k,localStorage.getItem(k)]))
     ;(window as any).qaNav={before,writes,controller:navigator.serviceWorker.controller?.scriptURL??null}
     for(const method of ['setItem','removeItem','clear'] as const){
      const native=(Storage.prototype as any)[method]
      ;(Storage.prototype as any)[method]=function(...args:unknown[]){
       if(this!==localStorage)return native.apply(this,args)
       const key=String(args[0]??'')
       const previous=method==='clear'?null:localStorage.getItem(key)
       const result=native.apply(this,args)
       writes.push({method,key,before:previous,after:method==='clear'?null:localStorage.getItem(key)})
       return result
      }
     }
    },{origin,keys:Object.keys(fixture)})
    if(offline)await second.setOffline(true)
    const p=second.pages()[0]??await second.newPage()
    const entry=p.waitForResponse(r=>new URL(r.url()).pathname===manifest.entry&&r.request().resourceType()==='script')
    const doc=await p.goto('/lab')
    expect(new URL(p.url()).origin).toBe(origin)
    expect(new URL(p.url()).pathname).toBe('/lab')
    expect(doc?.fromServiceWorker()).toBe(true)
    expect(hash(await doc!.body())).toBe(expectedIndex)
    const loaded=await entry
    expect(loaded.fromServiceWorker()).toBe(true)
    expect(hash(await loaded.body())).toBe(expectedEntry)
    const initial=await p.evaluate(()=>(window as any).qaNav)
    expect(initial.before).toEqual(fixture)
    expect(initial.controller).toBe(origin+'/sw.js')
    await expect(p.locator('#root').locator('*').first()).toBeVisible()
    await expect(p.getByRole('heading',{name:'Raw capture lab'})).toHaveCount(0)
    await expect.poll(()=>p.evaluate(k=>localStorage.getItem(k),marker)).toBe(JSON.stringify(JSON.parse(rawMarker)))
    const actualOffline=await p.evaluate(async()=>{try{await fetch('/__health',{cache:'no-store'});return false}catch{return true}})
    expect(actualOffline).toBe(offline)
    const observation=await p.evaluate(keys=>({...(window as any).qaNav,after:Object.fromEntries(keys.map(k=>[k,localStorage.getItem(k)]))}),Object.keys(fixture))
    expect(observation.writes).toEqual(expect.arrayContaining([expect.objectContaining({method:'setItem',key:marker,after:JSON.stringify(JSON.parse(rawMarker))})]))
    const evidence={offline,actualOffline,installed,documentFromSW:doc!.fromServiceWorker(),entryFromSW:loaded.fromServiceWorker(),documentSha:expectedIndex,entrySha:expectedEntry,observation,gracefulRestart:true,appMounted:true,labServed:false,canPromote:false}
    report(evidence)
    await info.attach('evidence.json',{body:JSON.stringify(evidence,null,2),contentType:'application/json'})
   }finally{await second.close()}
  }finally{await rm(profile,{recursive:true,force:true})}
 })
}
