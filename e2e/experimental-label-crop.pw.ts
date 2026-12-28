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

async function setup(page: Page, outcomes: Outcome[]) {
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
      "export async function readLabelOnDevice(){window.qaLegacy=(window.qaLegacy??0)+1;return 'Country: Kenya';}" })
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
  await check(1)
})
