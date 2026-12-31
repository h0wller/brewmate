import { expect,test } from '@playwright/test'
import { encodePng,renderQr,blank } from './qr-intake-images'
import { paddleRuntimeRoute,paddleFixture } from './paddle-fixture'
test.use({serviceWorkers:'block'})
for(const width of [320,390]) {
  test(`QR photo intake stays review-only at ${width}px`,async({page,baseURL})=>{
    await page.setViewportSize({width,height:width===320?568:844})
    const external:string[]=[]
    await page.route('**/*',route=>{
      const url=new URL(route.request().url())
      if(['data:','blob:'].includes(url.protocol)||url.origin===new URL(baseURL!).origin&&route.request().method()==='GET'&&!url.pathname.startsWith('/api/'))return route.continue()
      external.push(url.href);return route.abort()
    })
    await page.route(paddleRuntimeRoute,route=>route.fulfill({contentType:'application/javascript',body:paddleFixture(['Страна: Колумбия'])}))
    await page.goto('/#/')
    const bag=page.getByRole('region',{name:'Новая пачка кофе'})
    const file=bag.locator('input[type=file]').last()
    const before=await page.evaluate(()=>JSON.stringify(Object.fromEntries(Object.entries(localStorage).sort())))
    const upload=async(buffer:Buffer)=>{
      await file.setInputFiles({name:'synthetic.png',mimeType:'image/png',buffer})
      await bag.getByRole('button',{name:/^(Прочитать|Повторить) на устройстве$/}).click()
      await expect(bag.getByRole('region',{name:'Распознанные данные'})).toContainText('Колумбия')
    }
    await upload(encodePng(renderQr('https://roaster.example/coffee/kenya')))
    const result=bag.getByRole('region',{name:'QR с упаковки'})
    await expect(result).toBeVisible()
    await result.getByText('Данные QR', {exact:false}).first().click()
    await expect(result).toContainText('roaster.example')
    await expect(bag.getByLabel('Название зерна')).toHaveValue('')
    expect(page.context().pages()).toHaveLength(1)
    expect(await page.evaluate(()=>JSON.stringify(Object.fromEntries(Object.entries(localStorage).sort())))).toBe(before)
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await upload(encodePng(renderQr('javascript:alert(1)')))
    await expect(result).toBeVisible()
    await expect(result).not.toContainText('roaster.example')
    expect(await result.getByRole('link').count()).toBe(0)
    await upload(encodePng(blank(200,200)))
    await expect(result).toHaveCount(0)
    await bag.getByLabel('Название зерна').fill('Мой лот')
    await bag.getByRole('button',{name:'Отмена',exact:true}).click()
    expect(await page.evaluate(()=>JSON.stringify(Object.fromEntries(Object.entries(localStorage).sort())))).toBe(before)
    expect(external).toEqual([])
  })
}

test('CoffeeJSON offers only a unique literal name; explicit action, no write before save',async({page})=>{
  await page.route(paddleRuntimeRoute,route=>route.fulfill({ contentType:'application/javascript',body:paddleFixture(['Страна: Колумбия']) }))
  await page.goto('/#/')
  const bag=page.getByRole('region',{name:'Новая пачка кофе'})
  const result=bag.getByRole('region',{name:'QR с упаковки'})
  const file=bag.locator('input[type=file]').last()
  const name=bag.getByLabel('Название зерна')
  const before=await page.evaluate(()=>localStorage.getItem('brewmate.beans.v1'))
  const scan=async(beans:unknown[])=>{
    const data=JSON.stringify({coffeejson:'1.0',beans})
    await file.setInputFiles({name:'synthetic.png',mimeType:'image/png',buffer:encodePng(renderQr(data))})
    await bag.getByRole('button',{name:/^(Прочитать|Повторить) на устройстве$/}).click()
    await expect(result).toBeVisible()
    await result.getByText('Данные QR',{exact:false}).first().click()
  }
  await scan([{id:'bean'}])
  await expect(result.getByRole('button',{name:'Использовать название'})).toHaveCount(0)
  await scan([{id:'a',name:'Один'},{id:'b',name:'Два'}].map((x,i)=>({...x,name:i?'Two':'One'})))
  await expect(result.getByRole('button',{name:'Использовать название'})).toHaveCount(0)
  await scan([{id:'bean',name:'QR Kenya'}])
  await expect(name).toHaveValue('')
  await result.getByRole('button',{name:'Использовать название'}).click()
  await expect(name).toHaveValue('QR Kenya')
  expect(await page.evaluate(()=>localStorage.getItem('brewmate.beans.v1'))).toBe(before)
  await bag.getByRole('button',{name:'Подтвердить зерно',exact:true}).click()
  await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.beans.v1')||'[]'))).toMatchObject([{name:'QR Kenya'}])
})

test('old QR decode cannot publish after removal; original OCR scan remains available',async({page})=>{
  await page.route(paddleRuntimeRoute,route=>route.fulfill({contentType:'application/javascript',body:paddleFixture(['Страна: Колумбия'])}))
  await page.addInitScript(()=>{
    const bitmap=window.createImageBitmap
    let calls=0
    window.createImageBitmap=(async(...args:Parameters<typeof bitmap>)=>{
      calls++; if(calls===1){
        Object.assign(window,{__testQrBitmapStarted:true})
        await new Promise(r=>setTimeout(r,1500))
      }
      return bitmap(...args)
    }) as typeof bitmap
  })
  await page.goto('/#/')
  const bag=page.getByRole('region',{name:'Новая пачка кофе'})
  const file=bag.locator('input[type=file]').last()
  await file.setInputFiles({name:'old.png',mimeType:'image/png',buffer:encodePng(renderQr('https://old.example'))})
  await bag.getByRole('button',{name:'Прочитать на устройстве'}).click()
  await expect.poll(()=>page.evaluate(()=>Boolean((window as Window & {__testQrBitmapStarted?:boolean}).__testQrBitmapStarted))).toBe(true)
  await bag.getByRole('button',{name:'Остановить чтение'}).click()
  await file.setInputFiles({name:'new.png',mimeType:'image/png',buffer:encodePng(renderQr('https://new.example'))})
  await bag.getByRole('button',{name:'Прочитать на устройстве'}).click()
  const result=bag.getByRole('region',{name:'QR с упаковки'})
  await expect(result).toBeVisible()
  await result.getByText('Данные QR',{exact:false}).first().click()
  await expect(result).toContainText('new.example')
  await page.waitForTimeout(1600)
  await expect(result).not.toContainText('old.example')
})

test.describe('native offline QR',()=>{
  test.use({serviceWorkers:'allow'})
  test('QR remains available in a cold offline scan with OCR assets not warmed',async({page,context})=>{
    test.setTimeout(90000)
    await page.goto('/#/')
    await page.evaluate(async()=>{await navigator.serviceWorker.ready})
    await page.reload()
    await expect.poll(()=>page.evaluate(()=>Boolean(navigator.serviceWorker.controller)),{timeout:20000}).toBe(true)
    const before=await page.evaluate(()=>localStorage.getItem('brewmate.beans.v1'))
    await context.setOffline(true)
    try{
      await page.reload()
      const bag=page.getByRole('region',{name:'Новая пачка кофе'})
      await bag.locator('input[type=file]').last().setInputFiles({name:'qr.png',mimeType:'image/png',buffer:encodePng(renderQr('https://roaster.example/coffee'))})
      await bag.getByRole('button',{name:'Прочитать на устройстве'}).click()
      const result=bag.getByRole('region',{name:'QR с упаковки'})
      await expect(result).toBeVisible({timeout:70000})
      await result.getByText('Данные QR',{exact:false}).first().click()
      await expect(result).toContainText('roaster.example')
      await expect(bag.getByLabel('Название зерна')).toHaveValue('')
      expect(await page.evaluate(()=>localStorage.getItem('brewmate.beans.v1'))).toBe(before)
      await bag.getByRole('button',{name:'Отмена',exact:true}).click()
    }finally{await context.setOffline(false)}
  })
})

test('unavailable decoder does not block Paddle and same photo QR retry works',async({page})=>{
  let decoderRequests=0
  await page.route(/\/assets\/jsQR-[^/]+\.js(?:\?|$)/,route=>{
    decoderRequests++
    return decoderRequests===1?route.abort():route.continue()
  })
  await page.route(paddleRuntimeRoute,route=>route.fulfill({contentType:'application/javascript',body:paddleFixture(['Страна: Колумбия'])}))
  await page.goto('/#/')
  const bag=page.getByRole('region',{name:'Новая пачка кофе'})
  await bag.locator('input[type=file]').last().setInputFiles({name:'qr.png',mimeType:'image/png',buffer:encodePng(renderQr('https://roaster.example'))})
  await bag.getByRole('button',{name:'Прочитать на устройстве'}).click()
  const choices=bag.getByRole('region',{name:'Распознанные данные'})
  await expect(choices).toContainText('Колумбия')
  expect(decoderRequests).toBe(1)
  await expect(bag.getByRole('region',{name:'QR с упаковки'})).toHaveCount(0)
  await bag.getByRole('button',{name:'Повторить на устройстве'}).click()
  await expect(bag.getByRole('region',{name:'QR с упаковки'})).toBeVisible()
  expect(decoderRequests).toBe(2)
  await expect(choices).toContainText('Колумбия')
  await bag.getByRole('button',{name:'Повторить на устройстве'}).click()
  await expect(bag.getByRole('region',{name:'QR с упаковки'})).toBeVisible()
  expect(decoderRequests).toBe(2)
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.beans.v1')||'[]'))).toEqual([])
})

for(const width of [320,390]) test(`QR photo supports missing or rejected createImageBitmap at ${width}px`,async({page,baseURL})=>{
  await page.setViewportSize({width,height:width===320?568:844})
  await page.addInitScript(()=>{
    if(innerWidth===320)Object.defineProperty(window,'createImageBitmap',{value:undefined,configurable:true})
    else window.createImageBitmap=async()=>{throw new DOMException('Format not supported','NotSupportedError')}
  })
  const external:string[]=[]
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(['data:','blob:'].includes(url.protocol)||url.origin===new URL(baseURL!).origin&&route.request().method()==='GET'&&!url.pathname.startsWith('/api/'))return route.continue()
    external.push(url.href);return route.abort()
  })
  await page.route(paddleRuntimeRoute,route=>route.fulfill({contentType:'application/javascript',body:paddleFixture(['Страна: Колумбия'])}))
  await page.goto('/#/')
  const bag=page.getByRole('region',{name:'Новая пачка кофе'})
  const read=bag.getByRole('button',{name:'Прочитать на устройстве'})
  const original=await page.evaluate(()=>JSON.stringify(Object.fromEntries(Object.entries(localStorage).sort())))
  await bag.locator('input[type=file]').last().setInputFiles({name:'qr.png',mimeType:'image/png',buffer:encodePng(renderQr('https://roaster.example/coffee'))})
  await read.click()
  await expect(bag.getByRole('region',{name:'Распознанные данные'})).toContainText('Колумбия')
  const result=bag.getByRole('region',{name:'QR с упаковки'})
  await expect(result).toBeVisible()
  await result.getByText('Данные QR',{exact:false}).first().click()
  await expect(result).toContainText('roaster.example')
  await expect(bag.getByLabel('Название зерна')).toHaveValue('')
  expect(await page.evaluate(()=>JSON.stringify(Object.fromEntries(Object.entries(localStorage).sort())))).toBe(original)
  await bag.getByRole('button',{name:'Убрать',exact:true}).click()
  await expect(result).toHaveCount(0)
  expect(page.context().pages()).toHaveLength(1)
  expect(external).toEqual([])
})

test('two actual QR codes in one local photo keep explicit manual bean to V60 path',async({page,baseURL})=>{
  test.setTimeout(90000)
  await page.setViewportSize({width:390,height:844})
  const codes=['ONE','TWO'].map(name=>renderQr(JSON.stringify({coffeejson:'1.0',beans:[{id:name,name}]})))
  const photo=blank(codes[0].width+codes[1].width+60,Math.max(...codes.map(x=>x.height))+40)
  codes.forEach((code,index)=>{
    const x=index===0?10:codes[0].width+50
    for(let y=0;y<code.height;y++)photo.pixels.set(code.pixels.subarray(y*code.width,(y+1)*code.width),(y+20)*photo.width+x)
  })
  const external:string[]=[]
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(['data:','blob:'].includes(url.protocol)||url.origin===new URL(baseURL!).origin&&route.request().method()==='GET'&&!url.pathname.startsWith('/api/'))return route.continue()
    external.push(url.href);return route.abort()
  })
  await page.goto('/#/')
  const bag=page.getByRole('region',{name:'Новая пачка кофе'})
  const original=await page.evaluate(()=>JSON.stringify(Object.fromEntries(Object.entries(localStorage).sort())))
  await bag.locator('input[type=file]').last().setInputFiles({name:'two.png',mimeType:'image/png',buffer:encodePng(photo)})
  await bag.getByRole('button',{name:'Прочитать на устройстве'}).click()
  const result=bag.getByRole('region',{name:'QR с упаковки'})
  await expect(result).toBeVisible({timeout:70000})
  await result.getByText('Данные QR',{exact:false}).first().click()
  await expect(result.getByRole('region',{name:'Исходный текст QR'})).toHaveCount(2)
  await expect(result).toContainText('ONE');await expect(result).toContainText('TWO')
  await expect(result.getByRole('button',{name:'Использовать название'})).toHaveCount(0)
  await expect(bag.getByLabel('Название зерна')).toHaveValue('')
  expect(await page.evaluate(()=>JSON.stringify(Object.fromEntries(Object.entries(localStorage).sort())))).toBe(original)
  await bag.getByLabel('Название зерна').fill('Мой проверенный лот')
  await bag.getByRole('button',{name:'Подтвердить зерно',exact:true}).click()
  await expect(page.getByRole('heading',{name:'Мой проверенный лот'})).toBeVisible()
  await page.getByRole('combobox',{name:'Способ заваривания',exact:true}).selectOption('v60')
  await page.getByRole('region',{name:'Стартовый рецепт'}).getByRole('button',{name:'Заварить',exact:true}).click()
  await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
  await expect(page.getByRole('button',{name:'Старт',exact:true})).toBeEnabled()
  const stored=await page.evaluate(()=>({beans:JSON.parse(localStorage.getItem('brewmate.beans.v1')||'[]'),recipes:JSON.parse(localStorage.getItem('brewmate.recipes.v1')||'[]')}))
  expect(stored.beans).toHaveLength(1);expect(stored.recipes).toHaveLength(1)
  expect(stored.recipes[0]).toMatchObject({beanId:stored.beans[0].id,method:'v60',title:'Мой проверенный лот · V60'})
  expect(external).toEqual([])
})

test('pending QR is interrupted on persisted pagehide and same file can be scanned again',async({page,baseURL})=>{
  await page.setViewportSize({width:320,height:568})
  const external:string[]=[]
  let paddleRequests=0
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(['data:','blob:'].includes(url.protocol)||url.origin===new URL(baseURL!).origin&&route.request().method()==='GET'&&!url.pathname.startsWith('/api/'))return route.continue()
    external.push(url.href);return route.abort()
  })
  await page.route(paddleRuntimeRoute,route=>{
    paddleRequests++
    return route.fulfill({contentType:'application/javascript',body:paddleFixture(['Страна: Колумбия'])})
  })
  await page.addInitScript(()=>{
    const bitmap=window.createImageBitmap
    const pending={started:false,finished:false,release:undefined as (()=>void)|undefined}
    Object.assign(window,{__testQrLifecycle:pending})
    let first=true
    window.createImageBitmap=(async(...args:Parameters<typeof bitmap>)=>{
      if(!first)return bitmap(...args)
      first=false;pending.started=true
      await new Promise<void>(resolve=>{pending.release=resolve})
      const image=await bitmap(...args)
      pending.finished=true
      return image
    }) as typeof bitmap
  })
  await page.goto('/#/')
  const bag=page.getByRole('region',{name:'Новая пачка кофе'})
  const input=bag.locator('input[type=file]').last()
  const name=bag.getByLabel('Название зерна')
  const result=bag.getByRole('region',{name:'QR с упаковки'})
  const choices=bag.getByRole('region',{name:'Распознанные данные'})
  const stop=bag.getByRole('button',{name:'Остановить чтение'})
  const before=await page.evaluate(()=>JSON.stringify(Object.fromEntries(Object.entries(localStorage).sort())))
  const photo={name:'same.png',mimeType:'image/png',buffer:encodePng(renderQr('https://same.example/coffee'))}
  const lifecycle=()=>page.evaluate(()=>{
    // Synthetic persisted lifecycle, not a claim about a real BFCache navigation.
    window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}))
    window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))
  })
  const state=()=>page.evaluate(()=>{
    const pending=(window as Window & {__testQrLifecycle?:{started:boolean;finished:boolean}}).__testQrLifecycle
    return {started:pending?.started,finished:pending?.finished}
  })
  await input.setInputFiles(photo)
  await name.fill('Мой проверенный лот')
  await bag.getByRole('button',{name:'Прочитать на устройстве'}).click()
  await expect.poll(state).toEqual({started:true,finished:false})
  await expect(stop).toBeVisible()
  await lifecycle()
  await expect(stop).toHaveCount(0)
  await expect(bag.getByRole('button',{name:'Повторить на устройстве'})).toBeEnabled()
  await expect(bag.getByText(/Чтение прервано.*Повтори/)).toBeVisible()
  await expect(name).toHaveValue('Мой проверенный лот')
  await page.evaluate(()=>{
    const pending=(window as Window & {__testQrLifecycle?:{release?:()=>void}}).__testQrLifecycle
    pending?.release?.()
  })
  await expect.poll(state).toEqual({started:true,finished:true})
  await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
  await expect(result).toHaveCount(0)
  await expect(choices).toHaveCount(0)
  expect(paddleRequests).toBe(0)
  expect(await page.evaluate(()=>JSON.stringify(Object.fromEntries(Object.entries(localStorage).sort())))).toBe(before)
  await input.setInputFiles(photo)
  await bag.getByRole('button',{name:'Прочитать на устройстве'}).click()
  await expect(choices).toContainText('Колумбия')
  await result.getByText('Данные QR',{exact:false}).first().click()
  await expect(result).toContainText('same.example')
  await lifecycle()
  await expect(choices).toContainText('Колумбия')
  await expect(result).toContainText('same.example')
  await expect(name).toHaveValue('Мой проверенный лот')
  expect(await page.evaluate(()=>JSON.stringify(Object.fromEntries(Object.entries(localStorage).sort())))).toBe(before)
  expect(external).toEqual([])
  expect(page.context().pages()).toHaveLength(1)
})
