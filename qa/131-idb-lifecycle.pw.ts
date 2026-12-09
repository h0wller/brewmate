import { test, expect, chromium, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const code = readFileSync('qa/131-idb-spike.js','utf8')
const origin = 'http://127.0.0.1:4173'
const A = {kind:'recipe',id:'A',revision:1,title:'Original',grind:{future:{raw:'keep exact'}}}
const B = {kind:'recipe',id:'B',revision:1,title:'Retire'}
const D = {kind:'recipe',id:'D',revision:3}
const dbName = 'brewmate-qa-131-synthetic'
async function open(p:Page){
 await p.goto(origin)
 await expect(p.getByRole('heading',{name:'Synthetic IndexedDB lab'})).toBeVisible()
 expect(new URL(p.url()).origin).toBe(origin)
 await p.addScriptTag({content:code})
}
async function call(p:Page,method:string,...args:unknown[]):Promise<any>{
 return p.evaluate(({method,args})=>(window as any).spike[method](...args),{method,args})
}
const report=(name:string,details:unknown)=>console.log('IDB_LIFECYCLE',JSON.stringify({name,details}))

test('lifecycle: committed records survive persistent profile browser shutdown and relaunch',async()=>{
 const profile=await mkdtemp(join(tmpdir(),'bm-idb-131-'))
 let first:Awaited<ReturnType<typeof chromium.launchPersistentContext>>|undefined
 let second:typeof first
 try {
  first=await chromium.launchPersistentContext(profile,{headless:true,serviceWorkers:'block'})
  await first.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort())
  const p=first.pages()[0]??await first.newPage();await open(p)
  await call(p,'seed',[A,B],[D])
  expect(await call(p,'edit','recipe','A',1,{title:'Committed title'})).toMatchObject({status:'committed'})
  expect(await call(p,'remove','recipe','B',1,null,false)).toMatchObject({status:'committed'})
  const before=await call(p,'snapshot')
  expect(before).toEqual({rows:[{...A,revision:2,title:'Committed title'}],markers:[{kind:'recipe',id:'B',revision:2},D]})
  // A persistent context owns its browser process; close shuts it down.
  await first.close()
  first=undefined
  second=await chromium.launchPersistentContext(profile,{headless:true,serviceWorkers:'block'})
  await second.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort())
  const reopened=second.pages()[0]??await second.newPage();await open(reopened)
  const after=await call(reopened,'snapshot')
  expect(after).toEqual(before)
  report('persistent-profile-relaunch',{sameProfile:true,origin,before,after,shutdown:'graceful'})
 }finally{await second?.close();await first?.close();await rm(profile,{recursive:true,force:true})}
})

test('lifecycle: blocked upgrade waits for real old connection and preserves records',async({page,context})=>{
 await open(page);await call(page,'seed',[A,B],[D])
 const before=await call(page,'snapshot')
 await page.evaluate(name=>new Promise<void>((resolve,reject)=>{
  const r=indexedDB.open(name,1)
  r.onerror=()=>reject(r.error)
  r.onsuccess=()=>{const db=r.result;(window as any).heldDB=db;(window as any).versionChanges=[];db.onversionchange=e=>(window as any).versionChanges.push({old:e.oldVersion,next:e.newVersion});resolve()}
 }),dbName)
 const sibling=await context.newPage();await open(sibling)
 // Launch the request without waiting for it; observe the actual blocked event.
 await sibling.evaluate(name=>{
  const events:string[]=[];(window as any).upgradeEvents=events
  const r=indexedDB.open(name,2)
  r.onblocked=()=>events.push('blocked')
  r.onupgradeneeded=()=>{events.push('upgrade');r.result.createObjectStore('researchOnly',{keyPath:'id'})}
  r.onerror=()=>events.push('error:'+r.error?.name)
  r.onsuccess=()=>{events.push('success');(window as any).upgraded=r.result}
 },dbName)
 await expect.poll(()=>sibling.evaluate(()=>(window as any).upgradeEvents)).toEqual(['blocked'])
 await expect.poll(()=>page.evaluate(()=>(window as any).versionChanges)).toEqual([{old:1,next:2}])
 const oldSnapshot=await page.evaluate(()=>new Promise((resolve,reject)=>{
  const db=(window as any).heldDB as IDBDatabase,t=db.transaction(['rows','markers'],'readonly')
  const rows=t.objectStore('rows').getAll(),markers=t.objectStore('markers').getAll()
  t.oncomplete=()=>resolve({version:db.version,rows:rows.result,markers:markers.result})
  t.onabort=()=>reject(t.error)
 }))
 expect(oldSnapshot).toEqual({version:1,...before})
 await page.evaluate(()=>(window as any).heldDB.close())
 await expect.poll(()=>sibling.evaluate(()=>(window as any).upgradeEvents)).toEqual(['blocked','upgrade','success'])
 const after=await sibling.evaluate(()=>new Promise((resolve,reject)=>{
  const db=(window as any).upgraded as IDBDatabase,t=db.transaction(['rows','markers','researchOnly'],'readonly')
  const rows=t.objectStore('rows').getAll(),markers=t.objectStore('markers').getAll(),extra=t.objectStore('researchOnly').getAll()
  t.oncomplete=()=>{resolve({version:db.version,rows:rows.result,markers:markers.result,extra:extra.result});db.close()}
  t.onabort=()=>reject(t.error)
 }))
 expect(after).toEqual({version:2,...before,extra:[]})
 report('blocked-upgrade',{before,oldSnapshot,after,events:['blocked','upgrade','success']})
})

test('lifecycle: aborted versionchange restores old schema and both data stores',async({page,context})=>{
 await open(page);await call(page,'seed',[A,B],[D]);const before=await call(page,'snapshot')
 const result=await page.evaluate(name=>new Promise((resolve,reject)=>{
  const events:string[]=[]
  const r=indexedDB.open(name,2)
  r.onblocked=()=>reject(new Error('unexpected blocked'))
  r.onupgradeneeded=()=>{
   events.push('upgrade');const db=r.result,t=r.transaction!
   db.createObjectStore('researchOnly',{keyPath:'id'})
   const marker=t.objectStore('markers').put({kind:'recipe',id:'A',revision:2})
   marker.onsuccess=()=>{
    events.push('marker-request')
    const row=t.objectStore('rows').delete(['recipe','A'])
    row.onsuccess=()=>{events.push('row-request');t.abort()}
   }
  }
  r.onsuccess=()=>{r.result.close();reject(new Error('aborted upgrade succeeded'))}
  r.onerror=()=>resolve({error:r.error?.name,events})
 }),dbName)
 expect(result).toEqual({error:'AbortError',events:['upgrade','marker-request','row-request']})
 await page.close();const reopened=await context.newPage();await open(reopened)
 const after=await call(reopened,'snapshot')
 expect(after).toEqual(before)
 const schema=await reopened.evaluate(name=>new Promise((resolve,reject)=>{
  const r=indexedDB.open(name,1)
  r.onerror=()=>reject(r.error)
  r.onsuccess=()=>{resolve({version:r.result.version,stores:Array.from(r.result.objectStoreNames)});r.result.close()}
 }),dbName)
 expect(schema).toEqual({version:1,stores:['markers','rows']})
 report('versionchange-abort',{before,after,schema,result})
})
