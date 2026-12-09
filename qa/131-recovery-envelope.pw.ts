import {test,expect,type Page} from '@playwright/test'
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
const script=readFileSync('qa/131-recovery-envelope.js','utf8')
const fixed=['recipes','cupping','beans','logs','deleted','grindchecks','photo-grind-profiles','dial-in-profiles','grinder','extraction-records'].map(s=>'brewmate.'+s+'.v1')
const draft='brewmate.active-brew.v1:orphan%2Frecipe'
const sourceBuild='33645b641cbf5b5a72da9dd5f06019d18446c997'
const fixtures:Record<string,string> = {
 [fixed[0]]:' [ {"id":"a","future":{"x":9007199254740993,"x":2},"text":"\\ud800"} ] ',
 [fixed[1]]:'null',
 [fixed[2]]:'[{"id":"b","future":{"note":"зерно"}}]',
 [fixed[3]]:'[broken journal',
 [fixed[4]]:'{"ambiguous-id":70}',
 [fixed[5]]:JSON.stringify(Array.from({length:201},(_,i)=>({id:'check-'+i,at:i,unknown:i}))),
 [fixed[6]]:'[]',
 [fixed[7]]:'{"futureVersion":99}',
 [fixed[9]]:' {"version":1,"records":[],"staged":[{"record":{"id":"r","logId":"cup"},"anchor":null}]} ',
 [draft]:'{"version":99,"recipeId":"orphan/recipe","future":true}',
 'synthetic-unrelated-key':'EXCLUDED_CANARY',
 'brewmate.synthetic-private':'EXCLUDED_PRIVATE_CANARY'
}
async function lab(p:Page){await p.goto('/');await expect(p.getByRole('heading',{name:'Synthetic IndexedDB lab'})).toBeVisible();await p.addScriptTag({content:script})}
async function call(p:Page,method:string,...args:unknown[]):Promise<any>{return p.evaluate(({method,args})=>(window as any).recoveryLab[method](...args),{method,args})}
async function setup(p:Page){await lab(p);await p.evaluate(entries=>{for(const [k,v] of Object.entries(entries))localStorage.setItem(k,v)},fixtures)}
const report=(name:string,data:unknown)=>console.log('RECOVERY_ENVELOPE',JSON.stringify({name,data}))
test('recovery: all ten raw slots and orphan draft survive actual download and clean context import',async({page,browser},info)=>{
 await setup(page)
 const envelope=await call(page,'capture','integration',sourceBuild)
 expect(envelope.payload.slots.map((s:any)=>s.key)).toEqual([...fixed,draft])
 for(const slot of envelope.payload.slots)expect(slot).toEqual(Object.hasOwn(fixtures,slot.key)?{key:slot.key,state:'present',raw:fixtures[slot.key]}:{key:slot.key,state:'absent'})
 expect(envelope.payload).toMatchObject({complete:true,atomicSource:false,canPromote:false})
 expect(JSON.stringify(envelope)).not.toContain('EXCLUDED_')
 expect(envelope.sha256).toBe(createHash('sha256').update(JSON.stringify(envelope.payload)).digest('hex'))
 const dl=page.waitForEvent('download');await call(page,'download',envelope);const file=await dl
 const path=info.outputPath('recovery.json');await file.saveAs(path)
 const text=readFileSync(path,'utf8');expect(JSON.parse(text)).toEqual(envelope)
 expect(await page.evaluate(entries=>Object.entries(entries).every(([k,v])=>localStorage.getItem(k)===v),fixtures)).toBe(true)
 const fresh=await browser.newContext({serviceWorkers:'block'})
 try{
  const p=await fresh.newPage();await lab(p)
  expect(await p.evaluate(()=>localStorage.length)).toBe(0)
  await expect(call(p,'read','recovered')).rejects.toThrow()
  await p.locator('input[type=file]').setInputFiles(path)
  await expect(p.locator('#import-status')).toHaveText('stored')
  expect(await call(p,'read','recovered')).toEqual(envelope)
  expect(await p.evaluate(()=>localStorage.length)).toBe(0)
  await p.close();const reopened=await fresh.newPage();await lab(reopened)
  expect(await call(reopened,'read','recovered')).toEqual(envelope)
  expect(await reopened.evaluate(()=>localStorage.length)).toBe(0)
 }finally{await fresh.close()}
 report('file-roundtrip',{sha256:envelope.sha256,slots:envelope.payload.slots.length,rawChecks:JSON.parse(fixtures[fixed[5]]).length,absent:fixed[8],literalNull:fixed[1],draft,canPromote:false,sourceAtomic:false})
})
test('recovery: legacy nine-slot inventory distinguishes absent from literal null',async({page})=>{
 await setup(page)
 const e=await call(page,'capture','legacy','890e4289465d6ec1156552c251a6e9375bcea1e0')
 // An unexpected extraction slot on a legacy-declared source must not be silently omitted.
 expect(e.payload.slots.map((s:any)=>s.key)).toEqual([...fixed.slice(0,9),fixed[9],draft])
 expect(e.payload.slots.find((s:any)=>s.key===fixed[1])).toEqual({key:fixed[1],state:'present',raw:'null'})
 expect(e.payload.slots.find((s:any)=>s.key===fixed[8])).toEqual({key:fixed[8],state:'absent'})
 expect(e.payload.unexpectedExtraction).toBe(true)
 await page.evaluate(k=>localStorage.removeItem(k),fixed[9])
 const clean=await call(page,'capture','legacy','890e4289465d6ec1156552c251a6e9375bcea1e0')
 expect(clean.payload.slots.map((s:any)=>s.key)).toEqual([...fixed.slice(0,9),draft])
 expect(clean.payload.unexpectedExtraction).toBe(false)
 report('legacy-inventory',{slots:clean.payload.slots.length,unexpectedExtractionPreserved:true})
})
test('recovery: unreadable slot explicit, no complete capture or promotion',async({page})=>{
 await setup(page)
 await page.evaluate(k=>{const get=Storage.prototype.getItem;Storage.prototype.getItem=function(key){if(this===localStorage&&key===k)throw new DOMException('synthetic read failure','SecurityError');return get.call(this,key)}},fixed[3])
 const e=await call(page,'capture','integration',sourceBuild)
 expect(e.payload.complete).toBe(false)
 expect(e.payload.canPromote).toBe(false)
 expect(e.payload.slots.find((s:any)=>s.key===fixed[3])).toEqual({key:fixed[3],state:'unreadable'})
 expect(e.payload.slots.find((s:any)=>s.key===fixed[2]).raw).toBe(fixtures[fixed[2]])
 await call(page,'store','partial',e)
 expect(await call(page,'read','partial')).toEqual(e)
 report('unreadable',{complete:false,canPromote:false,key:fixed[3]})
})
test('recovery: altered payload refused; no IDB overwrite or new record',async({page})=>{
 await setup(page)
 const e=await call(page,'capture','integration',sourceBuild)
 await call(page,'store','existing',e)
 const altered=structuredClone(e);altered.payload.slots[0].raw='[]'
 await expect(call(page,'store','new',altered)).rejects.toThrow('digest mismatch')
 await expect(call(page,'read','new')).rejects.toThrow()
 await expect(call(page,'store','existing',e)).rejects.toThrow()
 expect(await call(page,'read','existing')).toEqual(e)
 report('digest-refusal',{changedPayloadRefused:true,existingUnchanged:true})
})
test('recovery: nonallowlisted entry refused even with recomputed checksum',async({page})=>{
 await setup(page)
 const e=await call(page,'capture','integration',sourceBuild)
 e.payload.slots.push({key:'synthetic-unrelated-key',state:'present',raw:'EXCLUDED_CANARY'})
 e.sha256=createHash('sha256').update(JSON.stringify(e.payload)).digest('hex')
 await expect(call(page,'store','foreign',e)).rejects.toThrow('inventory mismatch')
 await expect(call(page,'read','foreign')).rejects.toThrow()
 report('allowlist-refusal',{foreignKeyRefused:true})
})
