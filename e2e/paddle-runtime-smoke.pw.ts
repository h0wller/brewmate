import {expect,test,type Page} from '@playwright/test'
// Local synthetic pixels exercise actual pinned CPU/WASM inference. No optical
// accuracy or physical-phone claim. Assets must be staged by the pilot build.
test.use({serviceWorkers:'block'})
async function syntheticPhoto(page:Page){
  const encoded=await page.evaluate(()=>{
    const canvas=document.createElement('canvas');canvas.width=1100;canvas.height=620
    const ctx=canvas.getContext('2d')!
    ctx.fillStyle='white';ctx.fillRect(0,0,1100,620);ctx.fillStyle='black'
    ctx.font='bold 80px sans-serif';ctx.fillText('РУАНДА КИВУ',50,110)
    ctx.font='62px sans-serif';ctx.fillText('Страна: Руанда',50,240);ctx.fillText('Обработка: мытая',50,370);ctx.fillText('250 g',50,500)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  await page.getByRole('region',{name:'Новая пачка кофе'}).locator('input[type=file]').last().setInputFiles({name:'synthetic-ru-label.png',mimeType:'image/png',buffer:Buffer.from(encoded,'base64')})
}
test('actual sole Paddle reads synthetic Cyrillic label without auto filling',async({page,baseURL},info)=>{
  test.setTimeout(90_000)
  const requests:string[]=[],outside:string[]=[]
  await page.context().route('**/*',route=>{
    const url=new URL(route.request().url())
    if(url.protocol==='data:'||url.protocol==='blob:'||url.origin===new URL(baseURL!).origin&&route.request().method()==='GET'&&!url.pathname.startsWith('/api/'))return route.continue()
    outside.push(url.origin);return route.abort()
  })
  page.on('response',response=>{if(response.status()===200&&response.url().includes('/local-ocr/'))requests.push(new URL(response.url()).pathname)})
  await page.setViewportSize({width:390,height:844});await page.goto('/#/')
  const bag=page.getByRole('region',{name:'Новая пачка кофе'})
  await syntheticPhoto(page)
  const name=bag.getByLabel('Название зерна'),origin=bag.getByLabel('Страна или регион')
  const before=await page.evaluate(()=>localStorage.getItem('brewmate.beans.v1'))
  await bag.getByRole('button',{name:/^(Прочитать|Повторить) на устройстве$/}).click()
  await expect(bag.getByRole('status')).toContainText('Проверь предложения',{timeout:70_000})
  const choices=bag.getByRole('region',{name:'Распознанные данные'})
  await expect(choices).toBeVisible()
  console.log(JSON.stringify({requests,outside,choices:await choices.innerText()}))
  await expect(name).toHaveValue('');await expect(origin).toHaveValue('')
  expect(await page.evaluate(()=>localStorage.getItem('brewmate.beans.v1'))).toBe(before)
  expect(requests.some(p=>p.endsWith('/models/PP-OCRv5_mobile_det_onnx.tar'))).toBe(true)
  expect(requests.some(p=>p.endsWith('/models/cyrillic_PP-OCRv5_mobile_rec_onnx.tar'))).toBe(true)
  expect(outside).toEqual([])
  expect(requests.some(p=>p.includes('/v7/'))).toBe(false)
  await expect(bag.getByRole('button',{name:/Новое распознавание|эксперимент/i})).toHaveCount(0)
  await page.screenshot({path:info.outputPath('actual-proposals.png'),fullPage:true})
  const country=choices.getByRole('button',{name:'Руанда',exact:true})
  await expect(country).toBeVisible();await country.click()
  await expect(origin).toHaveValue('Руанда');await name.fill('Ручное название')
  expect(await page.evaluate(()=>localStorage.getItem('brewmate.beans.v1'))).toBe(before)
  await bag.getByRole('button',{name:'Подтвердить зерно',exact:true}).click()
  await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.beans.v1')||'[]'))).toMatchObject([{name:'Ручное название',origin:'Руанда'}])
})

test('actual worker can be stopped during model loading and retried without stale proposals',async({page})=>{
  test.setTimeout(90_000)
  let started!:()=>void,release!:()=>void
  const loading=new Promise<void>(r=>{started=r}),held=new Promise<void>(r=>{release=r})
  const pattern='**/local-ocr/paddle-rd-v4/models/*det*'
  await page.context().route(pattern,async route=>{started();await held;try{await route.continue()}catch{/* terminated worker */}})
  await page.setViewportSize({width:390,height:844});await page.goto('/#/');await syntheticPhoto(page)
  const bag=page.getByRole('region',{name:'Новая пачка кофе'}),scan=bag.getByRole('button',{name:/^(Прочитать|Повторить) на устройстве$/})
  const name=bag.getByLabel('Название зерна');await name.fill('Мой ручной лот')
  const before=await page.evaluate(()=>localStorage.getItem('brewmate.beans.v1'))
  try{
    await scan.click();await Promise.race([loading,new Promise((_,reject)=>setTimeout(()=>reject(Error('model request not observed')),20_000))])
    await bag.getByRole('button',{name:'Остановить чтение',exact:true}).click()
    await expect(scan).toBeVisible();await expect(bag.getByRole('region',{name:'Распознанные данные'})).toHaveCount(0)
    await expect(name).toHaveValue('Мой ручной лот')
    expect(await page.evaluate(()=>localStorage.getItem('brewmate.beans.v1'))).toBe(before)
  }finally{release();await page.context().unroute(pattern)}
  await scan.click()
  await expect(bag.getByRole('status')).toContainText('Проверь предложения',{timeout:70_000})
  await expect(bag.getByRole('region',{name:'Распознанные данные'}).getByRole('button',{name:'Руанда',exact:true})).toBeVisible()
  await expect(name).toHaveValue('Мой ручной лот')
  expect(await page.evaluate(()=>localStorage.getItem('brewmate.beans.v1'))).toBe(before)
})
test.describe('native warm cache',()=>{
  test.use({serviceWorkers:'allow'})
  test('actual warmed Paddle reads again after offline reload with cached assets',async({page,context})=>{
    test.setTimeout(120_000)
    await page.setViewportSize({width:390,height:844});await page.goto('/#/')
    await page.evaluate(async()=>{await navigator.serviceWorker.ready})
    await page.reload();await expect.poll(()=>page.evaluate(()=>!!navigator.serviceWorker.controller),{timeout:20_000}).toBe(true)
    const bag=page.getByRole('region',{name:'Новая пачка кофе'})
    const read=async()=>{await syntheticPhoto(page);await bag.getByRole('button',{name:/^(Прочитать|Повторить) на устройстве$/}).click();await expect(bag.getByRole('status')).toContainText('Проверь предложения',{timeout:70_000})
      await expect(bag.getByRole('region',{name:'Распознанные данные'}).getByRole('button',{name:'Руанда',exact:true})).toBeVisible();await expect(bag.getByLabel('Название зерна')).toHaveValue('')}
    await read()
    await expect.poll(()=>page.evaluate(async()=> (await (await caches.open('brewmate-paddle-rd-v4')).keys()).length),{timeout:20_000}).toBeGreaterThanOrEqual(7)
    const before=await page.evaluate(()=>localStorage.getItem('brewmate.beans.v1'))
    await context.setOffline(true)
    try{
      await page.reload();await read()
      expect(await page.evaluate(()=>localStorage.getItem('brewmate.beans.v1'))).toBe(before)
    }finally{await context.setOffline(false)}
  })
})
