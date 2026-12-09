import { test, expect } from '@playwright/test'

const cases = [
  { label: 'identity without reference', factor: null, radius: 8, n: 225, d50: 792, verdict: 'Помол в самый раз' },
  { label: 'incomplete shared 0.55', factor: 0.55, radius: 8, n: 225, d50: 436, verdict: 'Помол мелковат — сделай крупнее' },
  { label: 'incomplete shared 1.45', factor: 1.45, radius: 8, n: 225, d50: 1148, verdict: 'Помол крупноват — сделай мельче' },
  { label: 'corrected warning', factor: 0.55, radius: 6, n: 225, d50: 330, verdict: 'Помол мелковат — сделай крупнее' },
  { label: 'rejected low count', factor: 0.55, radius: 8, n: 128, d50: null, verdict: null },
] as const

for (const sample of cases) test(sample.label, async ({ page, context, baseURL }) => {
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
  }, { origin, factor: sample.factor })
  await page.goto('/#/grind')
  await page.getByRole('button', { name: 'средний', exact: true }).click()
  await page.getByLabel('Настройка кофемолки', { exact: true }).fill('24')
  if (sample.factor !== null) await expect(page.getByRole('status').filter({ hasText: 'Оптический анализ откалиброван' })).toContainText('×' + sample.factor.toFixed(2))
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
  }, { radius: sample.radius, n: sample.n })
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
  if (sample.verdict === null) {
    await expect(page.getByText('Снимок непригоден для рекомендации по помолу', { exact: true })).toBeVisible()
    await expect(page.getByText('Мало отдельных крупинок в кадре:', { exact: false })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Сохранить замер', exact: true })).toHaveCount(0)
    await page.reload()
    expect(await page.evaluate(() => ({
      checks: localStorage.getItem('brewmate.grindchecks.v1'),
      profiles: localStorage.getItem('brewmate.photo-grind-profiles.v1'),
    }))).toEqual(before)
  } else {
    await expect(page.getByText(sample.verdict, { exact: false })).toBeVisible()
    await expect(page.getByText('Различимых кандидатов учтено: 225', { exact: false })).toBeVisible()
    await expect(page.getByText('Масштаб: 20.0 пикс/мм.', { exact: true })).toBeVisible()
    // The browser computes the actual pixels; allow the 1 µm rounding boundary, not a verdict change.
    const result = page.getByText('Оценка помола ≈', { exact: false })
    const match = (await result.innerText()).match(/Оценка помола ≈\s*(\d+)\s*мкм/)
    expect(match).not.toBeNull()
    const d50 = Number(match![1])
    expect(Math.abs(d50-sample.d50!)).toBeLessThanOrEqual(1)
    if (sample.label === 'corrected warning') await expect(page.getByText('Снимок слишком далёкий', { exact: false })).toBeVisible()
    expect(await page.evaluate(() => localStorage.getItem('brewmate.grindchecks.v1'))).toBe(before.checks)
    await page.getByRole('button', { name: 'Сохранить замер', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Замер сохранён', exact: true })).toBeDisabled()
    const read = () => page.evaluate(() => ({
      checks: JSON.parse(localStorage.getItem('brewmate.grindchecks.v1') ?? '[]'),
      profiles: JSON.parse(localStorage.getItem('brewmate.photo-grind-profiles.v1') ?? '[]'),
    }))
    await expect.poll(async () => (await read()).checks.filter((x: { source: string }) => x.source === 'photo').length).toBe(1)
    const saved = await read()
    const photo = saved.checks.find((x: { source: string }) => x.source === 'photo')
    expect(photo).toMatchObject({ grinderId: 'comandante-c40', n: 225, setting: 24, d50 })
    expect(saved.profiles).toHaveLength(1)
    expect(saved.profiles[0]).toMatchObject({ grinderId: 'comandante-c40', checkId: photo.id, d50, measuredSetting: 24 })
    if (sample.factor !== null) expect(saved.checks.find((x: { id: string }) => x.id === 'legacy-other')).toEqual(JSON.parse(before.checks!)[0])
    await page.reload()
    await expect.poll(read).toEqual(saved)
    console.log('BROWSER_SIEVE_SAVED', JSON.stringify({ label: sample.label, d50, photo, profile: saved.profiles[0] }))
  }
  console.log('BROWSER_SIEVE_CASE', sample.label, 'unexpected requests', unexpected.length)
  expect(unexpected).toEqual([])
})
