import { expect, test } from '@playwright/test'
import { openBeanPassport } from './bean-disclosures'

const fixture = (id: string) => ({
  name: 'fixture.json', mimeType: 'application/json',
  buffer: Buffer.from(JSON.stringify({ app: 'brewmate', version: 1, beans: [{ id, name: 'Synthetic import', createdAt: 1 }] })),
})
for (const width of [320, 390]) {
  test.describe('background settings · ' + width, () => {
    test.use({ viewport: { width, height: 780 }, serviceWorkers: 'block' })
    test('one offline import survives Back and remount', async ({ page, context, request }) => {
      expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
      await page.goto('/#/recipes')
      const other = await context.newPage()
      await other.goto('/#/recipes')
      await other.evaluate(() => {
        void navigator.locks.request('brewmate:journal-mutation:v1', () => new Promise<void>(resolve => {
          Object.assign(window, { releaseQaLock: resolve })
        }))
      })
      await expect.poll(() => other.evaluate(() => typeof (window as unknown as { releaseQaLock: unknown }).releaseQaLock)).toBe('function')
      await page.goto('/#/settings')
      await context.setOffline(true)
      const pendingCount = () => other.evaluate(async () => (await navigator.locks.query()).pending?.filter(l => l.name === 'brewmate:journal-mutation:v1').length)
      const backup = page.getByRole('region', { name: 'Резервная копия' })
      const original = await page.evaluate(() => {
        const setItem = Storage.prototype.setItem
        const marker = window as unknown as { qaBeanWrites: number }
        marker.qaBeanWrites = 0
        Storage.prototype.setItem = function(key, value) {
          if (this === localStorage && key === 'brewmate.beans.v1') marker.qaBeanWrites++
          return setItem.call(this, key, value)
        }
        return localStorage.getItem('brewmate.beans.v1')
      })
      await backup.locator('input[type=file]').setInputFiles(fixture('qa-once'))
      await expect.poll(pendingCount).toBe(1)
      await page.getByRole('button', { name: '← Назад', exact: true }).click()
      await expect(page).toHaveURL(/#\/recipes$/)
      const activity = page.getByRole('region', { name: 'Операции с данными' })
      await expect(activity).toContainText('Импорт')
      await page.goto('/#/settings')
      await expect(backup.getByRole('button', { name: 'Загрузить из файла' })).toBeDisabled()
      await expect(backup.getByRole('button', { name: 'Скачать копию' })).toBeDisabled()
      // Also reject a queued/native file-input change despite a disabled input.
      await backup.locator('input[type=file]').evaluate(input => {
        const file = new File([JSON.stringify({ app: 'brewmate', version: 1, beans: [{ id: 'qa-duplicate', name: 'Rejected duplicate', createdAt: 1 }] })], 'duplicate.json', { type: 'application/json' })
        const transfer = new DataTransfer()
        transfer.items.add(file)
        ;(input as HTMLInputElement).files = transfer.files
        input.dispatchEvent(new Event('change', { bubbles: true }))
      })
      await expect.poll(pendingCount).toBe(1)
      expect(await page.evaluate(() => localStorage.getItem('brewmate.beans.v1'))).toBe(original)
      await page.getByRole('navigation', { name: 'Основная навигация' }).getByRole('button', { name: 'Журнал' }).click()
      await other.evaluate(() => (window as unknown as { releaseQaLock: () => void }).releaseQaLock())
      await expect(activity).toContainText('Импорт завершён')
      const raw = await page.evaluate(() => localStorage.getItem('brewmate.beans.v1'))
      expect(JSON.parse(raw ?? '[]').filter((b: { id: string }) => b.id === 'qa-once')).toHaveLength(1)
      expect(JSON.parse(raw ?? '[]').some((b: { id: string }) => b.id === 'qa-duplicate')).toBe(false)
      expect(await page.evaluate(() => (window as unknown as { qaBeanWrites: number }).qaBeanWrites)).toBe(1)
      await page.goto('/#/settings')
      await expect(backup.getByRole('status')).toContainText('Импорт завершён')
      await expect(backup.getByRole('button', { name: 'Загрузить из файла' })).toBeEnabled()
      await activity.getByRole('button', { name: 'Понятно, результат операции' }).click()
      await expect(activity).toHaveCount(0)
      const download = page.waitForEvent('download')
      await backup.getByRole('button', { name: 'Скачать копию' }).click()
      await download
      expect(await page.evaluate(() => localStorage.getItem('brewmate.beans.v1'))).toBe(raw)
      await other.close()
    })
    test('mock sync failure follows navigation, no duplicate, explicit retry', async ({ page, context, request, baseURL }) => {
      expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
      const origin = new URL(baseURL!).origin
      let release!: () => void
      const wait = new Promise<void>(resolve => { release = resolve })
      const requests: string[] = []
      await context.route('**/*', async route => {
        const url = new URL(route.request().url())
        if (url.origin === origin) return route.continue()
        if (url.origin !== 'https://sync.example') return route.abort()
        const method = route.request().method()
        const headers = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,OPTIONS', 'access-control-allow-headers': route.request().headers()['access-control-request-headers'] ?? '*' }
        if (method === 'OPTIONS') return route.fulfill({ status: 204, headers })
        requests.push(method)
        await wait
        return route.fulfill({ status: 403, headers, json: { code: 'QA', message: 'Synthetic refused read' } })
      })
      await page.goto('/#/recipes')
      await page.evaluate(() => localStorage.setItem('brewmate.sync.v1', JSON.stringify({ url: 'https://sync.example', anonKey: 'synthetic', code: 'BM-TEST-TEST-TEST' })))
      await page.goto('/#/settings')
      const sync = page.getByRole('region', { name: 'Ручная синхронизация' })
      const original = await page.evaluate(() => localStorage.getItem('brewmate.sync.v1'))
      await sync.getByRole('button', { name: 'Обновить журнал' }).click()
      await expect.poll(() => requests.length).toBe(1)
      await page.getByRole('button', { name: '← Назад', exact: true }).click()
      const activity = page.getByRole('region', { name: 'Операции с данными' })
      await expect(activity).toContainText('Обмен')
      await page.goto('/#/settings')
      await expect(sync.getByRole('button', { name: 'Обновляю журнал…' })).toBeDisabled()
      await expect(page.getByRole('button', { name: 'Загрузить из файла' })).toBeDisabled()
      // Native navigation while pending.
      await page.goBack()
      await expect(activity).toContainText('Обмен')
      release()
      await expect(activity).toContainText('❌')
      await page.goto('/#/settings')
      await expect(sync.getByRole('status')).toContainText('❌')
      await expect(sync.getByRole('button', { name: 'Обновить журнал' })).toBeEnabled()
      expect(requests).toEqual(['GET'])
      expect(await page.evaluate(() => localStorage.getItem('brewmate.sync.v1'))).toBe(original)
      await sync.getByRole('button', { name: 'Обновить журнал' }).click()
      await expect.poll(() => requests.length).toBe(2)
      await expect(sync.getByRole('status')).toContainText('❌')
      expect(requests).toEqual(['GET','GET'])
    })
  })
}

for (const width of [320,390]) {
  test('service worker waits for active import and result acknowledgment · ' + width, async ({ page, context, request }) => {
    await page.setViewportSize({ width, height:780 })
    expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
    await context.addInitScript(() => {
      sessionStorage.setItem('qa-settings-docs', String(Number(sessionStorage.getItem('qa-settings-docs') ?? 0) + 1))
      navigator.serviceWorker.addEventListener('controllerchange', () => sessionStorage.setItem('qa-settings-controller', 'yes'))
    })
    await page.goto('/#/recipes')
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
    await page.evaluate(() => {
      sessionStorage.removeItem('qa-settings-controller')
      void navigator.locks.request('brewmate:journal-mutation:v1', () => new Promise<void>(resolve => {
        Object.assign(window, { releaseQaLock: resolve })
      }))
    })
    await expect.poll(() => page.evaluate(() => typeof (window as unknown as { releaseQaLock: unknown }).releaseQaLock)).toBe('function')
    const docs = () => page.evaluate(() => Number(sessionStorage.getItem('qa-settings-docs')))
    const before = await docs()
    await page.goto('/#/settings')
    await page.getByRole('region', { name: 'Резервная копия' }).locator('input[type=file]').setInputFiles(fixture('qa-sw-once'))
    await expect.poll(() => page.evaluate(async () => (await navigator.locks.query()).pending?.filter(l => l.name === 'brewmate:journal-mutation:v1').length)).toBe(1)
    await page.getByRole('button', { name: '← Назад', exact: true }).click()
    const activity = page.getByRole('region', { name: 'Операции с данными' })
    await expect(activity).toContainText('Импорт')
    expect((await request.post('/__e2e/switch', { data: { version: 'v2' } })).ok()).toBe(true)
    await page.evaluate(async () => { const registration = await navigator.serviceWorker.ready; await registration.update() })
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('qa-settings-controller')), { timeout:15000 }).toBe('yes')
    await expect(page.getByText('Обновление отложено', { exact:true })).toBeVisible()
    expect(await docs()).toBe(before)
    await page.evaluate(() => (window as unknown as { releaseQaLock: () => void }).releaseQaLock())
    await expect(activity).toContainText('Импорт завершён')
    await expect(page.getByText(/Проверьте итог операции с данными/)).toBeVisible()
    expect(await docs()).toBe(before)
    const raw = await page.evaluate(() => localStorage.getItem('brewmate.beans.v1'))
    expect(JSON.parse(raw ?? '[]').filter((b: { id: string }) => b.id === 'qa-sw-once')).toHaveLength(1)
    await activity.getByRole('button',{name:'Понятно, результат операции'}).click()
    await expect.poll(docs).toBe(before+1)
    await expect(activity).toHaveCount(0)
    expect(await page.evaluate(() => localStorage.getItem('brewmate.beans.v1'))).toBe(raw)
  })
}

test('preexisting bean draft update should wait for later overlapping import result',async ({page,context,request,baseURL})=>{
  await page.setViewportSize({width:320,height:780})
  const origin=new URL(baseURL!).origin
  const key='brewmate.beans.v1'
  const original=JSON.stringify([{id:'qa-overlap-existing',name:'Confirmed Bean',createdAt:100,updatedAt:110}])
  await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort())
  expect((await request.post('/__e2e/switch',{data:{version:'v1'}})).ok()).toBe(true)
  await context.addInitScript(({origin,key,original})=>{
    if(location.origin!==origin)return
    if(!sessionStorage.getItem('qa-overlap-seeded')){localStorage.setItem(key,original);sessionStorage.setItem('qa-overlap-seeded','1')}
    sessionStorage.setItem('qa-overlap-docs',String(Number(sessionStorage.getItem('qa-overlap-docs')??0)+1))
    navigator.serviceWorker.addEventListener('controllerchange',()=>sessionStorage.setItem('qa-overlap-controller','yes'))
  },{origin,key,original})
  await page.goto('/#/beans/qa-overlap-existing')
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>undefined))
  await expect.poll(()=>page.evaluate(()=>Boolean(navigator.serviceWorker.controller))).toBe(true)
  const docs=()=>page.evaluate(()=>Number(sessionStorage.getItem('qa-overlap-docs')))
  const before=await docs()
  await page.evaluate(key=>{
    const native=Storage.prototype.setItem
    Storage.prototype.setItem=function(name,value){
      if(this===localStorage&&name===key&&!sessionStorage.getItem('qa-overlap-AllowWrite'))throw new DOMException('Synthetic quota failure','QuotaExceededError')
      return native.call(this,name,value)
    }
  },key)
  await openBeanPassport(page)
  const field=page.getByRole('region',{name:'Данные зерна'}).getByRole('textbox',{name:'Название',exact:true})
  await field.fill('Rejected draft')
  await expect(page.getByRole('alert').filter({hasText:'Не удалось сохранить данные: зерно'})).toBeVisible()
  expect(await page.evaluate(key=>localStorage.getItem(key),key)).toBe(original)
  await page.evaluate(()=>sessionStorage.removeItem('qa-overlap-controller'))
  expect((await request.post('/__e2e/switch',{data:{version:'v2'}})).ok()).toBe(true)
  await page.evaluate(async()=>{await(await navigator.serviceWorker.ready).update()})
  await expect.poll(()=>page.evaluate(()=>sessionStorage.getItem('qa-overlap-controller')),{timeout:15000}).toBe('yes')
  await expect(page.getByText('Обновление отложено',{exact:true})).toBeVisible()
  await expect(page.getByText(/Сохрани или отмени правку в разделе/)).toBeVisible()
  expect(await docs()).toBe(before)
  // Slow real file read: delay the native result before journal lock acquisition.
  await page.evaluate(()=>{
    const native=File.prototype.arrayBuffer
    File.prototype.arrayBuffer=async function(){
      const data=await native.call(this)
      await new Promise<void>(resolve=>Object.assign(window,{qaReleaseFileRead:resolve}))
      return data
    }
  })
  await page.goto('/#/settings')
  await page.getByRole('region',{name:'Резервная копия'}).locator('input[type=file]').setInputFiles({name:'qa-overlap.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({app:'brewmate',version:1,beans:[{id:'qa-overlap-import',name:'QA Imported Bean',createdAt:1}]}))})
  await expect.poll(()=>page.evaluate(()=>typeof(window as unknown as {qaReleaseFileRead:unknown}).qaReleaseFileRead)).toBe('function')
  const activity=page.getByRole('region',{name:'Операции с данными'})
  await expect(activity).toContainText('Операция выполняется')
  await page.goto('/#/beans/qa-overlap-existing')
  await expect(activity).toContainText('Импорт')
  await openBeanPassport(page)
  await page.getByRole('button',{name:'Отменить правку: Rejected draft'}).click()
  await expect(field).toHaveValue('Confirmed Bean')
  await expect(page.getByRole('button',{name:'Отменить правку: Rejected draft'})).toHaveCount(0)
  await expect(page.getByText('Дождитесь завершения операции с данными.')).toBeVisible()
  expect(await docs()).toBe(before)
  expect(await page.evaluate(key=>localStorage.getItem(key),key)).toBe(original)
  await page.evaluate(()=>{
    sessionStorage.setItem('qa-overlap-AllowWrite','1')
    ;(window as unknown as {qaReleaseFileRead:()=>void}).qaReleaseFileRead()
  })
  // A reload can destroy an execution context between probes. Follow the
  // real document counter instead of misreporting a browser-driver error.
  await expect.poll(()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)??'[]').filter((b:{id:string})=>b.id==='qa-overlap-import').length,key).catch(()=>-1)).toBe(1)
  const outcome=()=>page.evaluate(key=>({
    docs:Number(sessionStorage.getItem('qa-overlap-docs')),
    raw:localStorage.getItem(key),
    result:document.querySelector('.settings-operation-status')?.textContent??'',
    pendingAck:document.body.textContent?.includes('Проверьте итог операции с данными')??false,
  }),key)
  await expect.poll(async()=>{
    const state=await outcome().catch(()=>null)
    return Boolean(state&&(state.docs>before||state.pendingAck))
  }).toBe(true)
  const settled=await outcome()
  console.log('OVERLAP settled document state',JSON.stringify(settled))
  const beans=JSON.parse(settled.raw??'[]') as {id:string;name:string}[]
  expect(beans.filter(b=>b.id==='qa-overlap-import')).toHaveLength(1)
  expect(beans.find(b=>b.id==='qa-overlap-existing')?.name).toBe('Confirmed Bean')
  // User has never acknowledged either import result or update.
  expect(settled.docs,'previously pending update must not replace an overlapping operation result').toBe(before)
  expect(settled.pendingAck).toBe(true)
  await expect(activity).toContainText('Импорт завершён')
  await activity.getByRole('button',{name:'Понятно, результат операции'}).click()
  await expect.poll(()=>docs().catch(()=>-1)).toBe(before+1)
  expect(await page.evaluate(key=>localStorage.getItem(key),key)).toBe(settled.raw)
})

for (const width of [320,390]) {
  test('pending backup import preserves a newly confirmed grinder and its name draft · ' + width, async ({ page, context, request }) => {
    await page.setViewportSize({ width, height:780 })
    expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
    await page.goto('/#/settings')
    const other = await context.newPage()
    await other.goto('/#/recipes')
    await other.evaluate(() => {
      void navigator.locks.request('brewmate:journal-mutation:v1', () => new Promise<void>(resolve => {
        Object.assign(window, { releaseQaLock: resolve })
      }))
    })
    await expect.poll(() => other.evaluate(() => typeof (window as unknown as { releaseQaLock: unknown }).releaseQaLock)).toBe('function')
    const grinderKey = 'brewmate.grinder.v1'
    expect(await page.evaluate(key => localStorage.getItem(key), grinderKey)).toBeNull()
    const incoming = {
      app:'brewmate', version:1,
      beans:[{id:'qa-grinder-import',name:'Synthetic import',createdAt:1}],
      grinderProfile:{grinder:{id:'comandante-c40',label:'Backup physical profile',profileId:'01234567-1234-4123-8123-456789abcdef'},calibration:{medium:'24 клика'},redClix:false},
    }
    await page.getByRole('region',{name:'Резервная копия'}).locator('input[type=file]').setInputFiles({
      name:'qa-grinder.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(incoming)),
    })
    await expect.poll(() => other.evaluate(async () => (await navigator.locks.query()).pending?.filter(l=>l.name==='brewmate:journal-mutation:v1').length)).toBe(1)
    await page.getByRole('button',{name:'Моя кофемолка'}).click()
    await page.getByPlaceholder('Comandante, Timemore, 1Zpresso…').fill('Comandante C40')
    await page.getByRole('button',{name:'Comandante C40',exact:true}).click()
    const name = page.getByLabel('Имя профиля кофемолки')
    await expect(name).toHaveValue('Comandante C40')
    const before = await page.evaluate(key => localStorage.getItem(key), grinderKey)
    expect(JSON.parse(before!).grinder.id).toBe('comandante-c40')
    await name.fill('Local explicit profile')
    expect(await page.evaluate(key => localStorage.getItem(key), grinderKey)).toBe(before)
    const activity = page.getByRole('region',{name:'Операции с данными'})
    await expect(activity).toContainText('Импорт')
    await other.evaluate(() => (window as unknown as { releaseQaLock: () => void }).releaseQaLock())
    await expect(activity).toContainText('Импорт завершён')
    await expect(activity).not.toContainText('Настройки кофемолки применены')
    await expect(name).toHaveValue('Local explicit profile')
    expect(await page.evaluate(key => localStorage.getItem(key), grinderKey)).toBe(before)
    await page.getByRole('button',{name:'Применить имя',exact:true}).click()
    const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), grinderKey)
    expect(saved.grinder.label).toBe('Local explicit profile')
    expect(saved.grinder.profileId).toBeTruthy()
    expect(saved.grinder.profileId).not.toBe(incoming.grinderProfile.grinder.profileId)
    expect(saved.calibration).toEqual({})
    const beans = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.beans.v1')??'[]'))
    expect(beans.filter((b:{id:string})=>b.id==='qa-grinder-import')).toHaveLength(1)
    await other.close()
  })
}
