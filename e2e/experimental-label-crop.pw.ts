import { createHash } from 'node:crypto'
import { expect, test, type Page, type Locator } from '@playwright/test'

const enabled = process.env.VITE_BM_PADDLE_EXPERIMENT === '1'
type Outcome = { text: string; pending?: boolean; fail?: boolean }
type Read = { width: number; height: number; type: string; hash: string }
type QA = { qaReads: Read[]; qaLegacy: number; qaRelease?: () => void }
const button = (where: Page | Locator, name: string) => where.getByRole('button', { name, exact: true })
const bagOf = (page: Page) => page.getByRole('region', { name: 'Новая пачка кофе' })
const cropArea = (bag: Locator) => bag.getByLabel('Область обрезки фото')
const experimentalCrop = 'Новое распознавание выделенного (эксперимент, 38 МБ при первом запуске)'
const experimentalFull = 'Новое распознавание (эксперимент, 38 МБ при первом запуске)'
const raw = (bag: Locator) => bag.locator('.first-bag-label-raw')
const suggestions = (bag: Locator) => bag.getByRole('region', { name: 'Предложения нового OCR' })
const readCalls = (page: Page) => page.evaluate(() => (window as unknown as QA).qaReads ?? [])
const savedCount = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.beans.v1') || '[]').length)

async function setup(page: Page, outcomes: Outcome[], legacyText = 'Country: Kenya') {
  const forbidden: string[] = []
  let legacyRequests = 0
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (['data:', 'blob:', 'about:'].includes(url.protocol)) return route.continue()
    if (route.request().method() === 'GET' && url.origin === 'http://127.0.0.1:4281' && !url.pathname.startsWith('/api/')) return route.continue()
    forbidden.push(url.pathname); return route.abort()
  })
  await page.route(/\/(?:assets\/localLabelOcr-[^/]+\.js|src\/ai\/localLabelOcr\.ts)(?:\?.*)?$/, route => {
    legacyRequests++
    return route.fulfill({ contentType: 'application/javascript', body:
      "export async function readLabelOnDevice(){window.qaLegacy=(window.qaLegacy??0)+1;return "+JSON.stringify(legacyText)+";}" })
  })
  await page.route('**/local-ocr/paddle-rd-v1/runtime.js', route => route.fulfill({
    contentType: 'application/javascript', body: `
      const outcomes = ${JSON.stringify(outcomes)};
      let i=0;
      export async function scan(file,signal) {
        const bitmap=await createImageBitmap(file);
        const width=bitmap.width,height=bitmap.height;bitmap.close();
        const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer())),b=>b.toString(16).padStart(2,'0')).join('');
        (window.qaReads??=[]).push({width,height,type:file.type,hash});
        const o=outcomes[i++];
        if(o.pending)await new Promise(resolve=>window.qaRelease=resolve); // deliberately ignores abort
        if(o.fail)throw Error('controlled failure');
        return {image:{width,height},items:[{text:o.text,score:.99,poly:[[width*.1,height*.1],[width*.8,height*.1],[width*.8,height*.3],[width*.1,height*.3]]}]};
      }`,
  }))
  await page.goto('/#/')
  return { bag: bagOf(page), check: async (legacy=0) => {
    expect(forbidden).toEqual([])
    expect(legacyRequests).toBe(legacy)
    expect(await page.evaluate(() => (window as unknown as QA).qaLegacy ?? 0)).toBe(legacy)
  } }
}

async function makeImage(page: Page, color: string) {
  const base64 = await page.evaluate(color => {
    const c=document.createElement('canvas');c.width=400;c.height=200
    const ctx=c.getContext('2d')!;ctx.fillStyle=color;ctx.fillRect(0,0,c.width,c.height)
    return c.toDataURL('image/png').split(',')[1]
  }, color)
  return { name:'bag.png', mimeType:'image/png', buffer:Buffer.from(base64,'base64') }
}
async function selectPhoto(page: Page, bag: Locator, color='lime') {
  const image = await makeImage(page,color)
  const pick = bag.locator('input[type=file]').last()
  await pick.setInputFiles(image)
  await expect(button(bag,'Обрезать фото')).toBeVisible()
  return image
}
async function draw(page: Page, bag: Locator, x1=.25, y1=.25, x2=.75, y2=.75) {
  await button(bag,'Обрезать фото').click()
  const area=cropArea(bag);await area.scrollIntoViewIfNeeded()
  await button(bag,'Всё фото').click()
  await area.scrollIntoViewIfNeeded()
  const box=await area.boundingBox();if(!box)throw Error('crop area hidden')
  await page.mouse.move(box.x+box.width*x1,box.y+box.height*y1)
  await page.mouse.down()
  await page.mouse.move(box.x+box.width*x2,box.y+box.height*y2,{steps:5})
  await page.mouse.up()
}

test('experimental crop is explicit, bounded and never fills or saves by itself', async ({page}) => {
  test.skip(!enabled,'requires experimental build')
  await page.setViewportSize({width:390,height:844})
  const {bag,check}=await setup(page,[{text:'Country: Rwanda'},{text:'Country: Kenya'},{text:'Country: Ethiopia'},{text:'Country: Ecuador'}])
  const original=await selectPhoto(page,bag)
  await button(bag,experimentalFull).click()
  await expect(button(suggestions(bag),'Rwanda')).toBeVisible()
  expect((await readCalls(page))[0]).toEqual({width:400,height:200,type:'image/png',hash:createHash('sha256').update(original.buffer).digest('hex')})
  await draw(page,bag)
  await button(bag,experimentalCrop).click()
  await expect(button(suggestions(bag),'Kenya')).toBeVisible()
  const firstCrop=(await readCalls(page))[1]
  expect(firstCrop.width).toBe(1600);expect(firstCrop.height).toBeGreaterThan(760);expect(firstCrop.height).toBeLessThan(840)
  expect(firstCrop.type).toBe('image/jpeg');expect(firstCrop.hash).not.toBe((await readCalls(page))[0].hash)
  await expect(bag.getByLabel('Страна или регион')).toHaveValue('')
  await expect(bag.getByLabel('Название зерна')).toHaveValue('')
  expect(await savedCount(page)).toBe(0)
  await check()
  // Explicit choice plus manually entered name remain on a second read of this photo.
  await button(suggestions(bag),'Kenya').click()
  await bag.getByLabel('Название зерна').fill('Моё зерно')
  await draw(page,bag,.1,.1,.45,.9)
  await button(bag,experimentalCrop).click()
  await expect(suggestions(bag)).toContainText('Ethiopia')
  await expect(button(suggestions(bag),'Ethiopia')).toHaveCount(0)
  await expect(bag.getByLabel('Страна или регион')).toHaveValue('Kenya')
  await expect(bag.getByLabel('Название зерна')).toHaveValue('Моё зерно')
  // Explicit whole-photo reset in the editor must also send the original bytes.
  await button(bag,'Обрезать фото').click()
  await button(bag,'Всё фото').click()
  await button(bag,experimentalCrop).click()
  await expect(suggestions(bag)).toContainText('Ecuador')
  expect((await readCalls(page))[3]).toEqual((await readCalls(page))[0])
  await expect(bag.getByLabel('Страна или регион')).toHaveValue('Kenya')
  expect(await savedCount(page)).toBe(0)
  await check()
})

test('crop stop, retry failure and photo replacement discard stale results',async ({page})=>{
  test.skip(!enabled,'requires experimental build')
  await page.setViewportSize({width:320,height:568})
  const {bag,check}=await setup(page,[{text:'Country: Rwanda'},{text:'Country: Kenya',pending:true},{text:'Country: Ethiopia',fail:true},{text:'Country: Colombia',pending:true},{text:'Country: Brazil'}])
  await selectPhoto(page,bag)
  await draw(page,bag)
  await button(bag,experimentalCrop).click()
  await expect(button(suggestions(bag),'Rwanda')).toBeVisible()
  await button(suggestions(bag),'Rwanda').click()
  await bag.getByLabel('Название зерна').fill('Моё зерно')
  await button(bag,experimentalCrop).click()
  await expect.poll(()=>readCalls(page)).toHaveLength(2)
  await expect(raw(bag)).toHaveCount(0)
  await button(bag,'Остановить чтение').click()
  await page.evaluate(()=>{(window as unknown as QA).qaRelease?.()})
  await expect(suggestions(bag)).toHaveCount(0);await expect(raw(bag)).toHaveCount(0)
  await button(bag,experimentalCrop).click()
  await expect(bag.getByRole('status')).toContainText('Экспериментальное чтение недоступно')
  await expect(suggestions(bag)).toHaveCount(0);await expect(raw(bag)).toHaveCount(0)
  await button(bag,experimentalCrop).click()
  await expect.poll(()=>readCalls(page)).toHaveLength(4)
  // Simulate file selection while the old scan is pending. Late result must not commit.
  await selectPhoto(page,bag,'blue')
  await page.evaluate(()=>{(window as unknown as QA).qaRelease?.()})
  await expect(button(bag,experimentalFull)).toBeVisible()
  await expect(suggestions(bag)).toHaveCount(0);await expect(raw(bag)).toHaveCount(0)
  await expect(bag.getByLabel('Страна или регион')).toHaveValue('')
  await expect(bag.getByLabel('Название зерна')).toHaveValue('Моё зерно')
  await button(bag,experimentalFull).click()
  await expect(button(suggestions(bag),'Brazil')).toBeVisible()
  expect(await savedCount(page)).toBe(0)
  await check()
})

test('OFF crop shows only established controls and keeps legacy read',async ({page})=>{
  test.skip(enabled,'requires default build')
  const {bag,check}=await setup(page,[])
  await selectPhoto(page,bag)
  await draw(page,bag)
  await expect(button(bag,experimentalCrop)).toHaveCount(0)
  await expect(button(bag,'Прочитать строку как название')).toBeVisible()
  await button(bag,'Прочитать выделенное').click()
  await expect.poll(()=>page.evaluate(()=>(window as unknown as QA).qaLegacy??0)).toBe(1)
  expect(await readCalls(page)).toEqual([])
  await expect(bag.getByText('Обработка — надпись на пачке',{exact:true})).toHaveCount(0)
  await check(1)
})

test('explicit unsupported process label survives save and edit but never becomes a typed process',async({page})=>{
  test.skip(!enabled,'requires experimental build')
  await page.setViewportSize({width:390,height:844})
  const {bag,check}=await setup(page,[{text:'обработка: натуральная+лактик'},{text:'обработка: полумытая'}])
  await selectPhoto(page,bag)
  await button(bag,experimentalFull).click()
  const choice=button(suggestions(bag),'натуральная+лактик')
  await expect(choice).toBeVisible()
  expect(await savedCount(page)).toBe(0)
  await bag.getByText('Ещё о зерне (необязательно)',{exact:true}).click()
  const rawText=bag.getByRole('textbox',{name:'Обработка — надпись на пачке',exact:true})
  const typed=bag.getByLabel('Обработка',{exact:true})
  await expect(rawText).toHaveValue('')
  await expect(typed).toHaveValue('')
  await choice.click()
  await expect(rawText).toHaveValue('натуральная+лактик')
  await expect(typed).toHaveValue('')
  await draw(page,bag);await button(bag,experimentalCrop).click()
  await expect(bag.getByRole('status')).toContainText('Проверь предложения')
  await expect(rawText).toHaveValue('натуральная+лактик')
  await expect(typed).toHaveValue('')
  await bag.getByLabel('Название зерна').fill('Лот QA')
  await rawText.fill('натуральная\nлактик')
  await button(bag,'Подтвердить зерно').click()
  await expect(rawText).toHaveAttribute('aria-invalid','true')
  expect(await savedCount(page)).toBe(0)
  await rawText.fill('натуральная+лактик')
  await button(bag,'Подтвердить зерно').click()
  const rows=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.beans.v1')||'[]'))
  await expect.poll(rows).toHaveLength(1)
  const first=(await rows())[0]
  expect(first).toMatchObject({name:'Лот QA',processLabelText:'натуральная+лактик'})
  expect(first).not.toHaveProperty('process')
  await page.goto('/#/beans/'+first.id)
  const full=page.getByRole('button',{name:'Все настройки зерна',exact:true})
  if(await full.isVisible())await full.click()
  const passport=page.getByText('Данные зерна · редактировать',{exact:true})
  await expect(passport).toBeVisible()
  if(!await page.getByRole('textbox',{name:'Обработка — надпись на пачке',exact:true}).isVisible())await passport.click()
  const editor=page.getByRole('textbox',{name:'Обработка — надпись на пачке',exact:true})
  await expect(editor).toHaveValue('натуральная+лактик')
  await editor.fill('НАТУРАЛЬНЫЙ ФАНКИ')
  await editor.blur()
  await expect.poll(async()=> (await rows())[0].processLabelText).toBe('НАТУРАЛЬНЫЙ ФАНКИ')
  await editor.fill('а'.repeat(141));await editor.blur()
  await expect(editor).toHaveAttribute('aria-invalid','true')
  expect((await rows())[0].processLabelText).toBe('НАТУРАЛЬНЫЙ ФАНКИ')
  await page.reload()
  const fullAgain=page.getByRole('button',{name:'Все настройки зерна',exact:true})
  if(await fullAgain.isVisible())await fullAgain.click()
  const editAgain=page.getByRole('textbox',{name:'Обработка — надпись на пачке',exact:true})
  if(!await editAgain.isVisible())await page.getByText('Данные зерна · редактировать',{exact:true}).click()
  await expect(editAgain).toHaveValue('НАТУРАЛЬНЫЙ ФАНКИ')
  await editAgain.fill('полумытая');await editAgain.blur()
  await expect.poll(async()=> (await rows())[0].processLabelText).toBe('полумытая')
  expect((await rows())[0]).not.toHaveProperty('process')
  await check()
})

test('literal photo claim is replaced on a new bag and manual data does not get overwritten',async({page})=>{
  test.skip(!enabled,'requires experimental build')
  const {bag,check}=await setup(page,[{text:'обработка: натуральная+лактик'},{text:'обработка: полумытая'}])
  await selectPhoto(page,bag)
  await button(bag,experimentalFull).click()
  await button(suggestions(bag),'натуральная+лактик').click()
  await bag.getByLabel('Название зерна').fill('Лот QA')
  await bag.getByText('Ещё о зерне (необязательно)',{exact:true}).click()
  const rawText=bag.getByRole('textbox',{name:'Обработка — надпись на пачке',exact:true})
  await expect(rawText).toHaveValue('натуральная+лактик')
  await selectPhoto(page,bag,'blue')
  if(!await rawText.isVisible())await bag.getByText('Ещё о зерне (необязательно)',{exact:true}).click()
  await expect(rawText).toHaveValue('')
  await expect(bag.getByLabel('Название зерна')).toHaveValue('Лот QA')
  await rawText.fill('НАТУРАЛЬНЫЙ ФАНКИ')
  await button(bag,experimentalFull).click()
  await expect(bag.getByRole('status')).toContainText('Проверь предложения')
  await expect(rawText).toHaveValue('НАТУРАЛЬНЫЙ ФАНКИ')
  await expect(button(suggestions(bag),'полумытая')).toHaveCount(0)
  expect(await savedCount(page)).toBe(0)
  await check()
})

for(const manual of [false,true]) test('literal confirmation protects against a prior unconfirmed legacy process, manual '+manual,async({page})=>{
  test.skip(!enabled,'requires experimental build')
  const {bag,check}=await setup(page,[{text:'обработка: натуральная+лактик'}],'Process: natural')
  await selectPhoto(page,bag)
  await button(bag,'Прочитать на устройстве').click()
  await expect(bag.getByRole('status')).toContainText('Проверь заполненные поля')
  await bag.getByText('Ещё о зерне (необязательно)',{exact:true}).click()
  const typed=bag.getByLabel('Обработка',{exact:true})
  const text=bag.getByRole('textbox',{name:'Обработка — надпись на пачке',exact:true})
  await expect(typed).toHaveValue('natural')
  if(manual)await typed.selectOption('washed')
  await button(bag,experimentalFull).click()
  await button(suggestions(bag),'натуральная+лактик').click()
  await expect(typed).toHaveValue(manual?'washed':'')
  await expect(text).toHaveValue('натуральная+лактик')
  await bag.getByLabel('Название зерна').fill('Лот QA')
  await button(bag,'Подтвердить зерно').click()
  const rows=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.beans.v1')||'[]'))
  await expect.poll(rows).toHaveLength(1)
  expect((await rows())[0].process).toBe(manual?'washed':undefined)
  expect((await rows())[0].processLabelText).toBe('натуральная+лактик')
  await check(1)
})

test('experimental admission rejects unsafe source dimensions or formats before creating a preview URL',async({page})=>{
  test.skip(!enabled,'requires experimental build')
  const {bag,check}=await setup(page,[{text:'Country: Rwanda'}])
  await page.evaluate(()=>{
    const original=URL.createObjectURL
    Object.assign(window,{previewSizes:[]})
    URL.createObjectURL=function(value){
      if(value instanceof File)(window as unknown as {previewSizes:number[]}).previewSizes.push(value.size)
      return original.call(URL,value)
    }
  })
  // Header-only PNG announcing source dimensions far above the pilot budget.
  const png=Buffer.alloc(33)
  Buffer.from([137,80,78,71,13,10,26,10]).copy(png)
  png.writeUInt32BE(13,8);png.write('IHDR',12);png.writeUInt32BE(20000,16);png.writeUInt32BE(100,20);png[24]=8;png[25]=2
  const picker=bag.locator('input[type=file]').last()
  await picker.setInputFiles({name:'huge.png',mimeType:'image/png',buffer:png})
  await expect(bag.getByRole('status')).toContainText('Фото слишком большое')
  await expect(button(bag,'Обрезать фото')).toHaveCount(0)
  expect(await page.evaluate(()=>(window as unknown as {previewSizes:number[]}).previewSizes)).toEqual([])
  expect(await readCalls(page)).toEqual([])
  await bag.getByLabel('Название зерна').fill('Ручной лот')
  await picker.setInputFiles({name:'unknown.heic',mimeType:'image/heic',buffer:Buffer.from([0,0,0,20,102,116,121,112,104,101,105,99])})
  await expect(bag.getByRole('status')).toContainText('Новый OCR принимает обычный JPEG или PNG')
  await expect(bag.getByLabel('Название зерна')).toHaveValue('Ручной лот')
  expect(await page.evaluate(()=>(window as unknown as {previewSizes:number[]}).previewSizes)).toEqual([])
  await selectPhoto(page,bag)
  await button(bag,experimentalFull).click()
  await expect(button(suggestions(bag),'Rwanda')).toBeVisible()
  expect(await savedCount(page)).toBe(0)
  await check()
})

test('old pending header cannot erase a newly admitted photo or manual fields',async({page})=>{
  test.skip(!enabled,'requires experimental build')
  const {bag,check}=await setup(page,[{text:'Country: Rwanda'}])
  await page.evaluate(()=>{
    const arrayBuffer=Blob.prototype.arrayBuffer
    const state=window as unknown as {headerPending?:boolean;releaseHeader?:()=>void}
    Blob.prototype.arrayBuffer=function(){
      if(this.size===4){
        state.headerPending=true
        return new Promise<ArrayBuffer>((resolve,reject)=>{
          state.releaseHeader=()=>{void arrayBuffer.call(this).then(resolve,reject)}
        })
      }
      return arrayBuffer.call(this)
    }
  })
  await bag.locator('input[type=file]').last().setInputFiles({name:'deferred.jpg',mimeType:'image/jpeg',buffer:Buffer.from([255,216,255,217])})
  await expect.poll(()=>page.evaluate(()=>(window as unknown as {headerPending?:boolean}).headerPending)).toBe(true)
  await bag.getByLabel('Название зерна').fill('Мой лот')
  await selectPhoto(page,bag,'blue')
  await page.evaluate(()=>(window as unknown as {releaseHeader?:()=>void}).releaseHeader?.())
  await expect(button(bag,'Обрезать фото')).toBeVisible()
  await expect(bag.getByLabel('Название зерна')).toHaveValue('Мой лот')
  await button(bag,experimentalFull).click()
  await expect(button(suggestions(bag),'Rwanda')).toBeVisible()
  await check()
})

test('explicit region stays literal and is labelled separately from a country',async({page})=>{
  test.skip(!enabled,'requires experimental build')
  const {bag,check}=await setup(page,[{text:'регион: Западная Ява'}])
  await selectPhoto(page,bag)
  await button(bag,experimentalFull).click()
  const region=suggestions(bag)
  await expect(region.getByText('Регион с пачки',{exact:true})).toBeVisible()
  const origin=bag.getByLabel('Страна или регион',{exact:true})
  await expect(origin).toHaveValue('')
  expect(await savedCount(page)).toBe(0)
  await button(region,'Западная Ява').click()
  await expect(origin).toHaveValue('Западная Ява')
  await bag.getByLabel('Название зерна').fill('Лот QA')
  await button(bag,'Подтвердить зерно').click()
  const rows=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.beans.v1')||'[]'))
  await expect.poll(rows).toHaveLength(1)
  expect((await rows())[0].origin).toBe('Западная Ява')
  await page.reload()
  expect((await rows())[0].origin).toBe('Западная Ява')
  await check()
})

test('explicit manual country text picker never becomes a structured origin claim',async({page})=>{
  test.skip(!enabled,'requires experimental build')
  const {bag,check}=await setup(page,[{text:'COLOMBIA'},{text:'ETHIOPIA',fail:true},{text:'ETHIOPIA'}])
  await selectPhoto(page,bag)
  await button(bag,experimentalFull).click()
  const chosen=bag.getByText('Выбрать страну из текста вручную',{exact:true})
  const origin=bag.getByLabel('Страна или регион',{exact:true})
  await expect(chosen).toBeVisible()
  await expect(suggestions(bag)).toHaveCount(0)
  await expect(origin).toHaveValue('')
  expect(await savedCount(page)).toBe(0)
  // Failed full retry may keep same-photo raw for review, but cannot offer stale text.
  await button(bag,experimentalFull).click()
  await expect(bag.getByRole('status')).toContainText('Экспериментальное чтение недоступно')
  await expect(chosen).toHaveCount(0)
  await button(bag,experimentalFull).click()
  await expect(chosen).toBeVisible()
  await chosen.click()
  await button(bag,'ETHIOPIA').click()
  await expect(origin).toHaveValue('ETHIOPIA')
  await expect(chosen).toHaveCount(0)
  await expect(suggestions(bag)).toHaveCount(0)
  expect(await savedCount(page)).toBe(0)
  await selectPhoto(page,bag,'blue')
  await expect(origin).toHaveValue('ETHIOPIA')
  await expect(chosen).toHaveCount(0)
  await check()
})
