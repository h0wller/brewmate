import {test,expect,type Page} from '@playwright/test'
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
const origin='http://127.0.0.1:4173'
const rk='brewmate.recipes.v1',dk='brewmate.deleted.v1'
const original={id:'qa-capture-recipe',title:'Capture recipe',method:'v60',doseG:15,waterG:250,tempC:93,steps:[],createdAt:100,updatedAt:110,favorite:false,grind:{size:'medium',setting:'5',grinder:{id:'generic',future:{exact:'сохранить'}},future:{evidence:17}}}
const rawRecipe=' \n'+JSON.stringify([original],null,2)+'\n'
const rawMarker='{ "historical-recipe": 70 }'
const code=readFileSync('qa/131-raw-capture.js','utf8')
const read=(p:Page)=>p.evaluate(({rk,dk})=>({[rk]:localStorage.getItem(rk),[dk]:localStorage.getItem(dk)}),{rk,dk})
const call=(p:Page,method:string,...args:unknown[]):Promise<any>=>p.evaluate(({method,args})=>(window as any).captureLab[method](...args),{method,args})
async function lab(p:Page){
 await p.goto('/lab');await expect(p.getByRole('heading',{name:'Raw capture lab'})).toBeVisible()
 expect(new URL(p.url()).origin).toBe(origin)
 await p.evaluate(()=>{
  const writes:string[]=[];(window as any).captureWrites=writes
  for(const method of ['setItem','removeItem','clear'] as const){
   const original=(Storage.prototype as any)[method]
   ;(Storage.prototype as any)[method]=function(...args:unknown[]){
    if(this===localStorage)writes.push(method+':'+String(args[0]??''))
    return original.apply(this,args)
   }
  }
 })
 await p.addScriptTag({content:code})
}

test('actual released edit after durable capture preserves divergent source and refuses promotion',async({page,context},info)=>{
 const unexpected:string[]=[]
 await context.route('**/*',route=>{
  const u=new URL(route.request().url())
  if(u.origin!==origin||u.pathname.startsWith('/api/')){unexpected.push(u.origin+u.pathname);return route.abort()}
  return route.continue()
 })
 await context.addInitScript(({rk,dk,rawRecipe,rawMarker,origin})=>{
  if(location.origin!==origin||localStorage.getItem('__qa131_capture_seed'))return
  localStorage.setItem('__qa131_capture_seed','yes')
  localStorage.setItem(rk,rawRecipe);localStorage.setItem(dk,rawMarker)
 },{rk,dk,rawRecipe,rawMarker,origin})
 const manifest=await (await page.request.get(origin+'/__health')).json()
 expect(manifest.sha256).toBe('2095273460902b01e4c98cc0d368162ed199e1e063b938b5ad7d8aab39742ba7')
 await lab(page)
 const initial=await read(page)
 expect(initial).toEqual({[rk]:rawRecipe,[dk]:rawMarker})
 const pristine=await call(page,'capture','pristine')
 expect(pristine).toEqual({id:'pristine',slots:initial})
 const legacy=await context.newPage()
 const entry=legacy.waitForResponse(r=>new URL(r.url()).pathname===manifest.entry&&r.request().resourceType()==='script')
 await legacy.goto('/#/')
 const loadedHash=createHash('sha256').update(await (await entry).body()).digest('hex')
 expect(loadedHash).toBe(manifest.sha256)
 const favorite=legacy.locator('.card').filter({hasText:original.title}).getByRole('button',{name:'В избранное',exact:true})
 await expect(favorite).toBeVisible()
 await expect.poll(async()=> (await read(legacy))[dk]).toBe(JSON.stringify(JSON.parse(rawMarker)))
 await expect.poll(()=>read(page)).toEqual(await read(legacy))
 const before=await read(page)
 expect(before).toEqual({[rk]:rawRecipe,[dk]:JSON.stringify(JSON.parse(rawMarker))})
 expect(await call(page,'read','pristine')).toEqual(pristine)
 const mountDiagnostic=await call(page,'diagnose','pristine')
 expect(mountDiagnostic).toEqual({changed:[dk],diagnosticMatch:false,canPromote:false,reason:'source-diverged'})
 const first=await call(page,'capture','before')
 expect(first).toEqual({id:'before',slots:before})
 expect(await call(page,'diagnose','before')).toEqual({changed:[],diagnosticMatch:true,canPromote:false,reason:'no-authority-fence'})
 await favorite.click()
 await expect.poll(async()=>JSON.parse((await read(legacy))[rk]!)[0]?.favorite).toBe(true)
 const committed=await read(legacy)
 const changed=JSON.parse(committed[rk]!)[0]
 expect(changed.updatedAt).toBeGreaterThan(original.updatedAt)
 expect(changed.grind).toEqual(original.grind)
 expect(committed[dk]).toBe(before[dk])
 await legacy.close()
 await expect.poll(()=>read(page)).toEqual(committed)
 const diagnostic=await call(page,'diagnose','before')
 expect(diagnostic).toEqual({changed:[rk],diagnosticMatch:false,canPromote:false,reason:'source-diverged'})
 const second=await call(page,'capture','after')
 expect(second).toEqual({id:'after',slots:committed})
 await expect(call(page,'capture','before')).rejects.toThrow()
 expect(await call(page,'read','before')).toEqual(first)
 const writes=await page.evaluate(()=>(window as any).captureWrites)
 expect(writes).toEqual([])
 await page.close()
 const reopened=await context.newPage();await lab(reopened)
 expect(await call(reopened,'read','pristine')).toEqual(pristine)
 expect(await call(reopened,'read','before')).toEqual(first)
 expect(await call(reopened,'read','after')).toEqual(second)
 expect(await read(reopened)).toEqual(committed)
 const match=await call(reopened,'diagnose','after')
 expect(match).toEqual({changed:[],diagnosticMatch:true,canPromote:false,reason:'no-authority-fence'})
 expect(await reopened.evaluate(()=>(window as any).captureWrites)).toEqual([])
 expect(unexpected).toEqual([])
 const evidence={loadedHash,pristine,mountDiagnostic,first,second,diagnostic,match,sourceAfterReopen:await read(reopened),writes,unexpected}
 console.log('IDB_RAW_CAPTURE',JSON.stringify(evidence))
 await info.attach('evidence.json',{body:JSON.stringify(evidence,null,2),contentType:'application/json'})
})
