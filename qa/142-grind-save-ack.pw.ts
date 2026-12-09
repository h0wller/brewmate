import { test, expect } from '@playwright/test'
for (const mode of ['photo','sieve'] as const) test(mode+' refuses false success after a check write failure', async ({ page, context, baseURL }) => {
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
  await page.evaluate(()=>{
    const orig=Storage.prototype.setItem
    Object.assign(window,{__qa142Attempts:0})
    Storage.prototype.setItem=function(k,v){
      if(k==='brewmate.grindchecks.v1'){
        const w=window as unknown as {__qa142Attempts:number}
        w.__qa142Attempts++
        throw Error('QA quota')
      }
      return orig.call(this,k,v)
    }
  })
  await save.click()
  await expect.poll(()=>page.evaluate(()=>(window as unknown as {__qa142Attempts:number}).__qa142Attempts)).toBeGreaterThan(0)
  await expect(page.locator('.storageWarn')).toBeVisible()
  const after=await page.evaluate(()=>({checks:localStorage.getItem('brewmate.grindchecks.v1'),profiles:localStorage.getItem('brewmate.photo-grind-profiles.v1')}))
  const success=await page.getByRole('button',{name:savedName,exact:true}).count()
  console.log('QA142_GRIND_ACK',JSON.stringify({mode,before,after,success,unexpected}))
  expect(after.checks).toBe(before.checks)
  expect(unexpected).toEqual([])
  expect.soft(success,'no success label after refused persistence').toBe(0)
  expect.soft(after.profiles,'no newly confirmed dangling profile').toBe(before.profiles)
  expect.soft((await save.count()) === 1 && await save.isEnabled({timeout:1000}).catch(()=>false),'measurement remains available for retry').toBe(true)
})
