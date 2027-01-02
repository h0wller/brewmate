import { expect, test } from '@playwright/test'
import { fileURLToPath } from 'node:url'

test.use({serviceWorkers:'block'})
for (const width of [320,390]) test(`Paddle incomplete variety stays review-only at ${width}px`,async ({page,baseURL})=>{
  await page.setViewportSize({width,height:width===320?568:844})
  const forbidden:string[]=[]
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(['data:','blob:'].includes(url.protocol) || (url.origin===new URL(baseURL!).origin && !url.pathname.startsWith('/api/') && route.request().method()==='GET')) return route.continue()
    forbidden.push(url.pathname)
    return route.abort()
  })
  // Controlled post-recognition boxes, not an optical benchmark.
  await page.route('**/local-ocr/paddle-rd-v4/runtime.js*',route=>route.fulfill({
    contentType:'application/javascript',body:`export async function scan(){
      const row=(text,y)=>({text,score:.99,poly:[[30,y],[350,y],[350,y+24],[30,y+24]]})
      return {image:{width:500,height:500},items:[row('Разновидность: Катурра,.',100),row('Страна: Колумбия',230)]}
    }`
  }))
  await page.goto('/#/')
  const bag=page.getByRole('region',{name:'Новая пачка кофе'})
  const [chooser]=await Promise.all([page.waitForEvent('filechooser'),bag.getByRole('button',{name:/^(Галерея|Добавить фото пачки)$/}).click()])
  await chooser.setFiles(fileURLToPath(new URL('../public/icons/icon-192.png',import.meta.url)))
  await bag.getByRole('button',{name:/^(Прочитать|Повторить) на устройстве$/}).click()
  const choices=bag.getByRole('region',{name:'Распознанные данные'})
  await expect(choices).toContainText('Разновидность: Катурра,.')
  await expect(choices.getByRole('button',{name:/Катурра/})).toHaveCount(0)
  await expect(bag.getByLabel('Разновидность')).toHaveValue('')
  const stored=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.beans.v1')||'[]'))
  expect(await stored()).toEqual([])
  await page.context().setOffline(true)
  await choices.getByRole('button',{name:'Колумбия',exact:true}).click()
  await bag.getByLabel('Название зерна').fill('Ручное название')
  await bag.getByText('Ещё о зерне (необязательно)',{exact:true}).click()
  await bag.getByLabel('Разновидность').fill('Катурра, Кастильо')
  await bag.getByRole('button',{name:'Подтвердить зерно',exact:true}).click()
  await page.getByLabel('Способ заваривания').selectOption('v60')
  expect(await stored()).toMatchObject([{name:'Ручное название',origin:'Колумбия',variety:'Катурра, Кастильо'}])
  await expect(page.getByRole('region',{name:'Стартовый рецепт'})).toContainText('15 г кофе · 240 г воды · 93 °C')
  expect(forbidden).toEqual([])
})

test('manual entry survives unavailable Paddle',async ({page})=>{
  await page.setViewportSize({width:320,height:568})
  let calls=0
  await page.route('**/local-ocr/paddle-rd-v4/**',route=>{calls++;return route.abort()})
  await page.goto('/#/')
  const bag=page.getByRole('region',{name:'Новая пачка кофе'})
  await bag.locator('input[type=file]').last().setInputFiles(fileURLToPath(new URL('../public/icons/icon-192.png',import.meta.url)))
  const scan=bag.getByRole('button',{name:/^(Прочитать|Повторить) на устройстве$/})
  const name=bag.getByLabel('Название зерна')
  await name.fill('Мой лот')
  await scan.click()
  await expect(bag.getByRole('status')).toContainText('Распознавание недоступно')
  await expect(bag.getByRole('button',{name:'Повторить на устройстве',exact:true})).toBeVisible()
  expect(calls).toBe(1)
  await expect(name).toHaveValue('Мой лот')
  await bag.getByRole('button',{name:'Отмена',exact:true}).click()
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.beans.v1')||'[]'))).toEqual([])
})

test('unsupported photo does not decode or call OCR; manual intake remains available',async({page})=>{
  let calls=0
  await page.route('**/local-ocr/paddle-rd-v4/**',route=>{calls++;return route.abort()})
  await page.goto('/#/')
  const bag=page.getByRole('region',{name:'Новая пачка кофе'})
  await bag.locator('input[type=file]').last().setInputFiles({name:'legacy.gif',mimeType:'image/gif',buffer:Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7','base64')})
  await expect(bag.getByRole('status')).toContainText('Выбери обычный JPEG или PNG')
  await expect(bag.getByRole('button',{name:/^(Прочитать|Повторить) на устройстве$/})).toHaveCount(0)
  expect(calls).toBe(0)
  await bag.getByLabel('Название зерна').fill('Ручной лот')
  await bag.getByRole('button',{name:'Подтвердить зерно',exact:true}).click()
  await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.beans.v1')||'[]'))).toMatchObject([{name:'Ручной лот'}])
})

test('oversized OCR output is rejected as a whole; manual draft remains intact',async({page})=>{
  await page.route('**/local-ocr/paddle-rd-v4/runtime.js*',route=>route.fulfill({
    contentType:'application/javascript',body:'export async function scan(){return {image:{width:500,height:500},items:Array.from({length:257},()=>({text:"Страна: Руанда",score:.99,poly:[[30,100],[350,100],[350,124],[30,124]]}))}}'
  }))
  await page.goto('/#/');const bag=page.getByRole('region',{name:'Новая пачка кофе'})
  await bag.locator('input[type=file]').last().setInputFiles(fileURLToPath(new URL('../public/icons/icon-192.png',import.meta.url)))
  await bag.getByLabel('Название зерна').fill('Сохранить ручной ввод')
  const before=await page.evaluate(()=>localStorage.getItem('brewmate.beans.v1'))
  await bag.getByRole('button',{name:/^(Прочитать|Повторить) на устройстве$/}).click()
  await expect(bag.getByRole('status')).toContainText('Распознавание недоступно')
  await expect(bag.getByRole('region',{name:'Распознанные данные'})).toHaveCount(0)
  await expect(bag.getByRole('button',{name:'Повторить на устройстве',exact:true})).toBeVisible()
  await expect(bag.getByLabel('Название зерна')).toHaveValue('Сохранить ручной ввод')
  expect(await page.evaluate(()=>localStorage.getItem('brewmate.beans.v1'))).toBe(before)
})
