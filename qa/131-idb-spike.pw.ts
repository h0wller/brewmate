import { test, expect, type Page, type BrowserContext } from '@playwright/test'
import { readFileSync } from 'node:fs'
const code=readFileSync('qa/131-idb-spike.js','utf8')
const A={kind:'recipe',id:'A',revision:1,title:'A',favorite:false,grind:{setting:'5',future:{exact:'keep'}},future:{proof:[1,2,3]}}
const B={kind:'recipe',id:'B',revision:1,title:'B'}
const C={kind:'recipe',id:'C',revision:1,title:'C'}
const D={kind:'recipe',id:'D',revision:3}
async function open(p:Page){await p.goto('/');await expect(p.getByRole('heading',{name:'Synthetic IndexedDB lab'})).toBeVisible();expect(await p.evaluate(()=>location.origin)).toBe('http://127.0.0.1:4173');await p.addScriptTag({content:code})}
async function call(p:Page,method:string,...args:unknown[]):Promise<any>{return p.evaluate(({method,args})=>(window as any).spike[method](...args),{method,args})}
async function setup(p:Page,c:BrowserContext){await c.route('**/*',r=>new URL(r.request().url()).origin==='http://127.0.0.1:4173'?r.continue():r.abort());await open(p);await call(p,'seed',[A,B],[D])}
async function fresh(p:Page,q:Page|undefined,c:BrowserContext){await p.close();if(q)await q.close();const n=await c.newPage();await open(n);return n}
const row=(s:any,id:string)=>s.rows.find((r:any)=>r.id===id)
const marker=(s:any,id:string)=>s.markers.find((r:any)=>r.id===id)
const report=(name:string,details:unknown)=>console.log('IDB_EVIDENCE',JSON.stringify({name,details}))
for(const boundary of ['marker','row']){
 test('rollback invariant after '+boundary+' request',async({page,context})=>{
  await setup(page,context);const before=await call(page,'snapshot')
  const result=await call(page,'remove','recipe','A',1,boundary,process.env.QA_SPLIT_CONTROL==='1')
  expect(result.status).toBe('aborted');expect(result.markerRequestSucceeded).toBe(true)
  if(boundary==='row')expect(result.rowRequestSucceeded).toBe(true)
  const after=await call(await fresh(page,undefined,context),'snapshot')
  report('rollback-'+boundary,{before,after,result});expect(after,'ROLLBACK_INVARIANT').toEqual(before)
 })
}
test('same revision concurrent edits: one commit one conflict',async({page,context})=>{
 await setup(page,context);const sibling=await context.newPage();await open(sibling)
 expect(row(await call(page,'snapshot'),'A').revision).toBe(1);expect(row(await call(sibling,'snapshot'),'A').revision).toBe(1)
 const results=await Promise.all([call(page,'edit','recipe','A',1,{title:'first'}),call(sibling,'edit','recipe','A',1,{title:'second'})])
 expect(results.map(r=>r.status).sort()).toEqual(['committed','conflict'])
 const after=await call(await fresh(page,sibling,context),'snapshot')
 expect(row(after,'A')).toEqual({...A,revision:2,title:results.find(r=>r.status==='committed').row.title})
 expect(row(after,'B')).toEqual(B);expect(marker(after,'D')).toEqual(D);report('same-revision',{results,after})
})
test('unrelated edits retain both records and unknown fields',async({page,context})=>{
 await setup(page,context);const sibling=await context.newPage();await open(sibling)
 const results=await Promise.all([call(page,'edit','recipe','A',1,{favorite:true}),call(sibling,'edit','recipe','B',1,{title:'changed'})])
 expect(results.map(r=>r.status)).toEqual(['committed','committed'])
 const after=await call(await fresh(page,sibling,context),'snapshot')
 expect(row(after,'A')).toEqual({...A,revision:2,favorite:true});expect(row(after,'B')).toEqual({...B,revision:2,title:'changed'});expect(marker(after,'D')).toEqual(D);report('unrelated-edits',{results,after})
})
test('committed delete and marker survive reopen; replay refused',async({page,context})=>{
 await setup(page,context);expect((await call(page,'remove','recipe','A',1,null,false)).status).toBe('committed')
 const p=await fresh(page,undefined,context),before=await call(p,'snapshot')
 expect(row(before,'A')).toBeUndefined();expect(marker(before,'A')).toEqual({kind:'recipe',id:'A',revision:2});expect(marker(before,'D')).toEqual(D)
 expect((await call(p,'importFresh',[A])).status).toBe('conflict');expect((await call(p,'edit','recipe','A',1,{title:'replay'})).status).toBe('conflict')
 const after=await call(p,'snapshot');expect(after).toEqual(before);report('delete-replay',{before,after})
})
test('concurrent independent import and edit retain both',async({page,context})=>{
 await setup(page,context);const sibling=await context.newPage();await open(sibling)
 const results=await Promise.all([call(page,'importFresh',[C]),call(sibling,'edit','recipe','A',1,{title:'edited'})])
 expect(results.map(r=>r.status)).toEqual(['committed','committed'])
 const after=await call(await fresh(page,sibling,context),'snapshot')
 expect(row(after,'A')).toEqual({...A,revision:2,title:'edited'});expect(row(after,'B')).toEqual(B);expect(row(after,'C')).toEqual(C);expect(marker(after,'D')).toEqual(D);report('import-edit',{results,after})
})
test('batch conflict after first successful add rolls back entire import',async({page,context})=>{
 await setup(page,context);const before=await call(page,'snapshot')
 const result=await call(page,'importFresh',[C,{...B,title:'collision'}]);expect(result).toMatchObject({status:'conflict',completedAdds:1})
 const after=await call(await fresh(page,undefined,context),'snapshot');expect(after).toEqual(before);report('batch-rollback',{result,before,after})
})
test('synthetic legacy-style slot write leaves separate IndexedDB unchanged, not migrated',async({page,context})=>{
 await setup(page,context);const before=await call(page,'snapshot');const sibling=await context.newPage();await open(sibling)
 const legacy=[{...A,title:'legacy-only',revision:2}]
 await sibling.evaluate(rows=>localStorage.setItem('synthetic-legacy-recipes',JSON.stringify(rows)),legacy)
 const p=await fresh(page,sibling,context),after=await call(p,'snapshot')
 expect(after).toEqual(before);expect(await p.evaluate(()=>JSON.parse(localStorage.getItem('synthetic-legacy-recipes')!))).toEqual(legacy)
 report('separate-storage',{before,after,legacy,actualLegacyBundle:false})
})
