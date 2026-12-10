import { test, expect } from '@playwright/test'
for (const [mode, failKey] of [
  ['photo', 'brewmate.grindchecks.v1'], ['sieve', 'brewmate.grindchecks.v1'], ['photo', 'brewmate.photo-grind-profiles.v1'],
] as const) test(mode+' acknowledges only durable writes; retry '+failKey, async ({ page, context, baseURL }) => {
  const origin = new URL(baseURL!).origin
  const unexpected: string[] = []
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin || url.pathname.startsWith('/api/')) {
      unexpected.push(url.origin === origin ? url.pathname : url.origin)
      return route.abort()
    }
    return route.continue()
  })
  await page.setViewportSize({ width: 1280, height: 1000 })
  await page.addInitScript(({ origin, factor }) => {
    if (location.origin !== origin || localStorage.getItem('__qa235_seeded')) return
    localStorage.setItem('brewmate.grinder.v1', JSON.stringify({ grinder: { id: 'comandante-c40' }, calibration: {} }))
    localStorage.setItem('brewmate.grindchecks.v1', JSON.stringify(factor === null ? [] : [{
      id: 'legacy-other', at: 1, grinderId: 'other', size: 'medium', source: 'sieve',
      d10: 650, d50: 735, d90: 850, n: 0, calibrationFactor: factor,
    }]))
    localStorage.setItem('__qa235_seeded', '1')
  }, { origin, factor: null })
  await page.goto('/#/grind')
  if (mode === 'sieve') await page.getByRole('button', { name: /Калибровка по ситам/ }).click()
  if (mode === 'photo') await page.getByRole('button', { name: 'средний', exact: true }).click()
  else await page.getByRole('button', { name: '600–900 мкм', exact: true }).click()
  await page.getByLabel('Настройка кофемолки', { exact: true }).fill('24')
  const bytes = await page.evaluate(({ radius, n }) => {
    const cv = document.createElement('canvas')
    cv.width = 1400; cv.height = 1000
    const cx = cv.getContext('2d')!
    const img = cx.createImageData(cv.width, cv.height)
    const data = img.data
    for (let i = 0; i < data.length; i += 4) { data[i] = data[i+1] = data[i+2] = 240; data[i+3] = 255 }
    const disc = (x0: number, y0: number, r: number, tone: number) => {
      for (let y = y0-r; y <= y0+r; y++) for (let x = x0-r; x <= x0+r; x++) {
        if ((x-x0)**2 + (y-y0)**2 <= r*r) {
          const i = (y*cv.width+x)*4
          data[i] = data[i+1] = data[i+2] = tone
        }
      }
    }
    disc(300, 400, 230, 150)
    for (let i = 0; i < n; i++) disc(650+(i%15)*40, 70+Math.floor(i/15)*40, radius, 40)
    cx.putImageData(img, 0, 0)
    return cv.toDataURL('image/png').split(',')[1]
  }, { radius: 8, n: 225 })
  const before = await page.evaluate(() => ({
    checks: localStorage.getItem('brewmate.grindchecks.v1'),
    profiles: localStorage.getItem('brewmate.photo-grind-profiles.v1'),
  }))
  await page.locator('input[type=file]').setInputFiles({ name: 'synthetic.png', mimeType: 'image/png', buffer: Buffer.from(bytes, 'base64') })
  const canvas = page.locator('canvas')
  const slider = page.getByRole('slider')
  await expect(slider).toBeVisible()
  await expect(canvas).toHaveJSProperty('width', 1400)
  // Move from a distant corner to the known synthetic coin centre. No app state hooks.
  await slider.fill('20')
  await canvas.scrollIntoViewIfNeeded()
  const box = await canvas.boundingBox()
  if (!box) throw Error('missing canvas')
  const pos = (x: number, y: number) => ({ x: box.x+x/1400*box.width, y: box.y+y/1000*box.height })
  const start = pos(1350, 950), end = pos(300, 400)
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(end.x, end.y, { steps: 4 })
  await page.mouse.up()
  await slider.fill('230')
  await expect(slider).toHaveValue('230')
  await page.getByRole('button', { name: '2 ₽', exact: true }).click()
  await page.getByRole('checkbox', { name: 'Кольцо совпадает с краями монеты, номинал выбран верно' }).check()
  await page.getByRole('button', { name: 'Измерить помол' }).click()

  const saveName=mode==='photo'?'Сохранить замер':'Сохранить как ситовой референс'
  const savedName=mode==='photo'?'Замер сохранён':'Ситовой референс сохранён'
  const save=page.getByRole('button',{name:mode==='photo'?saveName:/Сохранить как ситовой референс/})
  await expect(save).toBeEnabled()
  await page.evaluate(failKey=>{
    const orig=Storage.prototype.setItem
    Object.assign(window,{__qa142Attempts:0,__qa142OriginalSet:orig,__qa142FirstRaw:''})
    Storage.prototype.setItem=function(k,v){
      const w=window as unknown as {__qa142Attempts:number; __qa142FirstRaw:string}
      if(k==='brewmate.grindchecks.v1' && !w.__qa142FirstRaw) w.__qa142FirstRaw=v
      if(k===failKey){ w.__qa142Attempts++; throw Error('QA quota') }
      return orig.call(this,k,v)
    }
  },failKey)
  await save.click()
  await expect.poll(()=>page.evaluate(()=>(window as unknown as {__qa142Attempts:number}).__qa142Attempts)).toBeGreaterThan(0)
  await expect(page.locator('.storageWarn')).toBeVisible()
  const after=await page.evaluate(()=>({checks:localStorage.getItem('brewmate.grindchecks.v1'),profiles:localStorage.getItem('brewmate.photo-grind-profiles.v1')}))
  const success=await page.getByRole('button',{name:savedName,exact:true}).count()
  console.log('QA142_GRIND_ACK',JSON.stringify({mode,before,after,success,unexpected}))
  if (failKey==='brewmate.grindchecks.v1') expect(after.checks).toBe(before.checks)
  else expect(JSON.parse(after.checks!)).toHaveLength(1)
  expect(unexpected).toEqual([])
  expect(success,'no full success label after refused persistence').toBe(0)
  expect(after.profiles,'no newly confirmed dangling profile').toBe(before.profiles)
  await expect(save).toBeEnabled()
  await expect(page.getByText('Незавершённое сохранение помола',{exact:true})).toBeVisible()
  const attempted = await page.evaluate(()=>JSON.parse((window as unknown as {__qa142FirstRaw:string}).__qa142FirstRaw))
  await page.evaluate(()=>{
    Storage.prototype.setItem=(window as unknown as {__qa142OriginalSet:typeof Storage.prototype.setItem}).__qa142OriginalSet
    location.hash='#/brew'
  })
  // Client-side navigation (not a reload) retains the App-level intent.
  await page.getByRole('button',{name:'Повторить сохранение замера',exact:true}).click()
  await expect(page.getByText('Незавершённое сохранение помола',{exact:true})).toHaveCount(0)
  const persisted=await page.evaluate(()=>({
    rows:JSON.parse(localStorage.getItem('brewmate.grindchecks.v1')??'[]'),
    profiles:JSON.parse(localStorage.getItem('brewmate.photo-grind-profiles.v1')??'[]'),
  }))
  expect(persisted.rows).toEqual(attempted)
  expect(persisted.rows).toHaveLength(1)
  expect(persisted.rows[0].source).toBe(mode)
  if(mode==='photo'){
    expect(persisted.profiles).toHaveLength(1)
    expect(persisted.profiles[0].checkId).toBe(persisted.rows[0].id)
  }else expect(persisted.profiles).toEqual([])
  expect(unexpected).toEqual([])
  console.log('QA142_RETRY',JSON.stringify({mode,failKey,persisted}))
})

test('marker-only deletion survives reload; exact retry keeps sibling and marker',async({page,context,baseURL})=>{
  const origin=new URL(baseURL!).origin
  await context.route('**/*',route=>{const url=new URL(route.request().url());return url.origin===origin&&!url.pathname.startsWith('/api/')?route.continue():route.abort()})
  await page.addInitScript(({origin})=>{
    if(location.origin!==origin||localStorage.getItem('__qa142_delete_seed'))return
    const a={id:'first',at:100,createdAt:100,updatedAt:100,grinderId:'comandante-c40',setting:24,size:'medium',source:'photo',d10:400,d50:600,d90:900,n:30}
    localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:{id:'comandante-c40'},calibration:{}}))
    localStorage.setItem('brewmate.grindchecks.v1',JSON.stringify([a,{...a,id:'sibling',at:110,createdAt:110,updatedAt:110,setting:26}]))
    localStorage.setItem('__qa142_delete_seed','1')
  },{origin})
  await page.goto('/#/grind')
  const before=await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.grindchecks.v1')!))
  await page.evaluate(()=>{const orig=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k==='brewmate.grindchecks.v1')throw Error('QA quota');return orig.call(this,k,v)}})
  page.once('dialog',d=>d.accept())
  await page.getByRole('button',{name:'Удалить замер: настройка 24',exact:true}).click()
  await expect(page.getByText('Удаление замера не завершено',{exact:true})).toBeVisible()
  const marker=await page.evaluate(()=>localStorage.getItem('brewmate.deleted.v1'))
  expect(JSON.parse(marker!).first).toBeGreaterThan(0)
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.grindchecks.v1')!))).toEqual(before)
  await page.reload()
  await expect(page.getByText('Удаление замера не завершено',{exact:true})).toBeVisible()
  await expect(page.getByRole('button',{name:'Удалить замер: настройка 24',exact:true})).toHaveCount(0)
  await page.getByRole('button',{name:'Завершить удаление замера',exact:true}).click()
  await expect(page.getByText('Удаление замера не завершено',{exact:true})).toHaveCount(0)
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.grindchecks.v1')!))).toEqual([before[1]])
  expect(await page.evaluate(()=>localStorage.getItem('brewmate.deleted.v1'))).toBe(marker)
})
test('mount and reload never overwrite incompatible grind history',async({page,context,baseURL})=>{
  const origin=new URL(baseURL!).origin
  const raw=' {"futureFormat":2,"records":[1,2]} '
  await context.route('**/*',route=>{const url=new URL(route.request().url());return url.origin===origin&&!url.pathname.startsWith('/api/')?route.continue():route.abort()})
  await page.addInitScript(({origin,raw})=>{if(location.origin!==origin||localStorage.getItem('__qa142_bad_seed'))return;localStorage.setItem('brewmate.grindchecks.v1',raw);localStorage.setItem('__qa142_bad_seed','1')},{origin,raw})
  await page.goto('/#/grind')
  await expect(page.getByText(/Исходная история помола не читается/)).toBeVisible()
  expect(await page.evaluate(()=>localStorage.getItem('brewmate.grindchecks.v1'))).toBe(raw)
  await page.reload()
  await expect(page.getByText(/Исходная история помола не читается/)).toBeVisible()
  expect(await page.evaluate(()=>localStorage.getItem('brewmate.grindchecks.v1'))).toBe(raw)
  await expect(page.getByRole('button',{name:'Скачать исходную историю помола'})).toBeVisible()
})
