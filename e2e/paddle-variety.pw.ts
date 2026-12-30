import { expect, test } from '@playwright/test'
import { fileURLToPath } from 'node:url'

test.use({serviceWorkers:'block'})
for (const width of [320,390]) test(`Paddle incomplete variety stays review-only at ${width}px`,async ({page,baseURL})=>{
  test.skip(process.env.VITE_BM_PADDLE_EXPERIMENT!=='1')
  await page.setViewportSize({width,height:width===320?568:844})
  const forbidden:string[]=[]
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(['data:','blob:'].includes(url.protocol) || (url.origin===new URL(baseURL!).origin && !url.pathname.startsWith('/api/') && route.request().method()==='GET')) return route.continue()
    forbidden.push(url.pathname)
    return route.abort()
  })
  // Controlled post-recognition boxes, not an optical benchmark.
  await page.route('**/local-ocr/paddle-rd-v1/runtime.js*',route=>route.fulfill({
    contentType:'application/javascript',body:`export async function scan(){
      const row=(text,y)=>({text,score:.99,poly:[[30,y],[350,y],[350,y+24],[30,y+24]]})
      return {image:{width:500,height:500},items:[row('Разновидность: Катурра,.',100),row('Страна: Колумбия',230)]}
    }`
  }))
  await page.goto('/#/')
  const bag=page.getByRole('region',{name:'Новая пачка кофе'})
  const [chooser]=await Promise.all([page.waitForEvent('filechooser'),bag.getByRole('button',{name:/^(Галерея|Добавить фото пачки)$/}).click()])
  await chooser.setFiles(fileURLToPath(new URL('../public/icons/icon-192.png',import.meta.url)))
  await bag.getByRole('button',{name:/^Новое распознавание \(/}).click()
  const choices=bag.getByRole('region',{name:'Предложения нового OCR'})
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

test('manual entry survives unavailable Paddle or default OFF',async ({page})=>{
  const enabled=process.env.VITE_BM_PADDLE_EXPERIMENT==='1'
  await page.setViewportSize({width:320,height:568})
  let calls=0
  await page.route('**/local-ocr/paddle-rd-v1/**',route=>{calls++;return route.abort()})
  await page.goto('/#/')
  const bag=page.getByRole('region',{name:'Новая пачка кофе'})
  await bag.locator('input[type=file]').last().setInputFiles(fileURLToPath(new URL('../public/icons/icon-192.png',import.meta.url)))
  const legacy=bag.getByRole('button',{name:'Прочитать на устройстве',exact:true})
  await expect(legacy).toBeVisible()
  const scan=bag.getByRole('button',{name:/^Новое распознавание \(/})
  const name=bag.getByLabel('Название зерна')
  await name.fill('Мой лот')
  if(enabled){
    await scan.click()
    await expect(bag.getByRole('status')).toContainText('Экспериментальное чтение недоступно')
    await expect(bag.getByRole('button',{name:'Повторить на устройстве',exact:true})).toBeVisible()
  } else await expect(scan).toHaveCount(0)
  expect(calls).toBe(enabled?1:0)
  await expect(name).toHaveValue('Мой лот')
  await bag.getByRole('button',{name:'Отмена',exact:true}).click()
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.beans.v1')||'[]'))).toEqual([])
})
