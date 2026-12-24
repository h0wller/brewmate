import { expect, test, type BrowserContext, type Page } from '@playwright/test'

const EN = ['Coffee name: Amber Hill','Country: Rwanda','Variety: Bourbon','Process: washed','Altitude: 1850 m','Roast date: 2026-12-20']
const RU = ['Название: Солнечный','Страна: Колумбия','Сорт: Бурбон','Обработка: мытая','Высота: 1800 м','Дата обжарки: 20.12.2026']
const expected = {
  en: {name:'Amber Hill',origin:'Rwanda',variety:'Bourbon',height:'1850',elevationM:{min:1850,max:1850}},
  ru: {name:'Солнечный',origin:'Колумбия',variety:'Бурбон',height:'1800',elevationM:{min:1800,max:1800}},
}
const bag = (page:Page)=>page.getByRole('region',{name:'Новая пачка кофе'})
const stored = (page:Page)=>page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.beans.v1')||'[]'))
async function labelImage(page:Page,lines:string[],name:string) {
  const png=await page.evaluate(rows=>{
    const canvas=document.createElement('canvas')
    canvas.width=1000;canvas.height=650
    const ctx=canvas.getContext('2d')!
    ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height)
    ctx.fillStyle='#111';ctx.font='44px sans-serif'
    rows.forEach((row,i)=>ctx.fillText(row,40,80+i*90))
    return canvas.toDataURL('image/png').split(',')[1]!
  },lines)
  return {name,mimeType:'image/png',buffer:Buffer.from(png,'base64')}
}
async function photo(page:Page,file:Awaited<ReturnType<typeof labelImage>>,button:string) {
  const [chooser]=await Promise.all([page.waitForEvent('filechooser'),bag(page).getByRole('button',{name:button,exact:true}).click()])
  await chooser.setFiles(file)
  await expect(bag(page).getByRole('img',{name:'Выбранное фото пачки'})).toHaveJSProperty('naturalWidth',1000)
}
async function startLocal(page:Page,retry=false) {
  const section=bag(page)
  const disclosure=section.getByText('Прочитать без отправки фото',{exact:true})
  if(!await disclosure.evaluate(el=>el.parentElement?.hasAttribute('open')))await disclosure.click()
  await section.getByRole('button',{name:retry?'Повторить на устройстве':'Прочитать на устройстве',exact:true}).click()
}
async function checkLabel(page:Page,key:'en'|'ru',width:number) {
  const exp=expected[key],section=bag(page)
  await expect(section.getByRole('textbox',{name:'Название зерна',exact:true})).toHaveValue(exp.name,{timeout:60_000})
  await expect(section.getByRole('textbox',{name:'Страна или регион',exact:true})).toHaveValue(exp.origin)
  await expect(section.getByRole('combobox',{name:'Разновидность',exact:true})).toHaveValue(exp.variety)
  await expect(section.getByRole('combobox',{name:'Обработка',exact:true})).toHaveValue('washed')
  await expect(section.getByLabel('Высота, м над уровнем моря',{exact:true})).toHaveValue(exp.height)
  await expect(section.getByLabel('Дата обжарки',{exact:true})).toHaveValue('2026-12-20')
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
}
async function preventOutbound(context:BrowserContext,baseURL:string) {
  const origin=new URL(baseURL).origin,forbidden:string[]=[]
  context.on('request',request=>{
    const u=new URL(request.url())
    if(u.origin!==origin||request.method()!=='GET'||u.pathname.startsWith('/api/'))forbidden.push(request.method()+' '+u.pathname)
  })
  await context.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url())
    return url.origin===origin&&req.method()==='GET'&&!url.pathname.startsWith('/api/')?route.continue():route.abort()
  })
  return forbidden
}
async function controlPwa(page:Page){
  await page.goto('/#/')
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>undefined))
  await expect.poll(()=>page.evaluate(()=>!!navigator.serviceWorker.controller)).toBe(true)
}
for(const width of [320,390])for(const first of ['en','ru'] as const) {
  test(`actual OCR cycle ${first} cold online and other language warm offline at ${width}px`,async({page,context,baseURL},info)=>{
    test.setTimeout(120_000)
    await page.setViewportSize({width,height:width===320?568:844})
    const forbidden=await preventOutbound(context,baseURL!)
    await controlPwa(page)
    const a=await labelImage(page,first==='en'?EN:RU,'first.png')
    const second=first==='en'?'ru':'en'
    const b=await labelImage(page,second==='en'?EN:RU,'second.png')
    // Rapid replacement before recognition: only the selected second image is eligible.
    await photo(page,b,'Сфотографировать пачку')
    const before=await bag(page).getByRole('img',{name:'Выбранное фото пачки'}).getAttribute('src')
    await photo(page,a,'Переснять')
    await expect(bag(page).getByRole('img',{name:'Выбранное фото пачки'})).not.toHaveAttribute('src',before!)
    expect(await stored(page)).toEqual([])
    await startLocal(page)
    await checkLabel(page,first,width)
    expect(await stored(page)).toEqual([])
    await page.screenshot({path:info.outputPath('cold-online-confirm.png'),fullPage:true})
    // Cancel confirmation: no silently created bean.
    await bag(page).getByRole('button',{name:'Отмена',exact:true}).click()
    expect(await stored(page)).toEqual([])
    const cache=await page.evaluate(async()=>{
      const c=await caches.open('brewmate-local-ocr-v7');return (await c.keys()).map(r=>new URL(r.url).pathname)
    })
    expect(cache).toContain('/local-ocr/v7/worker.min.js')
    expect(cache.some(path=>path.includes('tesseract-core'))).toBe(true)
    await context.setOffline(true)
    await page.reload()
    expect(await page.evaluate(()=>navigator.onLine)).toBe(false)
    await photo(page,b,'Выбрать фото из галереи')
    await startLocal(page)
    await checkLabel(page,second,width)
    expect(await stored(page)).toEqual([])
    const confirmed=expected[second]
    // Explicit edit and confirmation, not an automatic imported fact.
    await bag(page).getByRole('textbox',{name:'Название зерна',exact:true}).fill(confirmed.name+' QA')
    await bag(page).getByRole('button',{name:'Подтвердить зерно',exact:true}).click()
    await expect.poll(()=>stored(page)).toMatchObject([{name:confirmed.name+' QA',origin:confirmed.origin,variety:confirmed.variety,process:'washed',elevationM:confirmed.elevationM,roastDate:'2026-12-20'}])
    expect(await stored(page)).toHaveLength(1)
    await page.reload()
    expect(await stored(page)).toHaveLength(1)
    expect(forbidden).toEqual([])
    await page.screenshot({path:info.outputPath('warm-offline-saved.png'),fullPage:true})
  })
}

for(const width of [320,390]) {
  test(`cold offline local OCR failure retains photo and retries online at ${width}px`,async({page,context,baseURL},info)=>{
    test.setTimeout(120_000)
    await page.setViewportSize({width,height:width===320?568:844})
    const forbidden=await preventOutbound(context,baseURL!)
    await controlPwa(page)
    const picture=await labelImage(page,EN,'retry.png')
    expect(await page.evaluate(async()=> (await (await caches.open('brewmate-local-ocr-v7')).keys()).length)).toBe(0)
    await context.setOffline(true)
    await photo(page,picture,'Сфотографировать пачку')
    const preview=bag(page).getByRole('img',{name:'Выбранное фото пачки'})
    const original=await preview.getAttribute('src')
    await startLocal(page)
    await expect(bag(page).getByRole('status')).toContainText('Для первой загрузки нужен интернет',{timeout:55_000})
    await expect(preview).toHaveAttribute('src',original!)
    await expect(bag(page).getByRole('button',{name:'Повторить на устройстве',exact:true})).toBeVisible()
    expect(await stored(page)).toEqual([])
    await page.screenshot({path:info.outputPath('cold-offline-failure.png'),fullPage:true})
    await context.setOffline(false)
    await startLocal(page,true)
    await checkLabel(page,'en',width)
    expect(await stored(page)).toEqual([])
    await bag(page).getByRole('button',{name:'Подтвердить зерно',exact:true}).click()
    await expect.poll(()=>stored(page)).toMatchObject([{name:'Amber Hill',origin:'Rwanda',process:'washed'}])
    expect(await stored(page)).toHaveLength(1)
    expect(forbidden).toEqual([])
  })
}

test.describe('actual OCR delayed response cancellation',()=>{
  test.use({serviceWorkers:'block'})
  for(const width of [320,390])test(`cancel during native OCR response then scan new photo at ${width}px`,async({page,context,baseURL})=>{
    test.setTimeout(90_000)
    await page.setViewportSize({width,height:width===320?568:844})
    const forbidden=await preventOutbound(context,baseURL!)
    // Instrument only response delivery, not the engine or text: the first
    // completed native recognize reply is held, then delivered after cancel.
    await page.addInitScript(()=>{
      const prototype=Worker.prototype
      const descriptor=Object.getOwnPropertyDescriptor(prototype,'onmessage')!
      let held=false
      Object.defineProperty(prototype,'onmessage',{...descriptor,set(handler){
        if(typeof handler!=='function')return descriptor.set!.call(this,handler)
        descriptor.set!.call(this,(event:MessageEvent)=>{
          if(!held&&event.data?.action==='recognize'&&event.data?.status==='resolve'){
            held=true
            Object.assign(window,{__ocrHeldText:event.data.data.text,__ocrRelease:()=>handler.call(this,event)})
            return
          }
          return handler.call(this,event)
        })
      }})
    })
    await page.goto('/#/beans')
    const add=page.getByRole('button',{name:'Добавить зерно',exact:true})
    await add.click()
    const a=await labelImage(page,EN,'cancelled.png')
    const b=await labelImage(page,RU,'new.png')
    await photo(page,a,'Сфотографировать пачку')
    await startLocal(page)
    await expect.poll(()=>page.evaluate(()=>Reflect.get(window,'__ocrHeldText')||''),{timeout:60_000}).toContain('Amber Hill')
    await expect(bag(page).getByRole('button',{name:'Читаю на устройстве…',exact:true})).toHaveAttribute('aria-disabled','true')
    await bag(page).getByRole('button',{name:'Отмена',exact:true}).click()
    await expect(add).toBeVisible()
    expect(await stored(page)).toEqual([])
    await add.click()
    await photo(page,b,'Выбрать фото из галереи')
    await startLocal(page)
    // Release the actual old completion into the old request's handler.
    await page.evaluate(()=>Reflect.get(window,'__ocrRelease')())
    await checkLabel(page,'ru',width)
    expect(await stored(page)).toEqual([])
    await bag(page).getByRole('button',{name:'Подтвердить зерно',exact:true}).click()
    await expect.poll(()=>stored(page)).toMatchObject([{name:'Солнечный',origin:'Колумбия'}])
    expect(await stored(page)).toHaveLength(1)
    expect(forbidden).toEqual([])
  })
})

test.describe('actual OCR negated process',()=>{
  test.use({serviceWorkers:'block'})
  for(const width of [320,390])for(const lang of ['en','ru'] as const)test(`negated process is unknown not a positive claim ${lang} at ${width}px`,async({page,context,baseURL},info)=>{
    test.setTimeout(90_000)
    await page.setViewportSize({width,height:width===320?568:844})
    const forbidden=await preventOutbound(context,baseURL!)
    await page.goto('/#/')
    const rows=[...(lang==='ru'?RU:EN)]
    rows[3]=lang==='ru'?'Обработка: немытая':'Process: not washed'
    await photo(page,await labelImage(page,rows,'negation.png'),'Сфотографировать пачку')
    await startLocal(page)
    await expect(bag(page).getByRole('textbox',{name:'Название зерна',exact:true})).toHaveValue(expected[lang].name,{timeout:60_000})
    await bag(page).getByText('Текст с этикетки',{exact:true}).click()
    await expect(bag(page).getByRole('button',{name:new RegExp(rows[3],'i')})).toBeVisible()
    const process=bag(page).getByRole('combobox',{name:'Обработка',exact:true})
    if(!await process.isVisible())await bag(page).getByText('Дополнить данные о зерне',{exact:true}).click()
    await page.screenshot({path:info.outputPath('process-read.png'),fullPage:true})
    await expect(process).toHaveValue('')
    await expect(process).not.toHaveAttribute('aria-describedby',/ocr/)
    await bag(page).getByRole('button',{name:'Подтвердить зерно',exact:true}).click()
    await expect.poll(()=>stored(page)).toHaveLength(1)
    expect((await stored(page))[0]).not.toHaveProperty('process')
    expect(forbidden).toEqual([])
  })
})
