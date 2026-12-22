import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
const recipe = { id:'fresh-recipe', title:'Synthetic A recipe', method:'v60', doseG:15, waterG:250, tempC:93, steps:[{duration:20,pourTo:50}], createdAt:100, updatedAt:200 }
const log = { id:'fresh-cup', title:'Synthetic A cup', method:'v60', doseG:15, waterG:250, tempC:93, steps:[], startedAt:100,durationS:120,createdAt:220,updatedAt:220 }
const recipesKey='brewmate.recipes.v1', logsKey='brewmate.logs.v1', cuppingKey='brewmate.cupping.v1'

test.use({serviceWorkers:'block'})
test.beforeEach(async({request})=>{expect((await request.post('/__e2e/switch',{data:{version:'v1'}})).ok()).toBe(true)})

test('F4 export must contain an acknowledged recipe written after Settings opened in another tab',async ({page,context},info)=>{
  await page.goto('/#/settings')
  await expect(page.getByRole('heading',{name:'Настройки',exact:true})).toBeVisible()
  const writer=await context.newPage();await writer.goto('/#/recipes')
  await writer.evaluate(({key,recipe})=>localStorage.setItem(key,JSON.stringify([recipe])),{key:recipesKey,recipe})
  expect(await page.evaluate(key=>JSON.parse(localStorage.getItem(key)!),recipesKey)).toEqual([recipe])
  const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('region',{name:'Резервная копия'}).getByRole('button',{name:'Скачать копию',exact:true}).click()])
  const filename=info.outputPath('f4-export.json');await download.saveAs(filename)
  const saved=JSON.parse(await readFile(filename,'utf8'))
  console.log('F4 observed',JSON.stringify({stored:[recipe.id],backup:saved.recipes?.map((row:any)=>row.id)}))
  expect(saved.recipes).toEqual(expect.arrayContaining([expect.objectContaining({id:recipe.id})]))
})

test('F1 sync must retain a fresh journal cup written by another tab after Settings opened',async ({page,context})=>{
  await context.addInitScript(()=>{ if(!localStorage.getItem('qa-f1-seeded')){localStorage.setItem('brewmate.sync.v1',JSON.stringify({url:'https://sync.example',anonKey:'synthetic-key',code:'BM-TEST-TEST-TEST'}));localStorage.setItem('brewmate.logs.v1','[]');localStorage.setItem('qa-f1-seeded','1')} })
  const writes:any[]=[]
  await page.route('**/rest/v1/sync*',async route=>{
    const method=route.request().method();const headers={'access-control-allow-origin':'*','access-control-allow-methods':'GET,PATCH,OPTIONS','access-control-allow-headers':route.request().headers()['access-control-request-headers']??'*'}
    if(method==='OPTIONS')return route.fulfill({status:204,headers})
    if(method==='GET')return route.fulfill({json:[{data:{logs:[],recipes:[],deleted:{}},updated_at:'2026-01-01T00:00:00.000Z'}],headers})
    if(method==='PATCH'){writes.push(route.request().postDataJSON().data);return route.fulfill({json:[{id:'BM-TEST-TEST-TEST'}],headers})}
    return route.abort()
  })
  await page.goto('/#/settings');await expect(page.getByRole('button',{name:'Обновить журнал'})).toBeEnabled()
  const writer=await context.newPage();await writer.goto('/#/journal');await writer.evaluate(({key,log})=>localStorage.setItem(key,JSON.stringify([log])),{key:logsKey,log})
  expect(await page.evaluate(key=>JSON.parse(localStorage.getItem(key)!),logsKey)).toEqual([log])
  await page.getByRole('button',{name:'Обновить журнал'}).click()
  await expect(page.getByText(/^✅ Готово: данные синхронизированы/)).toBeVisible()
  const after=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)!),logsKey)
  console.log('F1 observed',JSON.stringify({prior:[log.id],after:after.map((row:any)=>row.id),remote:writes.map(row=>row.logs?.map((cup:any)=>cup.id))}))
  expect(after).toEqual(expect.arrayContaining([expect.objectContaining({id:log.id})]))
  expect(writes[0].logs).toEqual(expect.arrayContaining([expect.objectContaining({id:log.id})]))
})


test('F1 changes during remote response abort local apply with fresh bytes intact',async({page,context})=>{
  await context.addInitScript(()=>{if(!localStorage.getItem('qa-f1-seeded')){localStorage.setItem('brewmate.sync.v1',JSON.stringify({url:'https://sync.example',anonKey:'synthetic-key',code:'BM-TEST-TEST-TEST'}));localStorage.setItem('brewmate.logs.v1','[]');localStorage.setItem('qa-f1-seeded','1')}})
  let release!:()=>void; const wait=new Promise<void>(resolve=>{release=resolve})
  let remoteConfirmed=false;let patchStarted=false
  await page.route('**/rest/v1/sync*',async route=>{
    const method=route.request().method();const headers={'access-control-allow-origin':'*','access-control-allow-methods':'GET,PATCH,OPTIONS','access-control-allow-headers':route.request().headers()['access-control-request-headers']??'*'}
    if(method==='OPTIONS')return route.fulfill({status:204,headers})
    if(method==='GET')return route.fulfill({json:[{data:{logs:[],recipes:[],deleted:{}},updated_at:'2026-01-01T00:00:00.000Z'}],headers})
    if(method==='PATCH'){patchStarted=true;await wait;remoteConfirmed=true;return route.fulfill({json:[{id:'BM-TEST-TEST-TEST'}],headers})}
    return route.abort()
  })
  await page.goto('/#/settings');await page.getByRole('button',{name:'Обновить журнал'}).click();await expect.poll(()=>patchStarted).toBe(true)
  const writer=await context.newPage();await writer.goto('/#/journal');await writer.evaluate(({key,log})=>localStorage.setItem(key,JSON.stringify([log])),{key:logsKey,log})
  release();await expect(page.getByText(/Серверная синхронизация завершена, но локальное применение остановлено/)).toBeVisible();expect(remoteConfirmed).toBe(true)
  expect(await page.evaluate(key=>JSON.parse(localStorage.getItem(key)!),logsKey)).toEqual([log])
})

test('F4 rejects normal export of corrupt section, labels explicit memory copy incomplete',async({page,context},info)=>{
  const raw='{protected-corrupt-cupping'
  await context.addInitScript(({key,raw})=>{if(!localStorage.getItem('qa-cupping-seeded')){localStorage.setItem(key,raw);localStorage.setItem('qa-cupping-seeded','1')}},{key:cuppingKey,raw})
  await page.goto('/#/settings');const section=page.getByRole('region',{name:'Резервная копия'});let downloaded=false;page.on('download',()=>{downloaded=true})
  await section.getByRole('button',{name:'Скачать копию',exact:true}).click();await expect(section.getByText(/Полная копия не создана/)).toBeVisible();expect(downloaded).toBe(false)
  const [file]=await Promise.all([page.waitForEvent('download'),section.getByRole('button',{name:'Скачать отдельную копию из памяти'}).click()]);await file.saveAs(info.outputPath('memory.json'))
  await expect(section.getByText(/Копия из памяти/)).toBeVisible();expect(await page.evaluate(k=>localStorage.getItem(k),cuppingKey)).toBe(raw)
})
