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

test('raw backup preflight refuses ambiguity and numeric loss without any storage mutation', async ({ page }) => {
  const localRecipe = { ...recipe, title: 'Local verified recipe', updatedAt: 200 }
  await page.addInitScript(({ localRecipe, log }) => {
    if (!localStorage.getItem('qa-import-221-seeded')) {
      localStorage.setItem('brewmate.recipes.v1', JSON.stringify([localRecipe], null, 2))
      localStorage.setItem('brewmate.logs.v1', JSON.stringify([log], null, 2))
      localStorage.setItem('brewmate.deleted.v1', '{"deleted-cup":100}')
      localStorage.setItem('qa-import-221-seeded', '1')
    }
  }, {localRecipe, log})
  await page.goto('/#/settings')
  const section = page.getByRole('region', {name:'Резервная копия'})
  await expect(section).toBeVisible()
  const snapshot = () => page.evaluate(() => Object.fromEntries(Object.keys(localStorage)
    .filter(key => key.startsWith('brewmate.')).sort().map(key => [key, localStorage.getItem(key)])))
  const before = await snapshot()
  // Count actual writes, even if a subsequent write restores the same bytes.
  await page.evaluate(() => {
    const writes: string[] = []
    ;(window as unknown as {qaImportWrites: string[]}).qaImportWrites = writes
    const set = Storage.prototype.setItem, remove = Storage.prototype.removeItem
    Storage.prototype.setItem = function(key, value) { if (this === localStorage && key.startsWith('brewmate.')) writes.push(key); return set.call(this, key, value) }
    Storage.prototype.removeItem = function(key) { if (this === localStorage && key.startsWith('brewmate.')) writes.push(key); return remove.call(this, key) }
  })
  const incoming = JSON.stringify({...recipe, title:'Unsafe replacement', updatedAt:300})
  const cases: { text:string; error:RegExp }[] = [
    { text:`{"recipes":[${incoming.slice(0,-1)},"\\u0074itle":"forged"}]}`, error:/дублирующиеся ключи/ },
    { text:`{"recipes":[${incoming}],"deleted":{"fresh-cup":9007199254740993}}`, error:/точность/ },
    { text:`{"recipes":[${incoming}],"deleted":{"fresh-cup":1000,"fresh-cup":1}}`, error:/дублирующиеся ключи/ },
    { text:`{"recipes":[${incoming}],"deleted":{"fresh-cup":1e-400}}`, error:/точность/ },
    { text:`{"recipes":[${incoming}],"deleted":{"fresh-cup":"1000"}}`, error:/некорректным полем «deleted»/ },
    { text:`{"recipes":[${incoming.replace('"updatedAt":300','"updatedAt":null')}]}`, error:/некорректным полем «updatedAt»/ },
  ]
  const upload = async (text:string) => {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), section.getByRole('button',{name:'Загрузить из файла'}).click()])
    await chooser.setFiles({name:'synthetic-221.json',mimeType:'application/json',buffer:Buffer.from(text)})
  }
  for (const [i, sample] of cases.entries()) {
    // Consecutive cases have different error messages: a previous status cannot satisfy the next check.
    await upload(sample.text)
    await expect(section.getByRole('status'),`case ${i}`).toContainText(sample.error)
    expect(await snapshot(),`bytes after case ${i}`).toEqual(before)
    expect(await page.evaluate(() => (window as unknown as {qaImportWrites:string[]}).qaImportWrites),`writes after case ${i}`).toEqual([])
  }
  // A legacy backup is still importable in the same UI after the refusals.
  const legacy = { ...recipe, id:'legacy-221', title:'Legacy unversioned recipe', updatedAt:undefined }
  await upload(JSON.stringify({recipes:[legacy],deleted:{'deleted-cup':100}}))
  await expect(section.getByRole('status')).toContainText('✅ Импорт завершён')
  const saved = await page.evaluate(key=>JSON.parse(localStorage.getItem(key)!), recipesKey)
  expect(saved).toEqual(expect.arrayContaining([localRecipe,expect.objectContaining({id:legacy.id,title:legacy.title})]))
  expect(await page.evaluate(key=>JSON.parse(localStorage.getItem(key)!), logsKey)).toEqual([log])
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.deleted.v1')!))).toEqual({'deleted-cup':100})
})

// A real browser's saved connection is a separate witness from journal bytes.
// The synthetic Data API below is fully intercepted, never a live Supabase project.
const configKey='brewmate.sync.v1'
const initialConnection={url:'https://sync.example',anonKey:'synthetic-old-key',code:'BM-OLDX-OLDX-OLDX',lastSyncAt:'2026-01-01T10:00:00.000Z'}
const incomingCup={...log,id:'old-remote-only',title:'Synthetic old remote cup',createdAt:221,updatedAt:222}

async function setupConnectionRace(page: import('@playwright/test').Page, context: import('@playwright/test').BrowserContext, enterFromBrew=false) {
  await context.addInitScript(({key,config,log})=>{
    if(!localStorage.getItem('qa-sync-config-seeded')){
      localStorage.setItem(key,JSON.stringify(config))
      localStorage.setItem('brewmate.logs.v1',JSON.stringify([log],null,2))
      localStorage.setItem('qa-sync-config-seeded','1')
    }
  },{key:configKey,config:initialConnection,log})
  let release!:()=>void
  const pause=new Promise<void>(resolve=>{release=resolve})
  let started=false, confirmed=false
  const requests:{method:string,url:string,key?:string}[]=[]
  await page.route('**/rest/v1/sync*',async route=>{
    const req=route.request()
    const method=req.method()
    const headers={'access-control-allow-origin':'*','access-control-allow-methods':'GET,PATCH,OPTIONS','access-control-allow-headers':req.headers()['access-control-request-headers']??'*'}
    if(method==='OPTIONS')return route.fulfill({status:204,headers})
    requests.push({method,url:req.url(),key:req.headers()['apikey']})
    if(method==='GET')return route.fulfill({json:[{data:{logs:[incomingCup],recipes:[],deleted:{}},updated_at:'2026-01-01T00:00:00.000Z'}],headers})
    if(method==='PATCH'){started=true;await pause;confirmed=true;return route.fulfill({json:[{id:initialConnection.code}],headers})}
    return route.abort()
  })
  if(enterFromBrew){
    await page.goto('/#/brew')
    await page.getByRole('button',{name:'Настройки',exact:true}).click()
  }else await page.goto('/#/settings')
  await expect(page.getByRole('button',{name:'Обновить журнал'})).toBeEnabled()
  const rawBefore=await page.evaluate(key=>localStorage.getItem(key),logsKey)
  const begin=async()=>{
    await page.getByRole('button',{name:'Обновить журнал'}).click()
    await expect.poll(()=>started).toBe(true)
  }
  const done=async()=>{
    release()
    await expect.poll(()=>confirmed).toBe(true)
    await expect(page.getByRole('button',{name:'Обновить журнал'})).toBeEnabled()
  }
  return {requests,begin,done,rawBefore,release}
}

for(const [field,nextValue] of [
  ['url','https://other-sync.example'],
  ['anonKey','synthetic-new-key'],
  ['code','BM-NEWX-NEWX-NEWX'],
  ['lastSyncAt','2026-12-24T12:15:00.000Z'],
] as const) {
  test('sync connection witness: preserves changed '+field+' and respects journal identity',async({page,context})=>{
    const race=await setupConnectionRace(page,context)
    const writer=await context.newPage()
    await writer.goto('/#/settings')
    const newConfig={...initialConnection,[field]:nextValue}
    const expected=JSON.stringify(newConfig,null,2)
    try{
      await race.begin()
      await writer.evaluate(({key,expected})=>localStorage.setItem(key,expected),{key:configKey,expected})
      await expect.poll(()=>page.evaluate(k=>localStorage.getItem(k),configKey)).toBe(expected)
      await race.done()
      const after=await page.evaluate(({configKey,logsKey})=>({config:localStorage.getItem(configKey),logs:localStorage.getItem(logsKey)}),{configKey,logsKey})
      console.log('SYNC_CONFIG_WITNESS',JSON.stringify({field,configPreserved:after.config===expected,journalPreserved:after.logs===race.rawBefore,oldRemoteApplied:after.logs?.includes(incomingCup.id),methods:race.requests.map(r=>r.method)}))
      expect(race.requests.map(r=>r.method)).toEqual(['GET','PATCH'])
      for(const request of race.requests){
        expect(new URL(request.url).origin).toBe(initialConnection.url)
        expect(new URL(request.url).searchParams.get('id')).toBe('eq.'+initialConnection.code)
        expect(request.key).toBe(initialConnection.anonKey)
      }
      expect(after.config).toBe(expected)
      if(field==='lastSyncAt'){
        expect(JSON.parse(after.logs!)).toEqual(expect.arrayContaining([expect.objectContaining({id:log.id}),expect.objectContaining({id:incomingCup.id})]))
        await expect(page.getByText(/^✅ Готово: данные синхронизированы/)).toContainText('текущие настройки не перезаписаны')
      }else{
        expect(after.logs).toBe(race.rawBefore)
        await expect(page.getByText(/^⚠️ Серверная синхронизация завершена, но локальное применение остановлено/)).toContainText('Настройки подключения изменились')
        await expect(page.getByText(/^⚠️ Серверная синхронизация завершена, но локальное применение остановлено/)).toContainText('по прежнему подключению')
        await expect(page.getByText(/^✅ Готово: данные синхронизированы/)).toHaveCount(0)
      }
    }finally{race.release();await writer.close()}
  })
}

test('sync connection witness: unchanged connection applies journal and records success',async({page,context})=>{
  const race=await setupConnectionRace(page,context)
  try{
    await race.begin();await race.done()
    await expect(page.getByText(/^✅ Готово: данные синхронизированы/)).toBeVisible()
    const after=await page.evaluate(({configKey,logsKey})=>({config:JSON.parse(localStorage.getItem(configKey)!),logs:JSON.parse(localStorage.getItem(logsKey)!)}),{configKey,logsKey})
    expect(after.config).toMatchObject({url:initialConnection.url,anonKey:initialConnection.anonKey,code:initialConnection.code})
    expect(after.config.lastSyncAt).not.toBe(initialConnection.lastSyncAt)
    expect(after.logs).toEqual(expect.arrayContaining([expect.objectContaining({id:log.id}),expect.objectContaining({id:incomingCup.id})]))
    expect(race.requests.map(r=>r.method)).toEqual(['GET','PATCH'])
  }finally{race.release()}
})

test('sync connection witness: stale open settings cannot send a request after another tab saves',async({page,context})=>{
  const race=await setupConnectionRace(page,context)
  const writer=await context.newPage()
  try{
    await writer.goto('/#/settings')
    await writer.getByText('Настройки своего сервера',{exact:true}).click()
    await writer.getByLabel('Код подключения').fill('BM-NEWX-NEWX-NEWX')
    await writer.getByRole('button',{name:'Сохранить настройки'}).click()
    await expect(writer.getByText('Настройки сохранены на этом устройстве. Сервер ещё не проверен.')).toBeVisible()
    const saved=await writer.evaluate(key=>localStorage.getItem(key),configKey)
    await expect.poll(()=>page.evaluate(k=>localStorage.getItem(k),configKey)).toBe(saved)
    await page.getByRole('button',{name:'Обновить журнал'}).click()
    await expect(page.getByText(/❌ Настройки подключения изменились/)).toBeVisible()
    expect(race.requests).toEqual([])
    await page.getByText('Настройки своего сервера',{exact:true}).click()
    await expect(page.getByLabel('Код подключения')).toHaveValue('BM-NEWX-NEWX-NEWX')
    expect(await page.evaluate(k=>localStorage.getItem(k),logsKey)).toBe(race.rawBefore)
  }finally{race.release();await writer.close()}
})

test('sync connection witness: remount blocks overlapping Settings work and respects another tab’s new connection',async({page,context})=>{
  const race=await setupConnectionRace(page,context,true)
  const writer=await context.newPage()
  try{
    await race.begin()
    const docToken=await page.evaluate(()=>{
      const marker=window as unknown as {qaOldDocument:string}
      marker.qaOldDocument=crypto.randomUUID()
      return marker.qaOldDocument
    })
    const originalConfig=await page.evaluate(key=>localStorage.getItem(key),configKey)
    await page.getByRole('button',{name:'← Назад'}).click()
    await expect(page.getByRole('heading',{name:'Настройки',exact:true})).toHaveCount(0)
    await expect(page.getByRole('region',{name:'Операции с данными'})).toContainText('Обмен')
    // Native app navigation, no page.goto (which can reload and abort fetch).
    await page.getByRole('button',{name:'Настройки',exact:true}).click()
    expect(await page.evaluate(()=>(window as unknown as {qaOldDocument:string}).qaOldDocument)).toBe(docToken)
    await page.getByText('Настройки своего сервера',{exact:true}).click()
    await expect(page.getByLabel('Код подключения')).toBeDisabled()
    await expect(page.getByRole('button',{name:'Сохранить настройки'})).toBeDisabled()
    expect(await page.evaluate(key=>localStorage.getItem(key),configKey)).toBe(originalConfig)
    // The same document is now protected. A different tab can still change
    // the saved connection, so retain the original stale-write witness.
    await writer.goto('/#/settings')
    await writer.getByText('Настройки своего сервера',{exact:true}).click()
    await writer.getByLabel('Код подключения').fill('BM-NEWX-NEWX-NEWX')
    await writer.getByRole('button',{name:'Сохранить настройки'}).click()
    await expect(writer.getByText('Настройки сохранены на этом устройстве. Сервер ещё не проверен.')).toBeVisible()
    const saved=await writer.evaluate(key=>localStorage.getItem(key),configKey)
    const response=page.waitForResponse(r=>r.request().method()==='PATCH' && r.url().includes('/rest/v1/sync'))
    race.release()
    expect((await response).ok()).toBe(true)
    await expect(page.getByText(/Серверная синхронизация завершена, но локальное применение остановлено/)).toBeVisible()
    expect(await page.evaluate(k=>localStorage.getItem(k),configKey)).toBe(saved)
    expect(await page.evaluate(k=>localStorage.getItem(k),logsKey)).toBe(race.rawBefore)
    await expect(page.getByLabel('Код подключения')).toHaveValue('BM-NEWX-NEWX-NEWX')
    await expect(page.getByText(/^✅ Готово: данные синхронизированы/)).toHaveCount(0)
    expect(race.requests.map(r=>r.method)).toEqual(['GET','PATCH'])
    // Once settled a new explicit save is available, with no automatic exchange.
    await page.getByLabel('Код подключения').fill('BM-NEXT-NEXT-NEXT')
    await page.getByRole('button',{name:'Сохранить настройки'}).click()
    await expect(page.getByText('Настройки сохранены на этом устройстве. Сервер ещё не проверен.')).toBeVisible()
    expect(JSON.parse((await page.evaluate(k=>localStorage.getItem(k),configKey))!).code).toBe('BM-NEXT-NEXT-NEXT')
    expect(race.requests.map(r=>r.method)).toEqual(['GET','PATCH'])
  }finally{race.release();await writer.close()}
})

test('sync connection witness: pending settings save is not presented as journal exchange',async({page,context})=>{
  const race=await setupConnectionRace(page,context)
  const writer=await context.newPage()
  const releaseLock=()=>writer.evaluate(()=>(window as unknown as {qaReleaseConfigLock?:()=>void}).qaReleaseConfigLock?.())
  try{
    await writer.goto('/#/journal')
    await writer.evaluate(()=>{
      const marker=window as unknown as {qaConfigLockHeld:boolean;qaReleaseConfigLock?:()=>void}
      void navigator.locks.request('brewmate:journal-mutation:v1',async()=>{
        marker.qaConfigLockHeld=true
        await new Promise<void>(resolve=>{marker.qaReleaseConfigLock=resolve})
      })
    })
    await expect.poll(()=>writer.evaluate(()=>(window as unknown as {qaConfigLockHeld:boolean}).qaConfigLockHeld)).toBe(true)
    const before=await page.evaluate(key=>localStorage.getItem(key),configKey)
    await page.getByText('Настройки своего сервера',{exact:true}).click()
    await page.getByLabel('Код подключения').fill('BM-NEWX-NEWX-NEWX')
    await page.getByRole('button',{name:'Сохранить настройки'}).click()
    await expect(page.getByRole('button',{name:'Сохраняю настройки…'})).toBeDisabled()
    await expect(page.getByRole('button',{name:'Обновить журнал',exact:true})).toBeDisabled()
    await expect(page.getByRole('button',{name:'Обновляю журнал…'})).toHaveCount(0)
    expect(await page.evaluate(k=>localStorage.getItem(k),configKey)).toBe(before)
    expect(race.requests).toEqual([])
    await releaseLock()
    await expect(page.getByText('Настройки сохранены на этом устройстве. Сервер ещё не проверен.')).toBeVisible()
    expect(JSON.parse((await page.evaluate(k=>localStorage.getItem(k),configKey))!).code).toBe('BM-NEWX-NEWX-NEWX')
    expect(race.requests).toEqual([])
  }finally{race.release();await releaseLock();await writer.close()}
})

test('sync connection witness: explicit Create POST cannot apply or stamp after saved target changes',async({page,context})=>{
  await context.addInitScript(({key,config,log})=>{
    if(!localStorage.getItem('qa-sync-config-seeded')){
      localStorage.setItem(key,JSON.stringify(config))
      localStorage.setItem('brewmate.logs.v1',JSON.stringify([log],null,2))
      localStorage.setItem('qa-sync-config-seeded','1')
    }
  },{key:configKey,config:initialConnection,log})
  let release!:()=>void; const wait=new Promise<void>(resolve=>{release=resolve})
  let started=false
  const requests:{method:string,key?:string,code?:string}[]=[]
  await page.route('**/rest/v1/sync*',async route=>{
    const req=route.request(),method=req.method()
    const headers={'access-control-allow-origin':'*','access-control-allow-methods':'GET,POST,PATCH,OPTIONS','access-control-allow-headers':req.headers()['access-control-request-headers']??'*'}
    if(method==='OPTIONS')return route.fulfill({status:204,headers})
    requests.push({method,key:req.headers()['apikey'],code:req.headers()['x-sync-code']})
    if(method==='GET')return route.fulfill({json:[],headers})
    if(method==='POST'){
      expect(req.postDataJSON().id).toBe(initialConnection.code)
      started=true;await wait
      return route.fulfill({status:201,json:[{id:initialConnection.code}],headers})
    }
    return route.abort()
  })
  const writer=await context.newPage()
  try{
    await page.goto('/#/settings')
    const before=await page.evaluate(key=>localStorage.getItem(key),logsKey)
    await writer.goto('/#/settings')
    await page.getByRole('button',{name:'Обновить журнал'}).click()
    await page.getByRole('button',{name:'Создать новый журнал на сервере'}).click()
    await expect.poll(()=>started).toBe(true)
    await writer.getByText('Настройки своего сервера',{exact:true}).click()
    await writer.getByLabel('Код подключения').fill('BM-NEWX-NEWX-NEWX')
    await writer.getByRole('button',{name:'Сохранить настройки'}).click()
    await expect(writer.getByText('Настройки сохранены на этом устройстве. Сервер ещё не проверен.')).toBeVisible()
    const expected=await writer.evaluate(key=>localStorage.getItem(key),configKey)
    await expect.poll(()=>page.evaluate(k=>localStorage.getItem(k),configKey)).toBe(expected)
    release()
    await expect(page.getByText(/^⚠️ Серверная синхронизация завершена, но локальное применение остановлено/)).toContainText('Настройки подключения изменились')
    await expect(page.getByText(/^⚠️ Серверная синхронизация завершена, но локальное применение остановлено/)).toContainText('по прежнему подключению')
    await expect(page.getByText(/^✅ Готово: данные синхронизированы/)).toHaveCount(0)
    await expect(page.getByRole('button',{name:'Создать новый журнал на сервере'})).toHaveCount(0)
    expect(await page.evaluate(k=>localStorage.getItem(k),configKey)).toBe(expected)
    expect(await page.evaluate(k=>localStorage.getItem(k),logsKey)).toBe(before)
    expect(requests.map(r=>r.method)).toEqual(['GET','GET','POST'])
    expect(requests.every(r=>r.key===initialConnection.anonKey&&r.code===initialConnection.code)).toBe(true)
  }finally{release();await writer.close()}
})

// Consent (#485) x witness (#488) x opaque grind (#469). Same synthetic, fully intercepted Data API.
const opaqueRecipe={...recipe,grind:{setting:'22',grinder:{id:123}}}
type Row={data:unknown,updated_at:string}

async function setupIntegration(page: import('@playwright/test').Page, context: import('@playwright/test').BrowserContext, recipes:unknown[]=[]) {
  await context.addInitScript(({key,config,log,recipes})=>{
    if(!localStorage.getItem('qa-sync-config-seeded')){
      localStorage.setItem(key,JSON.stringify(config))
      localStorage.setItem('brewmate.logs.v1',JSON.stringify([log],null,2))
      localStorage.setItem('brewmate.recipes.v1',JSON.stringify(recipes,null,2))
      localStorage.setItem('qa-sync-config-seeded','1')
    }
  },{key:configKey,config:initialConnection,log,recipes})
  const server={row:null as Row|null,loseNextPost:false,requests:[] as string[]}
  await page.route('**/rest/v1/sync*',async route=>{
    const req=route.request(),method=req.method()
    const headers={'access-control-allow-origin':'*','access-control-allow-methods':'GET,POST,PATCH,OPTIONS','access-control-allow-headers':req.headers()['access-control-request-headers']??'*'}
    if(method==='OPTIONS')return route.fulfill({status:204,headers})
    server.requests.push(method)
    if(method==='GET')return route.fulfill({json:server.row?[server.row]:[],headers})
    if(method==='POST'){
      server.row=req.postDataJSON() as Row
      if(server.loseNextPost){server.loseNextPost=false;return route.abort('failed')}
      return route.fulfill({status:201,json:[{id:initialConnection.code}],headers})
    }
    server.row=req.postDataJSON() as Row
    return route.fulfill({json:[{id:initialConnection.code}],headers})
  })
  await page.goto('/#/settings')
  await expect(page.getByRole('button',{name:'Обновить журнал'})).toBeEnabled()
  const bytes=()=>page.evaluate(k=>k.map(key=>localStorage.getItem(key)),[configKey,logsKey,recipesKey])
  const update=()=>page.getByRole('button',{name:'Обновить журнал'}).click()
  const create=page.getByRole('button',{name:'Создать новый журнал на сервере'})
  return {server,bytes,update,create}
}

test('integration E1: consent given for an old connection sends nothing after another tab saves',async({page,context})=>{
  const t=await setupIntegration(page,context)
  await t.update();await expect(t.create).toBeVisible()
  const writer=await context.newPage();await writer.goto('/#/settings')
  await writer.getByText('Настройки своего сервера',{exact:true}).click()
  await writer.getByLabel('Код подключения').fill('BM-NEWX-NEWX-NEWX')
  await writer.getByRole('button',{name:'Сохранить настройки'}).click()
  await expect(writer.getByText('Настройки сохранены на этом устройстве. Сервер ещё не проверен.')).toBeVisible()
  const before=await t.bytes()
  await t.create.click()
  await expect(page.getByText(/❌ Настройки подключения изменились/)).toBeVisible()
  await expect(t.create).toHaveCount(0)
  expect(t.server.requests).toEqual(['GET'])
  expect(await t.bytes()).toEqual(before)
  await writer.close()
})

test('integration E2: opaque grind that appears on the server after the offer blocks the POST',async({page,context})=>{
  const t=await setupIntegration(page,context)
  await t.update();await expect(t.create).toBeVisible()
  t.server.row={data:{logs:[],recipes:[opaqueRecipe],deleted:{}},updated_at:'2026-01-01T00:00:00.000Z'}
  const remoteBefore=JSON.stringify(t.server.row),before=await t.bytes()
  await t.create.click()
  await expect(page.getByText(/❌ На сервере есть несовместимые данные помола/)).toBeVisible()
  await expect(t.create).toHaveCount(0)
  expect(t.server.requests).toEqual(['GET','GET'])
  expect(JSON.stringify(t.server.row)).toBe(remoteBefore)
  expect(await t.bytes()).toEqual(before)
})

test('integration E3: local opaque grind stops the exchange before any request',async({page,context})=>{
  const t=await setupIntegration(page,context,[opaqueRecipe])
  const before=await t.bytes()
  expect(before[2]).toContain('"id": 123')
  await t.update()
  await expect(page.getByText(/❌ .*помола/)).toBeVisible()
  await expect(t.create).toHaveCount(0)
  expect(t.server.requests).toEqual([])
  expect(await t.bytes()).toEqual(before)
})

test('integration E4: a lost create response is retried as read and PATCH, never a second POST',async({page,context})=>{
  const t=await setupIntegration(page,context)
  await t.update();await expect(t.create).toBeVisible()
  const before=await t.bytes()
  t.server.loseNextPost=true
  await t.create.click()
  await expect(page.getByRole('status').filter({hasText:'❌'})).toBeVisible()
  await expect(t.create).toHaveCount(0)
  await expect(page.getByRole('button',{name:'Обновить журнал'})).toBeEnabled()
  expect(t.server.row).not.toBeNull()
  expect(await t.bytes()).toEqual(before)
  await t.update()
  await expect(page.getByText(/^✅ Готово: данные синхронизированы/)).toBeVisible()
  expect(t.server.requests).toEqual(['GET','GET','POST','GET','PATCH'])
})

test('a raw local __proto__ tombstone stops the exchange and stays on disk',async({page,context})=>{
  await context.addInitScript(()=>{if(!localStorage.getItem('qa-proto-seeded')){localStorage.setItem('brewmate.deleted.v1','{"__proto__":200}');localStorage.setItem('qa-proto-seeded','1')}})
  const t=await setupIntegration(page,context)
  const marker=()=>page.evaluate(()=>localStorage.getItem('brewmate.deleted.v1'))
  const before=await t.bytes()
  await t.update()
  await expect(page.getByText(/❌ .*несовместимый идентификатор/)).toBeVisible()
  expect(t.server.requests).toEqual([])
  expect(await marker()).toBe('{"__proto__":200}')
  expect(await t.bytes()).toEqual(before)
})

test('integration: pending journal read rechecks the saved connection before write', async ({page,context}) => {
  await context.addInitScript(({key,config,log})=>{
    if(!localStorage.getItem('qa-sync-config-seeded')){
      localStorage.setItem(key,JSON.stringify(config))
      localStorage.setItem('brewmate.logs.v1',JSON.stringify([log],null,2))
      localStorage.setItem('qa-sync-config-seeded','1')
    }
  },{key:configKey,config:initialConnection,log})
  let release!:()=>void
  const pending=new Promise<void>(resolve=>{release=resolve})
  let reading=false
  const methods:string[]=[]
  await page.route('**/rest/v1/sync*',async route=>{
    const req=route.request()
    const headers={'access-control-allow-origin':'*','access-control-allow-methods':'GET,PATCH,OPTIONS','access-control-allow-headers':req.headers()['access-control-request-headers']??'*'}
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers})
    methods.push(req.method())
    if(req.method()==='GET'){
      reading=true;await pending
      return route.fulfill({json:[{data:{logs:[incomingCup],recipes:[],deleted:{}},updated_at:'2026-01-01T00:00:00.000Z'}],headers})
    }
    return route.fulfill({json:[{id:initialConnection.code}],headers})
  })
  const writer=await context.newPage()
  try{
    await page.goto('/#/settings')
    const before=await page.evaluate(key=>localStorage.getItem(key),logsKey)
    await writer.goto('/#/settings')
    await page.getByRole('button',{name:'Обновить журнал'}).click()
    await expect.poll(()=>reading).toBe(true)
    await writer.getByText('Настройки своего сервера',{exact:true}).click()
    await writer.getByLabel('Код подключения').fill('BM-NEWX-NEWX-NEWX')
    await writer.getByRole('button',{name:'Сохранить настройки'}).click()
    await expect(writer.getByText('Настройки сохранены на этом устройстве. Сервер ещё не проверен.')).toBeVisible()
    const expected=await writer.evaluate(key=>localStorage.getItem(key),configKey)
    release()
    await expect(page.getByText(/^❌ Настройки подключения изменились/)).toBeVisible()
    expect(methods).toEqual(['GET'])
    expect(await page.evaluate(k=>localStorage.getItem(k),configKey)).toBe(expected)
    expect(await page.evaluate(k=>localStorage.getItem(k),logsKey)).toBe(before)
  }finally{release();await writer.close()}
})
