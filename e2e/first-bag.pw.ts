import { openBeanPassport, openBeanContext } from './bean-disclosures'
import { chromium, webkit, expect, test, type Locator, type Page } from '@playwright/test'
import glossarySeed from '../bean-glossary.json' with { type: 'json' }

const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGN8tD6fgRTARJLqUQ2jGoaUBgBQ3QIggE2fygAAAABJRU5ErkJggg==', 'base64')
const image = { name: 'bag.png', mimeType: 'image/png', buffer: tinyPng }
test.use({ serviceWorkers: 'block' })
const detailsTitle = 'Ещё о зерне (необязательно)'
const rawTitle = 'Исходный текст распознавания'
const readLocal = 'Прочитать на устройстве'
const retryLocal = 'Повторить на устройстве'
const bagRegion = (page: Page) => page.getByRole('region', { name: 'Новая пачка кофе' })
const storedBeans = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.beans.v1') || '[]'))
const reads = (page: Page) => page.evaluate(() => (window as unknown as {qaOcrReads?: string[]}).qaOcrReads ?? [])
async function mockLocalOcr(page: Page, outcomes: Array<string | null | { pending: string }>) {
  let cloud = 0
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    // WebKit may route in-memory data/blob decoding as a request; these do not leave the device.
    if (['data:', 'blob:', 'about:'].includes(url.protocol)) return route.continue()
    if (route.request().method() === 'GET' && ['127.0.0.1', 'localhost'].includes(url.hostname)) return route.continue()
    cloud++
    return route.abort()
  })
  await page.route('**/api/vision', async route => { cloud++; await route.abort() })
  // Controlled post-recognition boxes. This does not claim optical accuracy.
  await page.route('**/local-ocr/paddle-rd-v4/runtime.js*', route =>
    route.fulfill({ contentType: 'application/javascript', body: `
      const outcomes = ${JSON.stringify(outcomes)};
      let i = 0;
      const rows = text => String(text ?? '').split('\\n').filter(Boolean).map((text,index) => {
        const y=40+70*index;
        return {text,score:.99,poly:[[30,y],[960,y],[960,y+24],[30,y+24]]};
      });
      export async function scan(photo) {
        const bytes=new Uint8Array(await photo.arrayBuffer());
        (window.qaOcrReads ??= []).push('data:'+photo.type+';base64,'+btoa(String.fromCharCode(...bytes)));
        let result=outcomes[i++];
        if(result === null) throw new Error('Synthetic local OCR failure');
        if(typeof result === 'object') { await new Promise(resolve=>{window.qaReleaseOcr=resolve;}); result=result.pending; }
        const items=rows(result);
        return {image:{width:1000,height:Math.max(500,100+items.length*70)},items};
      }` }))
  return () => expect(cloud).toBe(0)
}
async function selectSuggestions(bag:Locator,values:string[]) {
  const choices=bag.getByRole('region',{name:'Распознанные данные'});
  for(const value of values) await choices.getByRole('button',{name:value,exact:true}).click();
}
async function selectPhoto(page: Page, bag: Locator, label = 'Камера', file = image) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), bag.getByRole('button', { name: label, exact: true }).click()])
  await chooser.setFiles(file)
}
async function openDetails(bag: Locator) {
  const details = bag.locator('details.compact-bag-details').filter({hasText:'Ещё о зерне (необязательно)'})
  if (!await details.evaluate(el => (el as HTMLDetailsElement).open)) await details.locator('summary').click()
}
async function assertOneForm(bag: Locator) {
  await expect(bag.getByRole('form')).toHaveCount(1)
  await expect(bag.getByRole('button', { name: 'Подтвердить зерно', exact: true })).toHaveCount(1)
  await expect(bag.getByRole('button', { name: /Распознать этикетку|Повторить распознавание|Ввести вручную/i })).toHaveCount(0)
}


for (const width of [320, 390]) {
  test(`offline first V60 explains the starter, linked roaster and journal plans at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const region = (name: string) => page.getByRole('region', { name })
    const fits = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await page.goto('/#/')
    await expect(region('Новая пачка кофе')).toBeVisible()
    await context.setOffline(true)
    await button('Ввести вручную').click()
    await page.getByLabel('Название зерна').fill('Эфиопия Сидамо')
    if (width === 390) {
      await page.getByText(detailsTitle, { exact: true }).click()
      await page.getByLabel('Разновидность').fill('Gesha')
    } else {
      await expect(page.getByLabel('Разновидность')).toBeHidden()
      await expect(page.getByLabel('Обжарка', { exact: true })).toBeHidden()
      await expect(button('Подтвердить зерно')).toBeInViewport()
    }
    await button('Подтвердить зерно').click()
    await page.getByLabel('Способ заваривания').selectOption('v60')
    const lot = page.url()
    const starter = region('Стартовый рецепт')
    const baseReason = 'Почему этот план? Базовый V60 — на 1 г кофе берём 16 г воды.'
    await expect(starter.getByText('Почему этот план?').locator('..')).toHaveText(baseReason)
    await expect(starter).toContainText('15 г кофе · 240 г воды · 93 °C')
    await fits()
    await starter.getByRole('button', { name: 'Заварить', exact: true }).click()
    await expect(button('Старт')).toBeEnabled()
    await expect(page.getByRole('timer')).toHaveText('0:00')
    await page.getByRole('button', { name: /Изменить рецепт/ }).click()
    await page.getByLabel('Температура, °C', { exact: true }).fill('91')
    await page.getByText('Источник: рецепт обжарщика', { exact: true }).click()
    await page.getByLabel('Ссылка на рецепт обжарщика').fill('https://roaster.example/sidamo')
    await button('Сохранить').click()
    await expect(page).toHaveURL(/#\/recipes$/)

    await page.goto(lot)
    const roaster = region('Рецепт обжарщика для этой партии')
    await expect(roaster).toContainText('Почему этот план? Ты привязал рецепт обжарщика к этой партии.')
    await expect(roaster).toContainText('91 °C')
    await page.getByText('Посмотреть стартовый рецепт').click()
    await expect(starter).toContainText(baseReason)
    await fits()
    await button('Заварить по рецепту обжарщика').click()
    await expect(button('Старт')).toBeEnabled()
    await page.clock.install()
    await page.clock.fastForward(5000)
    await expect(page.getByRole('timer')).toHaveText('0:00')
    await button('Старт').click()
    await page.clock.fastForward(181000)
    await page.getByRole('button', { name: /Записать в журнал/ }).click()
    await expect(page.getByRole('region', { name: 'Быстрая оценка' })).toBeVisible()
    if (width === 320) {
      const mark = page.locator('details.guided-stored-decision:not([open]) > summary')
      if (await mark.isVisible()) await mark.click()
      await button('Повторить').click()
    } else {
      const rating = page.locator('details.study-rating:not([open]) > summary')
      if (await rating.isVisible()) await rating.click()
      await button('Оценка: 4 из 5').click()
      await button('Баланс').click()
      await expect(button('Баланс')).toHaveAttribute('aria-pressed', 'true')
    }
    await page.goto(lot)
    const journal = region('Рецепт из журнала для этой партии')
    await expect(journal).toContainText(width === 320
      ? 'Почему этот план? В журнале ты выбрал «Повторить» для чашки из этой партии.'
      : 'Почему этот план? В журнале у чашки из этой партии отметка «Баланс» и оценка 4 из 5.')
    await expect(roaster).toHaveCount(0)
    await fits()
    await button('Заварить по плану из журнала').click()
    await expect(button('Старт')).toBeEnabled()
    await page.clock.fastForward(5000)
    await expect(page.getByRole('timer')).toHaveText('0:00')
  })

  test(`photo on Today confirms editable label before making a starter plan at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
    const noCloud = await mockLocalOcr(page, ['Coffee name: Руанда\nVariety: Red Bourbon\nProcess: washed\nAltitude: 1700–1900 m\nRoast: light\nTemperature: 100'])
    await page.goto('/#/')
    const bag = bagRegion(page)
    await selectPhoto(page, bag)
    await assertOneForm(bag)
    expect(await storedBeans(page)).toEqual([])
    expect(await reads(page)).toEqual([])
    await bag.getByRole('button', { name: readLocal, exact: true }).click()
    await expect(bag.getByLabel('Название зерна')).toHaveValue('')
    await selectSuggestions(bag,['Руанда','Red Bourbon','washed','Altitude: 1700–1900 m','light'])
    await expect(bag.getByLabel('Название зерна')).toHaveValue('Руанда')
    await expect(bag.getByLabel('Страна или регион')).toHaveValue('')
    await expect(bag.getByLabel('Разновидность')).toBeHidden()
    await expect(bag.locator('.compact-bag-details summary')).toContainText(/Red Bourbon.*1700–1900/)
    await openDetails(bag)
    await expect(bag.getByRole('combobox', { name: 'Обработка' })).toHaveValue('washed')
    await expect(bag.getByLabel('Разновидность', { exact: true })).toHaveValue('Red Bourbon')
    await expect(bag.getByLabel('Высота, м над уровнем моря')).toHaveValue('1700–1900')
    noCloud()
    expect(await storedBeans(page)).toEqual([])
    await bag.getByLabel('Название зерна').fill('Руанда Киву')
    await bag.getByRole('button', { name: 'Подтвердить зерно' }).click()
    await expect(page.getByRole('heading', { name: 'Руанда Киву' })).toBeVisible()
    await expect(page.getByText('Мытый · Red Bourbon · 1700–1900 м', { exact: true })).toBeVisible()
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.beans.v1') || '[]'))).toMatchObject([
      { name: 'Руанда Киву', variety: 'Red Bourbon', process: 'washed', elevationM: { min: 1700, max: 1900 } },
    ])
    await page.getByRole('combobox', { name: 'Способ заваривания', exact: true }).selectOption('v60')
    await expect(page.getByRole('combobox', { name: 'Вода', exact: true })).toHaveCount(0)
    const plan = page.getByRole('region', { name: 'Стартовый рецепт' })
    await expect(plan.getByText('Почему этот план?').locator('..')).toHaveText('Почему этот план? Базовый V60 — для светлой обжарки вода горячее.')
    await expect(plan.locator('details')).not.toHaveAttribute('open', '')
    await expect(plan.getByRole('button', { name: 'Заварить', exact: true })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') || '[]'))).toEqual([])
    await plan.getByRole('button', { name: 'Заварить', exact: true }).click()
    await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
    await expect(page.getByRole('button', { name: 'Старт', exact: true })).toBeVisible()
    const water = page.getByRole('combobox', { name: 'Вода для этой чашки (необязательно)', exact: true })
    await expect(water).toHaveCount(1)
    await expect(water).toHaveValue('')
    const timerGrind = page.locator('.timer-summary').getByText(/Помол ·/).first()
    await expect(timerGrind).toBeVisible()
    expect((await timerGrind.boundingBox())?.width).toBeGreaterThan(width / 2)
    const [storedPlan] = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') || '[]'))
    expect(storedPlan).toMatchObject({ title: 'Руанда Киву · V60', method: 'v60', doseG: 15 })
    expect(storedPlan.waterTdsBand).toBeUndefined()
    expect(storedPlan.tempC).not.toBe(100)
  })
}

test('starter V60 explains the actual dark and fresh roast adjustments', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-03-10T12:00:00Z'))
  await page.goto('/#/')
  const bag = page.getByRole('region', { name: 'Новая пачка кофе' })
  await bag.getByRole('button', { name: 'Ввести вручную' }).click()
  await bag.getByLabel('Название зерна').fill('Бразилия')
  await openDetails(bag)
  await bag.getByRole('combobox', { name: 'Обжарка', exact: true }).selectOption('dark')
  await bag.getByLabel('Дата обжарки').fill('2026-03-09')
  await bag.getByRole('button', { name: 'Подтвердить зерно' }).click()
  await page.getByLabel('Способ заваривания').selectOption('v60')
  const plan = page.getByRole('region', { name: 'Стартовый рецепт' })
  await expect(plan).toContainText('Базовый V60 — для тёмной обжарки вода прохладнее, для свежей обжарки предсмачивание дольше.')
  await plan.getByRole('button', { name: 'Заварить' }).click()
  await expect(page.getByRole('timer')).toHaveText('0:00')
  const [recipe] = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!))
  expect(recipe.tempC).toBe(90)
  expect(recipe.steps[0].duration).toBe(60)
})

test('local photo failure and manual path both keep the first bean editable', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 })
  const noCloud = await mockLocalOcr(page, [null, null])
  await page.goto('/#/')
  const bag = bagRegion(page)
  await bag.getByRole('button', { name: 'Ввести вручную' }).click()
  await expect(bag.getByLabel('Название зерна')).toBeFocused()
  await bag.getByLabel('Название зерна').fill('Не сохранять')
  await bag.getByRole('button', { name: 'Отмена' }).click()
  await expect(bag.getByRole('button', { name: 'Ввести вручную' })).toBeFocused()
  await selectPhoto(page, bag, 'Галерея')
  await assertOneForm(bag)
  const photo = bag.getByRole('img', { name: 'Выбранное фото пачки' })
  const photoUrl = await photo.getAttribute('src')
  expect(photoUrl).toMatch(/^blob:/)
  await bag.getByRole('button', { name: readLocal }).click()
  await expect(bag.getByRole('status')).toContainText('Распознавание недоступно')
  await expect(bag.getByRole('button', { name: retryLocal })).toBeVisible()
  await expect(photo).toHaveAttribute('src', photoUrl!)
  await expect(bag.getByLabel('Название зерна')).toHaveValue('')
  await bag.getByRole('button', { name: 'Отмена' }).click()
  await expect(photo).toHaveCount(0)
  expect(await storedBeans(page)).toEqual([])
  await selectPhoto(page, bag, 'Галерея')
  await bag.getByRole('button', { name: readLocal }).click()
  await expect(bag.getByRole('status')).toContainText('Распознавание недоступно')
  await expect(photo).toBeVisible()
  await bag.getByLabel('Название зерна').fill('Зерно без сети')
  await openDetails(bag)
  await bag.getByLabel('Высота, м над уровнем моря').fill('2000–1800')
  await bag.getByRole('button', { name: 'Подтвердить зерно' }).click()
  await expect(bag.getByRole('alert')).toContainText('Укажи число или диапазон')
  await expect(bag.getByLabel('Высота, м над уровнем моря')).toHaveAttribute('aria-invalid', 'true')
  expect(await storedBeans(page)).toEqual([])
  await bag.getByLabel('Высота, м над уровнем моря').fill('')
  await bag.getByRole('button', { name: 'Подтвердить зерно' }).click()
  await expect(page.getByRole('heading', { name: 'Зерно без сети' })).toBeVisible()
  await expect(photo).toHaveCount(0)
  expect(await reads(page)).toHaveLength(2)
  expect(await storedBeans(page)).toMatchObject([{ name: 'Зерно без сети' }])
  noCloud()
})

test('V60 saves a simple water choice without guessing chemistry or adding a profile', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.addInitScript(() => {
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify([{
      id: 'plain-water', title: 'V60', method: 'v60', doseG: 15, waterG: 250, tempC: 93, createdAt: 1,
      steps: [{ duration: 180, pourTo: 250 }],
    }]))
  })
  await page.goto('/#/brew/plain-water')
  const water = page.getByRole('combobox', { name: 'Вода для этой чашки (необязательно)', exact: true })
  await expect(water).toHaveValue('')
  await water.selectOption({ label: 'Бутилированная без газа' })
  await page.getByRole('button', { name: 'Старт', exact: true }).click()
  await page.getByRole('button', { name: 'Пауза', exact: true }).click()
  await page.getByRole('button', { name: /Закончить и записать/ }).click()
  await expect(page.getByText('Вода чашки · Бутилированная без газа', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1')!)[0].waterSnapshot))
    .toEqual({ name: 'Бутилированная без газа' })
  expect(await page.evaluate(() => localStorage.getItem('brewmate.water-profiles.v1'))).toBeNull()
  const mark = page.locator('details.guided-stored-decision:not([open]) > summary')
  if (await mark.isVisible()) await mark.click()
  await page.getByRole('button', { name: 'Создать рецепт', exact: true }).click()
  await expect(page.getByText('Вода исходной чашки · Бутилированная без газа', { exact: true })).toBeVisible()
  await expect(water).toHaveValue('')
})

test('empty scans and local failures keep the same photo and require explicit retry', async ({ page }) => {
  const noCloud = await mockLocalOcr(page, ['', null, null, 'Coffee name: Кения\nCountry: Nyeri'])
  await page.goto('/#/')
  const bag = bagRegion(page)
  await selectPhoto(page, bag)
  const photo = bag.getByRole('img')
  const url = await photo.getAttribute('src')
  await bag.getByRole('button', { name: readLocal }).click()
  for (const [index, reason] of [/Не нашёл надёжных данных/, /Распознавание недоступно/, /Распознавание недоступно/].entries()) {
    await expect(bag.getByRole('status')).toContainText(reason)
    await expect(bag.getByLabel('Название зерна')).toHaveValue('')
    await expect(photo).toHaveAttribute('src', url!)
    await assertOneForm(bag)
    expect(await reads(page)).toHaveLength(index + 1)
    expect(await storedBeans(page)).toEqual([])
    await bag.getByRole('button', { name: retryLocal }).click()
  }
  await expect(bag.getByLabel('Название зерна')).toHaveValue('')
  await selectSuggestions(bag,['Кения'])
  await expect(bag.getByLabel('Название зерна')).toHaveValue('Кения')
  const inputs = await reads(page)
  expect(inputs).toHaveLength(4)
  expect(new Set(inputs).size).toBe(1)
  noCloud()
})

test('camera scan accepts a local PNG without createImageBitmap and never transmits the original', async ({ page }) => {
  await page.addInitScript(() => {
    window.createImageBitmap = async () => { throw new DOMException('Format not supported', 'NotSupportedError') }
  })
  const noCloud = await mockLocalOcr(page, ['Coffee name: С камеры'])
  await page.goto('/#/')
  const bag = bagRegion(page)
  await selectPhoto(page, bag)
  await bag.getByRole('button', { name: readLocal }).click()
  await selectSuggestions(bag,['С камеры'])
  await expect(bag.getByLabel('Название зерна')).toHaveValue('С камеры')
  expect(await reads(page)).toEqual(['data:image/png;base64,'+tinyPng.toString('base64')])
  noCloud()
})

test('reviews and replaces a local photo without sending it', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.addInitScript(() => {
    const revoke = URL.revokeObjectURL.bind(URL)
    const revoked: string[] = []
    Object.defineProperty(window, 'testRevokedPhotoUrls', { value: revoked })
    URL.revokeObjectURL = (url: string) => {
      revoked.push(url)
      revoke(url)
    }
  })
  let requests = 0
  await page.route('**/api/vision', async route => { requests++; await route.abort() })
  await page.goto('/#/')
  const bag = page.getByRole('region', { name: 'Новая пачка кофе' })
  await expect(bag.getByRole('button', { name: 'Ввести вручную', exact: true })).toBeVisible()
  const select = async (label: string, name: string) => {
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      bag.getByRole('button', { name: label, exact: true }).click(),
    ])
    await chooser.setFiles({ ...image, name })
  }
  await select('Камера', 'first.png')
  const preview = bag.getByRole('img', { name: 'Выбранное фото пачки' })
  await expect(preview).toBeVisible()
  await expect(preview).toHaveJSProperty('naturalWidth', 16)
  await expect(preview).toHaveAttribute('src', /^blob:/)
  const firstUrl = await preview.getAttribute('src')
  await select('Переснять', 'second.png')
  await expect(preview).not.toHaveAttribute('src', firstUrl!)
  await expect(preview).toHaveJSProperty('naturalWidth', 16)
  const secondUrl = await preview.getAttribute('src')
  await bag.getByLabel('Название зерна').fill('Мой ввод')
  await bag.getByRole('button', { name: 'Убрать', exact: true }).click()
  await expect(preview).toHaveCount(0)
  await expect(bag.getByLabel('Название зерна')).toHaveValue('Мой ввод')
  await assertOneForm(bag)
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'testRevokedPhotoUrls'))).toEqual([firstUrl, secondUrl])
  expect(requests).toBe(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
})

for (const width of [320, 390]) test(`can read a clear label on device without sending the photo at ${width}px`, async ({ context, page, baseURL }) => {
  await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
  test.setTimeout(90_000)
  const origin = new URL(baseURL!).origin
  const outbound: string[] = []
  const assets: string[] = []
  const requests = (req: { method(): string; url(): string }) => {
    const url = new URL(req.url())
    if (url.origin !== origin || req.method() !== 'GET' || url.pathname === '/api/vision') outbound.push(req.url())
    if (url.pathname.startsWith('/local-ocr/')) assets.push(url.pathname)
  }
  context.on('request', requests)
  await context.route('**/*', route => {
    const r = route.request()
    return r.method() === 'GET' && new URL(r.url()).origin === origin
      ? route.continue()
      : route.abort()
  })
  await page.goto('/#/')
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 900
    canvas.height = 490
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.fillStyle = '#121212'
    ctx.font = '44px sans-serif'
    const lines = ['Coffee name: Rwanda Kivu', 'Country: Rwanda', 'Variety: Bourbon', 'Process: washed', 'Altitude: 1850 m']
    lines.forEach((text, i) => ctx.fillText(text, 40, 90 + 75 * i))
    return canvas.toDataURL('image/png').split(',')[1]!
  })
  const bag = page.getByRole('region', { name: 'Новая пачка кофе' })
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), bag.getByRole('button', { name: 'Камера' }).click()])
  await chooser.setFiles({ name: 'test-label.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
  await expect(bag.getByRole('img')).toHaveJSProperty('naturalWidth', 900)
  expect(assets).toHaveLength(0)
  await assertOneForm(bag)
  await bag.getByRole('button', { name: readLocal }).click()
  await expect(bag.getByRole('status')).toContainText('Проверь предложения',{timeout:70_000})
  await expect(bag.getByLabel('Название зерна')).toHaveValue('')
  await expect(bag.getByLabel('Страна или регион')).toHaveValue('')
  await selectSuggestions(bag,['Rwanda Kivu','Rwanda','Bourbon','washed','Altitude: 1850 m'])
  await expect(bag.getByRole('textbox', { name: 'Название зерна', exact: true })).toHaveValue('Rwanda Kivu')
  const raw = bag.getByRole('region', { name: 'Текст с этикетки' })
  await expect(raw).toBeHidden()
  await expect(bag.locator('.compact-bag-details summary')).toContainText(/Bourbon.*1850/)
  await expect(bag.getByLabel('Разновидность')).toBeHidden()
  await openDetails(bag)
  await expect(bag.getByRole('textbox', { name: 'Страна или регион', exact: true })).toHaveValue('Rwanda')
  const variety = bag.getByLabel('Разновидность', { exact: true })
  const process = bag.getByRole('combobox', { name: 'Обработка', exact: true })
  const elevation = bag.getByLabel('Высота, м над уровнем моря', { exact: true })
  await expect(variety).toHaveValue('Bourbon')
  await expect(process).toHaveValue('washed')
  await expect(elevation).toHaveValue('1850')
  await bag.getByText(rawTitle, { exact: true }).click()
  await expect(raw).toContainText('Coffee name: Rwanda Kivu')
  await expect(bag.getByLabel('Куда вставить строку')).toHaveCount(0)
  await expect(bag.getByRole('button', { name: /Coffee name: Rwanda Kivu/i })).toHaveCount(0)
  await bag.getByText(rawTitle, { exact: true }).click()
  await expect(raw).toBeHidden()
  await page.screenshot({path: test.info().outputPath('ocr-evidence.png'), fullPage:true})
  await variety.fill('Gesha')
  await process.selectOption('natural')
  await elevation.fill('1700')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  expect(assets).toContain('/local-ocr/paddle-rd-v4/runtime.js')
  expect(assets.some(path=>path.includes('/local-ocr/v7/'))).toBe(false)
  expect(outbound).toEqual([])
  expect(await storedBeans(page)).toEqual([])
  await bag.getByRole('button', { name: 'Подтвердить зерно' }).click()
  await expect.poll(() => storedBeans(page)).toMatchObject([{ name: 'Rwanda Kivu', origin: 'Rwanda', variety: 'Gesha', process: 'natural', elevationM: { min: 1700, max: 1700 } }])
  expect(outbound).toEqual([])
})

test('unclassified local text remains raw and manual edits survive retry', async ({ context, page, baseURL }) => {
  test.setTimeout(90_000)
  const width = page.viewportSize()?.width === 390 ? 390 : 320
  await page.setViewportSize({ width, height: 568 })
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value: string) => {
          if (Reflect.has(window, 'copiedLabel')) throw new Error('Clipboard permission denied')
          Reflect.set(window, 'copiedLabel', value)
        },
      },
    })
  })
  const origin = new URL(baseURL!).origin
  let outbound = 0
  await context.route('**/*', route => {
    const r = route.request()
    const url = new URL(r.url())
    if (r.method() === 'GET' && url.origin === origin && url.pathname !== '/api/vision') return route.continue()
    outbound++
    return route.abort()
  })
  await page.goto('/#/')
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 750
    canvas.height = 300
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.fillStyle = '#111'
    ctx.font = '58px sans-serif'
    const lines = ['NORTH STAR', 'KIVU', 'Washing Station', 'Rwanda']
    lines.forEach((line, i) => ctx.fillText(line, 36, 60 + 72 * i))
    return canvas.toDataURL('image/png').split(',')[1]!
  })
  const bag = page.getByRole('region', { name: 'Новая пачка кофе' })
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), bag.getByRole('button', { name: 'Камера' }).click()])
  await chooser.setFiles({ name: 'unlabelled.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
  await bag.getByRole('button', { name: readLocal }).click()
  await expect(bag.getByRole('button', { name: retryLocal })).toBeVisible({ timeout: 60_000 })
  const name = bag.getByLabel('Название зерна', { exact: true })
  const country = bag.getByLabel('Страна или регион', { exact: true })
  await expect(name).toHaveValue('')
  const raw = bag.getByRole('region', { name: 'Текст с этикетки' })
  await expect(raw).toBeHidden()
  const photo = bag.getByRole('img')
  const photoUrl = await photo.getAttribute('src')
  await bag.getByText(rawTitle, { exact: true }).click()
  await expect(raw).toContainText(/KIVU.*Washing Station/s)
  await expect(bag.getByLabel('Куда вставить строку')).toHaveCount(0)
  const copy = bag.getByRole('button', { name: 'Скопировать весь текст' })
  await copy.click()
  await expect(bag.getByText('Текст с этикетки скопирован.', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'copiedLabel'))).toMatch(/NORTH STAR\s+KIVU\s+Washing Station\s+Rwanda/)
  await copy.click()
  await expect(bag.getByText(/Копирование недоступно/)).toBeVisible()
  await expect(copy).toBeVisible()
  await expect(raw).toContainText(/KIVU.*Washing Station/s)
  await expect(name).toHaveAttribute('maxlength', '120')
  await name.fill('A'.repeat(120))
  await name.press('End')
  await name.pressSequentially('B')
  await expect(name).toHaveValue('A'.repeat(120))
  await name.fill('KIVU Washing Station')
  await country.fill('Кения')
  await openDetails(bag)
  await bag.getByLabel('Разновидность').fill('Bourbon')
  await bag.getByRole('button', { name: retryLocal }).press('Enter')
  await expect(bag.getByRole('button', { name: retryLocal })).toBeVisible({ timeout: 60_000 })
  await expect(name).toHaveValue('KIVU Washing Station')
  await expect(country).toHaveValue('Кения')
  await expect(bag.getByLabel('Разновидность')).toHaveValue('Bourbon')
  await expect(photo).toHaveAttribute('src', photoUrl!)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  expect(await storedBeans(page)).toEqual([])
  await bag.getByRole('button', { name: 'Подтвердить зерно' }).click()
  await expect(page.getByRole('heading', { name: 'KIVU Washing Station' })).toBeVisible()
  await expect(photo).toHaveCount(0)
  expect(await storedBeans(page)).toMatchObject([{ name: 'KIVU Washing Station', origin: 'Кения', variety: 'Bourbon' }])
  expect(outbound).toBe(0)
})

async function varietyField(bag: Locator, initial: string) {
  const field = bag.getByLabel('Разновидность', { exact: true })
  await expect(field).toBeEditable()
  await expect(field).toHaveValue(initial)
  const options = await field.evaluate((input: HTMLInputElement) => Array.from(input.list?.options ?? [], option => option.value))
  expect(options).toEqual(expect.arrayContaining(['Bourbon', 'Gesha', 'Geisha', 'SL28']))
  return field
}

for (const width of [320, 390]) {
  test(`manual first bag keeps a custom variety offline at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
    await page.goto('/#/')
    const bag = page.getByRole('region', { name: 'Новая пачка кофе' })
    await expect(bag).toBeVisible()
    await context.setOffline(true)
    await bag.getByRole('button', { name: 'Ввести вручную' }).press('Enter')
    await bag.getByLabel('Название зерна').fill('Колумбия Уила')
    await bag.getByText(detailsTitle, { exact: true }).click()
    const variety = await varietyField(bag, '')
    await bag.locator('select').and(bag.getByLabel('Обработка')).press('Tab')
    await expect(variety).toBeFocused()
    const custom = 'Huila Experimental 42'
    await page.keyboard.type(custom)
    await variety.press('Tab')
    await expect(variety).toHaveValue(custom)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    const beans = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.beans.v1') || '[]'))
    expect(await beans()).toEqual([])
    await bag.getByRole('button', { name: 'Подтвердить зерно' }).press('Enter')
    await expect(page.getByRole('heading', { name: 'Колумбия Уила' })).toBeVisible()
    expect(await beans()).toMatchObject([{ name: 'Колумбия Уила', variety: custom }])
  })

  test(`partial local scan after error keeps photo and requires a name at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
    const noCloud = await mockLocalOcr(page, [null, 'Country: Руанда\nProcess: washed\nVariety: Red Bourbon'])
    await page.goto('/#/')
    const bag = bagRegion(page)
    await selectPhoto(page, bag)
    const preview = bag.getByRole('img')
    const photo = await preview.getAttribute('src')
    await bag.getByRole('button', { name: readLocal }).click()
    await expect(bag.getByRole('status')).toContainText('Распознавание недоступно')
    const retry = bag.getByRole('button', { name: retryLocal })
    await expect(retry).toBeVisible()
    await expect(preview).toHaveAttribute('src', photo!)
    await assertOneForm(bag)
    await retry.click()
    const name = bag.getByLabel('Название зерна')
    await expect(bag.getByLabel('Страна или регион')).toHaveValue('')
    await selectSuggestions(bag,['Руанда','washed','Red Bourbon'])
    await expect(bag.getByLabel('Страна или регион')).toHaveValue('Руанда')
    await expect(name).toHaveValue('')
    const sent = await reads(page)
    expect(sent).toHaveLength(2)
    expect(sent[1]).toBe(sent[0])
    await expect(bag.locator('.compact-bag-details summary')).toContainText('Red Bourbon')
    const date = bag.getByLabel('Дата обжарки')
    await expect(date).toBeHidden()
    const save = bag.locator('button[type=submit]')
    await expect(save).toHaveCount(1)
    await save.click()
    await expect(name).toBeFocused()
    expect(await storedBeans(page)).toEqual([])
    await name.fill('Киву')
    await openDetails(bag)
    await expect(bag.getByRole('combobox', { name: 'Обработка' })).toHaveValue('washed')
    const variety = await varietyField(bag, 'Red Bourbon')
    await bag.getByRole('combobox', { name: 'Обработка' }).press('Tab')
    await expect(variety).toBeFocused()
    await variety.fill('Geisha')
    await variety.press('Tab')
    await expect(variety).toHaveValue('Geisha')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await date.fill('2026-03-10')
    await expect(date).toBeVisible()
    expect(await storedBeans(page)).toEqual([])
    await save.click()
    await expect(page.getByRole('heading', { name: 'Киву', exact: true })).toBeVisible()
    expect(await storedBeans(page)).toMatchObject([{ name: 'Киву', roastDate: '2026-03-10', origin: 'Руанда', process: 'washed', variety: 'Geisha' }])
    await expect(page.getByRole('timer')).toHaveCount(0)
    noCloud()
  })

  test(`long scanned name and roast details stay intact until confirmation at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
    const bean = { name: 'Эфиопия Гуджи '.repeat(7).trim(), roastLevel: 'light', roastDate: '2026-03-10', notes: 'Мёд' }
    const noCloud = await mockLocalOcr(page, [`Coffee name: ${bean.name}\nRoast: light\nRoast date: 2026-03-10\nNotes: Мёд`])
    await page.goto('/#/')
    const bag = bagRegion(page)
    await selectPhoto(page, bag)
    await bag.getByRole('button', { name: readLocal }).click()
    const name = bag.getByLabel('Название зерна')
    await expect(name).toHaveValue('')
    await selectSuggestions(bag,[bean.name,'light','2026-03-10','Мёд'])
    await expect(name).toHaveValue(bean.name)
    expect(await name.evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true)
    await expect(bag.getByLabel('Страна или регион')).toBeVisible()
    await expect(bag.getByLabel('Дата обжарки')).toBeHidden()
    await expect(bag.getByLabel('Заметки с пачки')).toBeHidden()
    await expect(bag.locator('.compact-bag-details summary')).toContainText('Светлая')
    await openDetails(bag)
    await expect(bag.getByRole('combobox', { name: 'Обжарка', exact: true })).toHaveValue('light')
    await expect(bag.getByLabel('Дата обжарки')).toHaveValue('2026-03-10')
    await expect(bag.getByLabel('Заметки с пачки')).toHaveValue('Мёд')
    await varietyField(bag, '')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    expect(await storedBeans(page)).toEqual([])
    await expect(page.getByRole('timer')).toHaveCount(0)
    noCloud()
  })
}

for (const width of [320, 390]) {
  test(`English first-bag pilot preserves the original label data at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
    await page.goto('/?lang=en#/')
    const bag = page.getByRole('region', { name: 'New bag of coffee' })
    await expect(bag).toHaveAttribute('lang', 'en')
    await expect(page.locator('html')).toHaveAttribute('lang', 'ru')
    await expect(bag.getByRole('button', { name: 'Camera' })).toBeVisible()
    await bag.locator('input[type=file]').last().setInputFiles(image)
    await expect(bag.getByRole('img', { name: 'Selected photo of the coffee bag' })).toBeVisible()
    await expect(bag.getByRole('button', { name: 'Scan on this device', exact: true })).toBeVisible()
    await context.setOffline(true)
    await bag.getByLabel('Coffee name').fill('Эфиопия Сидамо')
    await expect(bag.getByLabel('Country or region')).toBeVisible()
    await bag.getByText('More about the coffee (optional)', { exact: true }).click()
    await bag.getByLabel('Country or region').fill('Эфиопия')
    await bag.getByLabel('Processing').selectOption({ label: 'Washed' })
    await bag.getByLabel('Variety').fill('Gesha')
    await bag.getByLabel('Elevation, m above sea level').fill('1800')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await bag.getByRole('button', { name: 'Confirm coffee' }).click()
    await expect(page.getByRole('heading', { name: 'Эфиопия Сидамо', exact: true })).toBeVisible()
    await page.getByLabel('Brew method').selectOption('v60')
    const recipe = page.getByRole('region', { name: 'Starting recipe' })
    await expect(recipe).toHaveAttribute('lang', 'en')
    await expect(recipe).toContainText('15 g coffee · 240 g water · 93 °C')
    await expect(recipe).toContainText('Why this recipe? Starting V60 ratio: 16 g of water per 1 g of coffee.')
    await expect(recipe.getByRole('button', { name: 'Brew', exact: true })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  })
}

test('bean glossary explains the entered label offline and roast still changes the V60 plan', async ({ page, context }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  await page.goto('/#/')
  const bag = page.getByRole('region', { name: 'Новая пачка кофе' })
  await context.setOffline(true)
  await bag.getByRole('button', { name: 'Ввести вручную' }).click()
  await expect(bag.getByText('Что означают эти данные', { exact: true })).toHaveCount(0)
  await bag.getByLabel('Название зерна').fill('Киву — тест')
  await bag.getByText(detailsTitle, { exact: true }).click()
  await bag.getByLabel('Страна или регион').fill('Киву')
  await bag.locator('select').and(bag.getByLabel('Обработка')).selectOption('washed')
  await bag.getByLabel('Разновидность', { exact: true }).fill('Bourbon')
  await expect(bag.locator('.bean-glossary')).toHaveCount(0)
  await bag.getByRole('combobox', { name: 'Обжарка', exact: true }).selectOption('dark')
  await bag.getByRole('button', { name: 'Подтвердить зерно' }).click()
  await page.getByLabel('Способ заваривания').selectOption('v60')
  await expect(page.getByRole('region', { name: 'Стартовый рецепт' })).toContainText('90 °C')
  await page.getByRole('button', { name: 'Все настройки зерна' }).click()
  const glossary = page.locator('.bean-glossary').filter({ hasText: 'Что означают эти данные' })
  await expect(glossary).not.toHaveAttribute('open', '')
  await glossary.locator('summary').press('Enter')
  await expect(glossary).toContainText('Мытая обработка')
  await expect(glossary).toContainText('Происхождение и высота')
  await expect(glossary.getByRole('link', { name: 'Источник: Bourbon' })).toHaveAttribute('href', 'https://varieties.worldcoffeeresearch.org/varieties/bourbon')
  await expect(glossary).toContainText('Справочник не выставляет градусы и помол.')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
})

test('updated bean glossary survives a cold offline launch without changing V60 at 320px', async ({ browserName, baseURL }, info) => {
  const browser = browserName === 'webkit' ? webkit : chromium
  const launch = (offline: boolean) => browser.launchPersistentContext(info.outputPath('glossary-profile'), {
    baseURL, offline, ...(browserName === 'chromium' && process.env.BM_QA_CHROMIUM_EXECUTABLE ? { executablePath: process.env.BM_QA_CHROMIUM_EXECUTABLE, args: ['--no-sandbox'] } : {}), serviceWorkers: 'allow', isMobile: true, hasTouch: true, viewport: { width: 320, height: 740 },
  })
  const next = structuredClone(glossarySeed)
  next.revision++
  const bourbon = next.entries.find(row => row.id === 'variety:bourbon')!
  const original = bourbon.text.ru
  bourbon.text.ru = 'Обновлённая справка о разновидности Bourbon.'
  const urls: string[] = []
  let release!: () => void
  const delayed = new Promise<void>(resolve => { release = resolve })
  let context = await launch(false)
  try {
    let page = context.pages()[0]
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const glossary = () => page.locator('.bean-glossary').filter({ hasText: 'Что означают эти данные' })
    const capture = async (stage: string) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
      await page.screenshot({ path: info.outputPath(stage + '.png') })
    }
    await page.goto('/#/')
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
    // WebKit can bypass route interception for pages controlled by a service worker.
    await page.exposeFunction('getGlossaryResponse', async (url: string) => {
      urls.push(url)
      await delayed
      return next
    })
    await page.evaluate(() => {
      const fetch = window.fetch
      window.fetch = async (input, init) => {
        if (input !== '/bean-glossary.json') return fetch(input, init)
        const request = new Request(input, init)
        if (request.method !== 'GET' || request.body) throw new Error('Unexpected glossary request')
        return Response.json(await Reflect.get(window, 'getGlossaryResponse')(request.url))
      }
    })
    if (await button('Понятно').isVisible()) await button('Понятно').click()
    await button('Ввести вручную').click()
    await page.getByLabel('Название зерна').fill('Киву')
    await page.getByText(detailsTitle, { exact: true }).click()
    await page.getByLabel('Разновидность', { exact: true }).pressSequentially('Bourbon')
    await expect(glossary()).toHaveCount(0)
    await button('Подтвердить зерно').click()
    await page.getByLabel('Способ заваривания').selectOption('v60')
    const lot = page.url()
    const starter = page.getByRole('region', { name: 'Стартовый рецепт' })
    await expect(starter).toContainText('15 г кофе · 240 г воды · 93 °C')
    await expect(starter).toContainText('Помол: средне-мелкий')
    await capture('starter')
    await button('Все настройки зерна').click()
    await glossary().locator('summary').click()
    await expect(glossary()).toContainText(original)
    await capture('bundled')
    release()
    await expect(glossary()).toContainText(bourbon.text.ru)
    expect(urls).toEqual([new URL('/bean-glossary.json', baseURL).href])
    await capture('updated')
    await context.setOffline(true)
    await context.close()
    context = await launch(true)
    page = await context.newPage()
    await page.goto(lot)
    expect(await page.evaluate(() => navigator.onLine)).toBe(false)
    await openBeanPassport(page)
    await glossary().locator('summary').click()
    await expect(glossary()).toContainText(bourbon.text.ru)
    await capture('offline')
    await button('V60').click()
    await button('15 г').click()
    await expect(page.getByRole('heading', { name: 'V60 · 15 г кофе', exact: true })).toBeVisible()
    await expect(page.locator('.recBig .recVal')).toHaveText(['средне-мелкий', '93°C', '240 г'])
    await page.locator('.recBig').scrollIntoViewIfNeeded()
    await capture('offline-plan')
  } finally {
    release()
    await context.close()
  }
})

for (const width of [320, 390]) {
  test(`manual Wonosalam plan carries named water and grinder setting without extra TDS question at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 844 })
    const grinder = { id: 'timemore-c3-esp', label: 'Моя Timemore C3 ESP Pro', profileId: '01234567-1234-4321-8123-456789abcdef' }
    const water = { id: 'mix-1', name: '60/30', gh: 60, alkalinity: 30 }
    await page.addInitScript(({ grinder, water }) => {
      if (localStorage.getItem('brewmate.beans.v1')) return
      localStorage.setItem('brewmate.beans.v1', JSON.stringify([{ id: 'wonosalam', name: 'Индонезия Воносалам A', roastDate: '2026-12-09', roastLevel: 'light', variety: 'Excelsa', createdAt: 1 }]))
      localStorage.setItem('brewmate.grinder.v1', JSON.stringify({ grinder, calibration: {} }))
      localStorage.setItem('brewmate.water-profiles.v1', JSON.stringify([water]))
    }, { grinder, water })
    await page.goto('/#/beans/wonosalam')
    await openBeanPassport(page)
    await page.getByLabel('Обработка', { exact: true }).selectOption('natural-anaerobic', { timeout: 3000 })
    await page.getByRole('button', { name: 'Hario Switch', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Hario Switch · 15 г кофе', exact: true })).toBeVisible()
    await page.getByLabel('Своя доза, г').fill('12')
    await openBeanContext(page)
    await page.getByLabel('Плановая вода', { exact: true }).selectOption('profile:mix-1')
    await expect(page.getByRole('button', { name: /Низкий TDS/ })).toHaveCount(0)
    await page.getByLabel('Настройка помола', { exact: true }).fill('50 кликов')
    await expect(page.locator('.recBig')).toContainText('50 кликов')
    await expect(page.locator('.recBig')).toContainText('200 г')
    // Dense default: keep the complete primary card shorter than one mobile screen.
    const planCard = page.locator('.recBig').locator('..')
    const cardHeight = (await planCard.boundingBox())!.height
    console.log(`Compact plan at ${width}px: ${Math.round(cardHeight)}px high`)
    expect(cardHeight).toBeLessThanOrEqual(width === 320 ? 530 : 470)
    const guide = planCard.locator(':scope > details.compact-explainer')
    await expect(guide).not.toHaveAttribute('open', '')
    await guide.getByText('Почему такой план', { exact: true }).click()
    await expect(guide.getByText(/Учтено: Метод · Hario Switch/)).toBeVisible()
    await expect(guide.getByText(/не измерение и не стандарт/)).toBeVisible()
    const sources = guide.locator('details').filter({ hasText: 'Принципы и дополнительные источники' })
    await expect(sources).not.toHaveAttribute('open', '')
    await sources.locator('summary').click()
    await expect(sources.getByText(/A grinder dial number is not a universal grind-size unit/)).toBeVisible()
    await sources.locator('summary').click()
    await guide.getByText('Почему такой план', { exact: true }).click()

    await page.getByLabel('Настройка помола', { exact: true }).evaluate(el => el.scrollIntoView({ block: 'center' }))
    await page.screenshot({path: info.outputPath('wonosalam-plan.png')})
    await page.getByRole('button', { name: 'Создать рецепт', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Новый рецепт' })).toBeVisible()
    const origin = page.locator('.compact-origin')
    const reasons = origin.locator('details.compact-explainer')
    await expect(reasons).not.toHaveAttribute('open', '')
    await reasons.getByText('Почему и что учтено', { exact: true }).click()
    await expect(reasons.getByText(/Учтено: Метод · Hario Switch/)).toBeVisible()
    await reasons.getByText('Почему и что учтено', { exact: true }).click()

    await expect(page.getByLabel('Плановая вода', { exact: true })).toHaveValue('profile:mix-1')
    await expect(page.getByLabel('Настройка', { exact: true })).toHaveValue('50 кликов')
    await expect(page.getByRole('button', { name: /Низкий TDS/ })).toHaveCount(0)
    const result = await page.evaluate(() => ({
      beans: JSON.parse(localStorage.getItem('brewmate.beans.v1')!),
      recipes: JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'),
      profile: JSON.parse(localStorage.getItem('brewmate.grinder.v1')!),
    }))
    expect(result.beans).toMatchObject([{ process: 'natural-anaerobic' }])
    expect(result.recipes).toEqual([])
    expect(result.profile.calibration).toEqual({})
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
    await expect(page).toHaveURL(/#\/recipes$/)
    const storedRecipes = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!))
    expect(storedRecipes).toMatchObject([{ method: 'hario-switch', doseG: 12, waterG: 200, waterPlan: { name: '60/30', gh: 60, alkalinity: 30 }, grind: { grinder, setting: '50 кликов' } }])
    expect(storedRecipes[0].waterTdsBand).toBeUndefined()
    await page.getByText('Индонезия Воносалам A · Hario Switch', { exact: true }).click()
    await expect(page.getByRole('timer')).toHaveText('0:00')
    await expect(page.locator('.timer-summary')).toContainText('50 кликов')
    await expect(page.locator('.timer-summary')).toContainText('Плановая вода · 60/30')
    await page.getByLabel('Вода для этой чашки (необязательно)').selectOption('profile:mix-1')
    await page.clock.install()
    await page.getByRole('button', { name: 'Старт', exact: true }).click()
    await page.clock.fastForward(181000)
    await page.getByRole('button', { name: 'Завершить заваривание', exact: true }).click()
    await page.getByRole('button', { name: /Записать в журнал/ }).click()
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1') || '[]'))).toMatchObject([
      { method: 'hario-switch', doseG: 12, waterG: 200, waterPlan: { name: '60/30', gh: 60, alkalinity: 30 }, waterSnapshot: { name: '60/30', gh: 60, alkalinity: 30 }, grind: { setting: '50 кликов' } },
    ])
    await page.getByRole('button', { name: 'Повторить', exact: true }).click()
    await page.goto('/#/beans/wonosalam')
    await page.reload()
    await page.getByRole('button', { name: 'Hario Switch', exact: true }).click()
    await page.getByLabel('Своя доза, г').fill('12')
    await openBeanContext(page)
    await page.getByLabel('Плановая вода', { exact: true }).selectOption('profile:mix-1')
    const previous = page.getByRole('region', { name: 'Рецепт из журнала для этой партии' })
    await expect(previous).toContainText('200 г воды')
    await expect(previous).toContainText('Записанная вода: 60/30')
    await previous.getByRole('button', { name: 'Заварить по плану из журнала' }).click()
    await expect(page.getByRole('timer')).toHaveText('0:00')
    await expect(page.locator('.timer-summary')).toContainText('50 кликов')
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1')!).length)).toBe(1)

  })
}

test('first bag carries personal calibration and named mixture straight to Switch timer', async ({ page }) => {
  const grinder = { id: 'timemore-c3-esp', label: 'Моя C3 ESP Pro', profileId: '01234567-1234-4321-8123-456789abcdef' }
  await page.addInitScript(grinder => {
    localStorage.setItem('brewmate.grinder.v1', JSON.stringify({ grinder, calibration: { medium: '48 кликов' } }))
    localStorage.setItem('brewmate.water-profiles.v1', JSON.stringify([{ id: 'mix', name: '60/25', gh: 60, alkalinity: 25 }]))
  }, grinder)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/#/')
  const bag = page.getByRole('region', { name: 'Новая пачка кофе' })
  await bag.getByRole('button', { name: 'Ввести вручную' }).click()
  await bag.getByLabel('Название зерна').fill('Воносалам A')
  await bag.getByText(detailsTitle, { exact: true }).click()
  await bag.getByRole('combobox', { name: 'Обработка', exact: true }).selectOption('natural-anaerobic')
  await bag.getByRole('button', { name: 'Подтвердить зерно' }).click()
  await page.getByLabel('Способ заваривания').selectOption('hario-switch')
  await page.getByLabel('Плановая вода').selectOption('profile:mix')
  await expect(page.getByLabel('Настройка помола', { exact: true })).toHaveValue('48 кликов')
  await page.getByRole('region', { name: 'Стартовый рецепт' }).getByRole('button', { name: 'Заварить', exact: true }).click()
  await expect(page.getByRole('timer')).toHaveText('0:00')
  const recipes = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!))
  expect(recipes).toMatchObject([{ method: 'hario-switch', waterPlan: { name: '60/25', gh: 60, alkalinity: 25 }, grind: { grinder, setting: '48 кликов' } }])
  expect(recipes[0].waterTdsBand).toBeUndefined()
})


test('local failure stays beside scan and pending read cannot overwrite manual input', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  const noCloud = await mockLocalOcr(page, [null, { pending: 'Coffee name: OCR must not replace QA\nCountry: Kenya' }])
  await page.goto('/#/')
  const bag = bagRegion(page)
  await selectPhoto(page, bag)
  await bag.getByRole('button', { name: readLocal }).click()
  await expect(bag.getByRole('status')).toContainText('Распознавание недоступно')
  const photo = bag.getByRole('img')
  const url = await photo.getAttribute('src')
  await bag.getByRole('button', { name: retryLocal }).click()
  try {
    await expect.poll(() => reads(page).then(value => value.length)).toBe(2)
    await expect(bag.getByRole('button', { name: 'Остановить чтение' })).toBeVisible()
    await bag.getByLabel('Название зерна').fill('QA')
    await bag.getByLabel('Страна или регион').fill('Моя страна')
    await page.evaluate(() => Reflect.get(window, 'qaReleaseOcr')())
    await expect(bag.getByRole('status')).toContainText('Проверь предложения')
    await expect(bag.getByLabel('Название зерна')).toHaveValue('QA')
    await expect(bag.getByLabel('Страна или регион')).toHaveValue('Моя страна')
    await expect(photo).toHaveAttribute('src', url!)
    expect(await storedBeans(page)).toEqual([])
    noCloud()
  } finally { await page.evaluate(() => Reflect.get(window, 'qaReleaseOcr')?.()) }
})

// Existing bean recipe opening is a transient seed, not a durable recipe.
const seedBean = { id:'seed-bean', name:'QA Colombia', createdAt:1, roastDate:'2026-12-01' }
const seedOldRecipe = { id:'seed-preserved', title:'QA existing', method:'v60', doseG:15, waterG:250, tempC:93,
  createdAt:1, steps:[{duration:180,pourTo:250}], futureField:{keep:'opaque'} }
const seedOldRaw = JSON.stringify([seedOldRecipe])
for (const width of [320,390]) {
  test(`bean plan seed cancel and explicit save ${width}px`, async ({page,context},info) => {
    await page.setViewportSize({width,height:width===320?568:844})
    await page.addInitScript(({bean,raw})=>{
      if(sessionStorage.getItem('bean-seed-ready'))return
      sessionStorage.setItem('bean-seed-ready','1')
      localStorage.setItem('brewmate.beans.v1',JSON.stringify([bean]))
      localStorage.setItem('brewmate.recipes.v1',raw)
    },{bean:seedBean,raw:seedOldRaw})
    await page.goto('/#/beans/seed-bean')
    const button=(name:string)=>page.getByRole('button',{name,exact:true})
    const title=page.getByLabel('Название',{exact:true})
    const read=()=>page.evaluate(()=>localStorage.getItem('brewmate.recipes.v1'))
    const open=async()=>{
      if(await button('V60').getAttribute('aria-pressed')!=='true')await button('V60').click();if(await button('15 г').getAttribute('aria-pressed')!=='true')await button('15 г').click();await button('Создать рецепт').click()
      await expect(page.getByRole('heading',{name:/Новый рецепт|Редактирование рецепта/})).toBeVisible()
      expect(await read()).toBe(seedOldRaw)
    }
    await open()
    await title.fill('Не сохранять')
    await page.screenshot({path:info.outputPath('seed-before-cancel.png')})
    page.once('dialog',d=>d.dismiss());await button('← Назад').click()
    await expect(title).toHaveValue('Не сохранять');expect(await read()).toBe(seedOldRaw)
    page.once('dialog',d=>d.accept());await button('← Назад').click()
    await expect(page).toHaveURL(/#\/beans\/seed-bean$/);expect(await read()).toBe(seedOldRaw)
    await context.setOffline(true)
    await open();await title.fill('QA итоговый рецепт')
    await button('Сохранить').dblclick()
    await expect(page).toHaveURL(/#\/recipes$/)
    const rows=JSON.parse((await read())!)
    expect(rows).toHaveLength(2);expect(rows[1]).toEqual(seedOldRecipe)
    expect(rows[0]).toMatchObject({title:'QA итоговый рецепт',method:'v60',doseG:15,beanId:seedBean.id,beanRoastDate:seedBean.roastDate})
    expect(await page.evaluate(()=>localStorage.getItem('brewmate.logs.v1'))).toBeNull()
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  })
}

for (const width of [320,390]) {
  for (const mode of ['source-recreated','selected-stale','selected-current','profile-stale','write-refused','unrelated-rebase'] as const) {
    test(`bean plan seed ${mode} ${width}px`, async ({page})=>{
      const otherBean={id:'seed-other',name:'QA Ethiopia',createdAt:2,roastDate:'2026-12-02'}
      const profile={grinder:{id:'timemore-c3-esp',label:'C3 ESP',profileId:'01234567-1234-4321-8123-456789abcdef'},calibration:{medium:'48 кликов'}}
      await page.setViewportSize({width,height:width===320?568:844})
      await page.addInitScript(({beans,raw,profile})=>{
        if(sessionStorage.getItem('bean-seed-ready'))return
        sessionStorage.setItem('bean-seed-ready','1')
        localStorage.setItem('brewmate.beans.v1',JSON.stringify(beans));localStorage.setItem('brewmate.recipes.v1',raw);localStorage.setItem('brewmate.grinder.v1',JSON.stringify(profile))
      },{beans:[seedBean,otherBean],raw:seedOldRaw,profile})
      await page.goto('/#/beans/seed-bean')
      const button=(name:string)=>page.getByRole('button',{name,exact:true})
      if(await button('V60').getAttribute('aria-pressed')!=='true')await button('V60').click();if(await button('15 г').getAttribute('aria-pressed')!=='true')await button('15 г').click();await button('Создать рецепт').click()
      await expect(page.getByRole('heading',{name:'Новый рецепт',exact:true})).toBeVisible()
      const title=page.getByLabel('Название',{exact:true});await title.fill('QA не потерянные правки')
      const read=()=>page.evaluate(()=>localStorage.getItem('brewmate.recipes.v1'))
      expect(await read()).toBe(seedOldRaw)
      if(mode.startsWith('selected')) {
        await page.getByText('Источник: рецепт обжарщика',{exact:true}).click()
        await page.getByLabel('Зерно',{exact:true}).selectOption(otherBean.id)
      }
      if(mode==='source-recreated')await page.evaluate(beans=>localStorage.setItem('brewmate.beans.v1',JSON.stringify(beans)),[{...seedBean,createdAt:99},otherBean])
      if(mode==='selected-stale')await page.evaluate(beans=>localStorage.setItem('brewmate.beans.v1',JSON.stringify(beans)),[seedBean,{...otherBean,roastDate:'2026-12-05'}])
      if(mode==='profile-stale')await page.evaluate(value=>localStorage.setItem('brewmate.grinder.v1',JSON.stringify(value)),{...profile,calibration:{medium:'51 кликов'}})
      if(mode==='write-refused')await page.evaluate(()=>{
        const original=Storage.prototype.setItem
        Storage.prototype.setItem=function(key,value){if(key==='brewmate.recipes.v1')throw new DOMException('synthetic refused','QuotaExceededError');original.call(this,key,value)}
        Object.assign(window,{restoreSeedWrite:()=>{Storage.prototype.setItem=original}})
      })
      const unrelated={...seedOldRecipe,id:'seed-unrelated',title:'QA another recipe'}
      const currentRaw=mode==='unrelated-rebase'?JSON.stringify([unrelated,seedOldRecipe]):seedOldRaw
      if(mode==='unrelated-rebase')await page.evaluate(raw=>localStorage.setItem('brewmate.recipes.v1',raw),currentRaw)
      await button('Сохранить').click()
      if(mode==='selected-current') {
        await expect(page).toHaveURL(/#\/recipes$/)
        expect(JSON.parse((await read())!)[0]).toMatchObject({beanId:otherBean.id,beanRoastDate:otherBean.roastDate})
        return
      }
      const message=mode==='source-recreated'?'Исходное зерно изменилось':mode==='selected-stale'?'Выбранное зерно изменилось':mode==='profile-stale'?'Кофемолка или калибровка изменилась':mode==='write-refused'?'Не удалось сохранить рецепт':'Список изменился в другой вкладке'
      await expect(page.getByRole('alert').filter({hasText:message})).toBeVisible()
      await expect(title).toHaveValue('QA не потерянные правки');expect(await read()).toBe(currentRaw)
      if(mode==='write-refused'||mode==='unrelated-rebase') {
        if(mode==='write-refused')await page.evaluate(()=> (window as unknown as {restoreSeedWrite:()=>void}).restoreSeedWrite())
        await button(mode==='unrelated-rebase'?'Обновить список и сохранить':'Сохранить').click()
        await expect(page).toHaveURL(/#\/recipes$/)
        const rows=JSON.parse((await read())!);expect(rows[0]).toMatchObject({title:'QA не потерянные правки',beanId:seedBean.id})
        expect(rows.slice(1)).toEqual(JSON.parse(currentRaw))
      }
    })
  }
}

for (const width of [320,390]) {
  test('Kivu Moccamaster saves inline water and a recipe-only grinder at '+width, async ({page},info) => {
    await page.setViewportSize({width,height:width===320?568:844})
    await page.goto('/#/')
    const button = (name:string) => page.getByRole('button',{name,exact:true})
    await button('Ввести вручную').click()
    await page.getByLabel('Название зерна').fill('Руанда Киву')
    await button('Подтвердить зерно').click()
    await page.getByLabel('Способ заваривания').selectOption('moccamaster')
    await page.screenshot({path:info.outputPath('start.png')})
    await expect(button('Добавить воду')).toBeVisible()
    await button('Добавить воду').click()
    await page.getByLabel('Название воды').fill('Домашний фильтр')
    await button('Сохранить и выбрать').click()
    await expect(page.getByLabel('Плановая вода',{exact:true})).toHaveValue(/^profile:/)
    await expect(page.getByText(/Moccamaster USA/).first()).toBeVisible()
    await button('Выбрать кофемолку').click()
    await page.getByLabel('Модель для рецепта').fill('Drogheria')
    await button('Eureka Drogheria MCD4').click()
    const field=page.getByLabel('Настройка помола',{exact:true})
    await expect(field).toHaveValue('')
    await field.fill('5,8')
    await expect(field).toHaveAttribute('placeholder','Деления шкалы')
    await field.evaluate(el=>el.scrollIntoView({block:'center'}))
    await page.screenshot({path:info.outputPath('plan.png')})
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width)
    await button('Заварить').click()
    await expect(page.getByRole('timer')).toBeVisible()
    await page.reload()
    await expect(page.getByRole('timer')).toBeVisible()
    const state=await page.evaluate(()=>({
      recipe:JSON.parse(localStorage.getItem('brewmate.recipes.v1')!)[0],
      active:localStorage.getItem('brewmate.grinder.v1'),
    }))
    expect(state.active).toBeNull()
    expect(state.recipe).toMatchObject({method:'moccamaster',waterPlan:{name:'Домашний фильтр'},
      grind:{setting:'5,8',grinder:{id:'eureka-drogheria',label:'Eureka Drogheria MCD4'}}})
    expect(state.recipe.waterPlan.gh).toBeUndefined()
    expect(state.recipe.grind.grinder.profileId).toBeUndefined()
  })
}

for (const width of [320,390]) {
  test('Moccamaster pack to two cups with one Enso grind trial '+width, async ({page},info) => {
    test.setTimeout(60_000)
    page.setDefaultTimeout(7500)
    const pageErrors:string[]=[]
    page.on('pageerror',error=>pageErrors.push(error.message))
    await page.setViewportSize({width,height:width===320?568:844})
    await page.goto('/#/')
    const button=(name:string)=>page.getByRole('button',{name,exact:true})
    const capture=async (name:string)=>{expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);await page.screenshot({path:info.outputPath(name+'.png'),fullPage:true})}
    await button('Ввести вручную').click()
    await page.getByLabel('Название зерна').fill('Руанда Киву QA')
    await button('Подтвердить зерно').click()
    await page.getByLabel('Способ заваривания').selectOption('moccamaster')
    const mainPlan=page.getByRole('region',{name:'Стартовый рецепт'})
    await expect(mainPlan.locator('.clean-starter-instrument')).toBeInViewport({ratio:1})
    await expect(button('Заварить')).toBeInViewport({ratio:1})
    expect(await button('Заварить').evaluate(el=>{
      const r=el.getBoundingClientRect(),nav=document.querySelector('.tabs')?.getBoundingClientRect()
      return el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))&&(!nav||r.bottom<=nav.top-2)
    })).toBe(true)
    await page.screenshot({path:info.outputPath('01a-plan-ready.png')})
    const study = process.env.VITE_BM_RECIPE_STUDY === '1'
    const dose=page.getByLabel('Своя доза, г')
    if (study) {
      await expect(dose).toBeVisible()
      await expect(page.getByRole('region',{name:'Настроить рецепт'})).toContainText('Доза кофе')
    } else if (!await dose.isVisible()) await page.locator('summary').filter({hasText:/Доза кофе ·/}).click()
    await dose.fill('75')
    await button('Добавить воду').click()
    await page.getByLabel('Название воды').fill('Фильтр дома')
    await button('Сохранить и выбрать').click()
    await button('Выбрать кофемолку').click()
    await page.getByLabel('Модель для рецепта').fill('Drogheria')
    await button('Eureka Drogheria MCD4').click()
    await page.getByLabel('Настройка помола',{exact:true}).fill('6.1')
    await capture('01-plan')
    await button('Заварить').click()
    await expect(button('Старт')).toBeEnabled()
    const savedRecipes=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')??'[]'))
    await expect.poll(async()=> (await savedRecipes()).length).toBeGreaterThan(0)
    const recipe=(await savedRecipes())[0]
    const actor = page.locator('[data-living-enso]')
    if (study) {
      // The authored gesture must actually appear in the real app, not just
      // exist as an offscreen/invisible SVG or a static screenshot.
      await expect(actor).toHaveCount(1)
      // The first action must be usable without scrolling on the tested phones.
      const firstAction=page.locator('.guided-clock [data-enso-target]')
      await expect(firstAction).toBeInViewport({ratio:.8})
      await expect(page.getByRole('timer')).toBeInViewport({ratio:1})
      await expect(button('Старт')).toBeInViewport({ratio:1})
      // A fixed bottom bar must not cover the main start control.
      expect(await button('Старт').evaluate(el=>{
        const r=el.getBoundingClientRect()
        const nav=document.querySelector('.tabs')?.getBoundingClientRect()
        return el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)) && (!nav || r.bottom<=nav.top-2)
      })).toBe(true)
      await expect(actor).toBeVisible()
      await expect(actor.locator('#held-pointer')).toBeVisible()
      await expect.poll(()=>actor.locator('#held-pointer').evaluate(el=>Number(getComputedStyle(el).opacity))).toBeGreaterThan(.7)
      await page.screenshot({path:info.outputPath('02a-ready-enso-pointer.png')})
    }
    await capture('02-ready')
    if (study) {
      const planPanel=page.locator('details.guided-plan-sheet')
      await expect(planPanel).toHaveCount(1)
      await expect(page.locator('.study-timer-origin')).toHaveCount(0)
      await planPanel.locator('> summary').click()
      await expect(planPanel.getByRole('region',{name:'План рецепта'})).toBeVisible()
      await expect(planPanel.locator('.study-plan-source')).toBeVisible()
      await capture('02b-unified-plan')
      await planPanel.locator('> summary').click()
    }
    await page.clock.install()
    await button('Старт').click()
    await page.clock.runFor(2500)
    if (study) {
      await expect(actor).toBeVisible()
      await expect(actor).toHaveAttribute('data-enso-placement', /dock|anchor/)
    }
    await capture('03-active')
    await button('Пауза').click()
    const paused=await page.getByRole('timer').innerText()
    await page.clock.runFor(3000)
    await expect(page.getByRole('timer')).toHaveText(paused)
    await button('Продолжить').click()
    const planS=recipe.steps.reduce((sum:number,s:{duration:number})=>sum+s.duration,0)
    await page.clock.fastForward((planS+10)*1000)
    await expect(button('Завершить заваривание')).toBeVisible()
    await expect(button('📓 Записать в журнал')).toHaveCount(0)
    await capture('04-over-plan')
    await button('Завершить заваривание').click()
    await button('📓 Записать в журнал').click()
    await expect(page).toHaveURL(/#\/journal\//)
    const logs=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.logs.v1')!))
    expect((await logs())[0].durationS).toBeGreaterThan(planS)
    if (study) {
      const question=page.locator('.study-cup-question')
      await expect(question).toBeInViewport({ratio:1})
      await expect(actor).toHaveCount(1)
      await expect(actor).toBeVisible()
      await expect(actor.locator('#held-pointer')).toBeVisible()
      await expect.poll(()=>actor.locator('#held-pointer').evaluate(el=>Number(getComputedStyle(el).opacity))).toBeGreaterThan(.7)
      const actorBox=await actor.locator('.ring-core').boundingBox()
      expect(actorBox?.width??0).toBeGreaterThanOrEqual(45)
      await page.screenshot({path:info.outputPath('05-enso-question.png')})
      for (const answer of ['Да','Нет']) {
        const control=question.getByRole('button',{name:answer,exact:true})
        await expect(control).toBeInViewport({ratio:1})
        expect(await control.evaluate(el=>{
          const r=el.getBoundingClientRect()
          return r.height>=44 && el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))
        })).toBe(true)
      }
    }
    await capture('05-receipt')
    if (study) {
      const feedback=page.locator('details.study-cup-feedback')
      await expect(feedback).toHaveCount(1)
      await expect(page.locator('details.guided-stored-decision')).toHaveCount(1)
      await expect(feedback).toHaveClass(/guided-stored-decision/)
      await expect(page.locator('details.study-notes')).toHaveCount(0)
      const save=page.locator('.study-cup-actions').getByRole('button',{name:'Создать рецепт',exact:true})
      const manual=page.locator('.study-cup-actions summary')
      await expect(manual).toHaveText('Настроить вручную')
      expect(await manual.evaluate(el=>getComputedStyle(el,'::after').content)).toBe('none')
      // Both direct actions must be usable on entry, not clipped by fixed tabs.
      for (const action of [save,manual]) {
        await expect(action).toBeInViewport({ratio:1})
        expect(await action.evaluate(el=>{
          const r=el.getBoundingClientRect(),nav=document.querySelector('.tabs')?.getBoundingClientRect()
          return (!nav||r.bottom<=nav.top-2) && r.height>=44 &&
            el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))
        })).toBe(true)
      }
      const disclosure=feedback.locator('> summary')
      await expect(disclosure).toHaveCSS('list-style-type','none')
      await disclosure.click()
      await expect(feedback.getByRole('button',{name:'Оценка: 4 из 5'})).toBeVisible()
      await expect(feedback.getByRole('group',{name:'Отметка для чашки'})).toBeVisible()
      await expect(feedback.getByLabel('Заметка о вкусе или следующей пробе')).toBeVisible()
      await capture('05a-cup-feedback')
      await disclosure.click()
      await button('Нет').click()
      await expect(actor).toHaveCount(1)
      await expect(actor).toHaveAttribute('data-enso-placement','dock')
      await expect(actor.locator('#held-pointer')).toBeHidden()
    }
    await button('Горько').click()
    await button('Да').click()
    // The recorded taste is an explicit next-experiment goal after Yes.
    await expect(page.getByRole('region',{name:'Быстрая оценка'})).toContainText('Цель: Меньше горечи')
    const proposal=page.getByText('Попробуй помол чуть крупнее',{exact:true})
    await expect(proposal).toBeVisible()
    if (study) {
      await proposal.scrollIntoViewIfNeeded()
      await expect(proposal).toBeInViewport({ratio:.8})
      await expect(page.locator('.guided-proposal')).toHaveCSS('background-color','rgb(249, 246, 236)')
      await expect(page.locator('.study-proposal-heading')).toHaveCSS('background-color','rgb(24, 33, 31)')
      const arrow=page.locator('.guided-grind-values > span')
      const input=page.getByLabel('Настройка для пробного помола')
      expect(await arrow.evaluate((el) => {
        const a=el.getBoundingClientRect(), b=el.parentElement!.querySelector('input')!.getBoundingClientRect()
        return Math.abs(a.top+a.height/2-b.top-b.height/2)
      })).toBeLessThanOrEqual(2)
      await expect(input).toBeVisible()
      await expect(page.locator('.guided-proposal .guided-locked-essential')).toContainText('цикл кофеварки')
      await expect(actor).toHaveCount(1)
      await expect(actor).toBeVisible()
      expect((await actor.locator('.ring-core').boundingBox())?.width??0).toBeGreaterThanOrEqual(45)
      await expect(actor.locator('#held-pointer')).toBeVisible()
      await expect.poll(()=>actor.locator('#held-pointer').evaluate(el=>Number(getComputedStyle(el).opacity))).toBeGreaterThan(.7)
      await page.screenshot({path:info.outputPath('06a-proposal-enso-pointer.png')})
    }
    const trial=button(study?'Заварить пробу':'Заварить пробу · помол крупнее')
    const trialInput=page.getByLabel('Настройка для пробного помола')
    await trialInput.fill('6.3')
    await expect(trial).toBeDisabled()
    // Valid different setting: the remaining prerequisite is explicit same-grinder confirmation in either presentation.
    const guidance=()=>trialInput.evaluate(el=>document.getElementById(el.getAttribute('aria-describedby')!)?.textContent ?? '')
    await expect.poll(guidance).toContain('Подтверди ту же кофемолку.')
    expect(await guidance()).not.toContain('Укажи другую настройку.')
    if (study) {
      // The visible reserved character must not flash out on input.
      expect(await actor.isVisible()).toBe(true)
      await expect(actor.locator('#held-pointer')).toBeHidden()
    }
    await expect(page.getByText('Проба · деления',{exact:true})).toBeVisible()
    await page.getByLabel(/Да, использую ту же кофемолку/i).check()
    await expect(trial).toBeEnabled()
    if (study) {
      expect(await actor.isVisible()).toBe(true)
      await expect(actor.locator('#held-pointer')).toBeHidden()
      await page.emulateMedia({reducedMotion:'reduce'})
      await expect(actor).toBeVisible()
      await expect(actor.locator('#held-pointer')).toBeHidden()
      await page.emulateMedia({reducedMotion:'no-preference'})
      // The completed suggestion must be operable above the fixed tabs.
      await expect(trial).toBeInViewport({ratio:1})
      expect(await trial.evaluate(el=>{
        const r=el.getBoundingClientRect(),nav=document.querySelector('.tabs')?.getBoundingClientRect()
        return el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))&&(!nav||r.bottom<=nav.top-2)
      })).toBe(true)
      await page.screenshot({path:info.outputPath('06b-grind-ready.png')})
    }
    await capture('06-enso-proposal')
    const original=(await logs())[0]
    expect(original.waterPlan).toEqual({ name: 'Фильтр дома' })
    expect(original.waterSnapshot).toBeUndefined()
    await trial.click()
    await expect(button('Старт')).toBeEnabled()
    await expect.poll(async()=> (await savedRecipes())[0]?.id).not.toBe(recipe.id)
    const next=(await savedRecipes())[0]
    expect(next).toMatchObject({method:recipe.method,doseG:recipe.doseG,waterG:recipe.waterG,tempC:recipe.tempC,steps:recipe.steps,grind:{...recipe.grind,setting:'6.3'}})
    expect(next.id).not.toBe(recipe.id)
    expect(next.waterPlan).toEqual(original.waterPlan)
    await capture('07-trial-plan')
    await button('Старт').click()
    await page.clock.fastForward((planS+5)*1000)
    await button('Завершить заваривание').click()
    await button('📓 Записать в журнал').click()
    await expect(page).toHaveURL(/#\/journal\//)
    const compareNow=page.getByText(study?'Сравнение с исходной чашкой':'Сравнить с исходной чашкой',{exact:true})
    await expect(compareNow).toBeVisible()
    if (study) {
      // A linked second cup exposes its actual comparison as soon as it is saved.
      const linked=page.locator('section.study-linked-comparison')
      await expect(linked.getByRole('heading',{name:'Сравнение с исходной чашкой'})).toBeVisible()
      await expect(linked.getByRole('region',{name:'Длительность по таймеру'})).toBeVisible()
      const firstReading=linked.locator('.study-paired-readings strong').first()
      // The first real time reading is already on screen on arrival, without scrolling.
      await expect(firstReading).toBeInViewport({ratio:1})
      expect(await firstReading.evaluate(el=>{
        const r=el.getBoundingClientRect(),nav=document.querySelector('.tabs')?.getBoundingClientRect()
        return !nav||r.bottom<=nav.top-2
      })).toBe(true)
      expect(await linked.evaluate(el=>{
        const tasting=document.querySelector('[aria-labelledby="log-tasting"]')
        const decision=document.querySelector('.cup-decision')
        return !!tasting && !!decision &&
          !!(tasting.compareDocumentPosition(el)&Node.DOCUMENT_POSITION_FOLLOWING) &&
          !!(el.compareDocumentPosition(decision)&Node.DOCUMENT_POSITION_FOLLOWING)
      })).toBe(true)
      await page.screenshot({path:info.outputPath('080-comparison-open.png')})
    } else await compareNow.click()
    const cups=await logs()
    expect(cups.length).toBe(2)
    for (const cup of cups) {
      expect(cup.waterPlan).toEqual(original.waterPlan)
      expect(cup.waterSnapshot).toBeUndefined()
    }
    expect(cups.find((row:{id:string})=>row.id===original.id)).toEqual(original)
    expect(cups.find((row:{id:string})=>row.id!==original.id)).toMatchObject({grind:{...recipe.grind,setting:'6.3'}})
    if (study) {
      await expect(page.getByRole('region',{name:'Длительность по таймеру'})).toBeVisible()
      await expect(page.getByRole('region',{name:'Записанные настройки помола'})).toContainText('6.3')
      const detail=page.getByText('Подробнее · все параметры чашек',{exact:true})
      await expect(detail).toBeVisible()
      await expect(detail.locator('..')).not.toHaveAttribute('open','')
      const delta=page.locator('.study-time-delta [data-enso-target]')
      await delta.scrollIntoViewIfNeeded()
      await expect(delta).toBeInViewport({ratio:.8})
      await expect(actor.locator('#held-pointer')).toBeVisible()
      await expect.poll(()=>actor.locator('#held-pointer').evaluate(el=>Number(getComputedStyle(el).opacity))).toBeGreaterThan(.7)
      await page.screenshot({path:info.outputPath('08a-comparison-enso-pointer.png')})
    }
    await capture('08-comparison')
    expect(pageErrors).toEqual([])
  })
}

// A linked cup can have the same measured duration while the plan changes.
// This is an observation of saved values, not an extraction diagnosis.
for (const width of [320,390]) test(`Moccamaster pack to two cups — Enso points to recorded plan when duration agrees ${width}`, async ({page},info) => {
  test.skip(process.env.VITE_BM_RECIPE_STUDY !== '1', 'Production Recipe32 observation')
  const {createBrewLogProvenance} = await import('../src/brewlog/provenance')
  const {sourceKey} = await import('../src/brewlog/cupDecision')
  const first: import('../src/types').BrewLog = {
    id:'equal-time-a', recipeId:'equal-recipe-a', title:'Руанда · Moccamaster',method:'moccamaster',
    beanId:'equal-bean',beanName:'Руанда',doseG:75,waterG:1250,tempC:94,
    steps:[{duration:20,pourTo:0,note:'Подготовь фильтр и кофе'},{duration:280,pourTo:1250,note:'Налей воду в резервуар'}],
    startedAt:1000,createdAt:301000,durationS:300,
  }
  const second = {...first,id:'equal-time-b',recipeId:'equal-recipe-b',doseG:77,startedAt:401000,createdAt:701000}
  const journal = JSON.stringify([first,second].map(cup=>({...cup,provenance:createBrewLogProvenance(cup,cup.createdAt)})))
  await page.setViewportSize({width,height:width===320?568:844})
  await page.addInitScript(({journal,key,link})=>{
    localStorage.setItem('brewmate.logs.v1',journal)
    localStorage.setItem(key,link)
    // Reproduce a late layout/scroll event in the intro before the pointer has
    // appeared. Real WebKit 390 evidence showed the ring vanish at this point.
    const observer = new MutationObserver(() => {
      const actor=document.querySelector('[data-living-enso]:not([hidden])')
      if(!actor)return
      observer.disconnect()
      document.documentElement.dataset.qaEnsoEarlyScroll='1'
      document.dispatchEvent(new Event('scroll'))
    })
    observer.observe(document,{subtree:true,childList:true,attributes:true,attributeFilter:['hidden']})
  },{journal,key:sourceKey(second.recipeId),link:JSON.stringify([first.id,first.createdAt])})
  await page.goto('/#/journal/'+second.id)
  const panel=page.locator('section.study-linked-comparison')
  await expect(panel.getByRole('heading',{name:'Сравнение с исходной чашкой'})).toBeVisible()
  await expect(panel.getByText('Одинаковое время',{exact:true})).toBeVisible()
  await expect(panel.locator('.study-paired-readings strong')).toHaveText(['5:00','5:00'])
  const changes=panel.getByRole('region',{name:'Что изменилось в плане'})
  await expect(changes).toContainText('75 г')
  await expect(changes).toContainText('77 г')
  const target=changes.locator('[data-enso-target]')
  await expect(target).toHaveText('Доза по плану:')
  await target.scrollIntoViewIfNeeded()
  const actor=page.locator('[data-living-enso]')
  await expect(actor).toHaveCount(1)
  await expect(actor).toHaveAttribute('data-on-dark','')
  await expect(page.locator('html')).toHaveAttribute('data-qa-enso-early-scroll','1')
  const pointer=actor.locator('#held-pointer')
  await expect(pointer).toBeVisible()
  await expect.poll(()=>pointer.evaluate(el=>Number(getComputedStyle(el).opacity))).toBeGreaterThan(.7)
  // The actual pointer targets the text in the changed-parameter card.
  const expected=await target.evaluate(el=>{const r=new Range();r.selectNodeContents(el);const b=r.getBoundingClientRect();return {x:b.right+2,y:b.top+b.height/2}})
  const actual=await pointer.evaluate(el=>({x:Number((el as SVGElement).dataset.targetX),y:Number((el as SVGElement).dataset.targetY)}))
  expect(Math.abs(actual.x-expected.x)).toBeLessThan(3)
  expect(Math.abs(actual.y-expected.y)).toBeLessThan(3)
  await page.screenshot({path:info.outputPath('equal-time-plan-enso.png')})
  await expect(actor).toBeVisible()
  await expect(actor).toHaveAttribute('data-enso-placement','dock',{timeout:8000})
  await expect(pointer).toBeHidden()
  expect(await page.evaluate(()=>localStorage.getItem('brewmate.logs.v1'))).toBe(journal)
})

test('English first-bag water knowledge stays optional and localized',async({page},info)=>{
  await page.setViewportSize({width:390,height:844})
  await page.goto('/?lang=en#/')
  const bag = page.getByRole('region',{name:'New bag of coffee'})
  await bag.getByRole('button',{name:'Enter manually',exact:true}).click()
  await bag.getByLabel('Coffee name').fill('QA coffee')
  await bag.getByRole('button',{name:'Confirm coffee'}).click()
  await page.getByLabel('Brew method').selectOption('v60')
  await expect(page.getByRole('region',{name:'Starting recipe'})).toBeVisible()
  const recipe = page.getByRole('region',{name:'Recipe settings'})
  const draft = recipe.locator('.context-edit').filter({has:page.getByLabel('Water name')})
  const raw = () => page.evaluate(()=>localStorage.getItem('brewmate.water-profiles.v1'))
  const before = await raw()
  const open = async () => { await recipe.getByRole('button',{name:'Add water',exact:true}).click(); await draft.getByLabel('Water name').fill('Home filter QA') }
  await open()
  const details = draft.locator('details').filter({hasText:'Known minerals (optional)'})
  const hint = details.locator('[data-knowledge-rule="EK-W03"]')
  await expect(hint).toBeHidden()
  await details.getByText('Known minerals (optional)',{exact:true}).click()
  await expect(details.getByLabel('GH · mg/L CaCO₃')).toHaveValue('')
  await expect(details.getByLabel('Alkalinity · mg/L CaCO₃')).toHaveValue('')
  await expect(hint).toContainText('not a measurement of the water in this cup')
  await expect(hint).toContainText('mg/L CaCO₃')
  await expect(hint).toContainText('measure alkalinity (KH)')
  await expect(hint).not.toContainText(/[А-Яа-я]/)
  await page.screenshot({path:info.outputPath('english-water-help.png'),fullPage:true})
  expect(await raw()).toBe(before)
  await draft.getByRole('button',{name:'Cancel',exact:true}).click(); expect(await raw()).toBe(before)
  await open(); await draft.getByRole('button',{name:'Save and select',exact:true}).click()
  expect(JSON.parse((await raw())!)).toEqual([{id:expect.any(String),name:'Home filter QA'}])
})
for (const [method, name] of [['v60','V60'],['moccamaster','Moccamaster'],['hario-switch','Hario Switch']] as const) {
 test('starter editor '+name,async({page},info)=>{
  test.setTimeout(30000)
  await page.setViewportSize({width:320,height:568})
  await page.goto('/#/')
  const b=(name:string)=>page.getByRole('button',{name,exact:true})
  const snap=()=>page.evaluate(()=>['brewmate.beans.v1','brewmate.recipes.v1','brewmate.logs.v1','brewmate.extraction-records.v1'].map(k=>localStorage.getItem(k)))
  if(await b('Понятно').isVisible())await b('Понятно').click()
  await b('Ввести вручную').click()
  await page.getByLabel('Название зерна').fill('Руанда QA')
  await b('Подтвердить зерно').click()
  await page.getByLabel('Способ заваривания').selectOption(method)
  const starter=page.getByRole('region',{name:'Стартовый рецепт'})
  await expect(starter).toBeVisible()
  await expect(starter.getByRole('button',{name:'Заварить',exact:true})).toBeInViewport({ratio:1})
  const before=await snap()
  expect(before[1]).toBeNull()
  await page.screenshot({path:info.outputPath('starter.png'),fullPage:true})
  await expect(starter.getByRole('button',{name:'Создать свой рецепт',exact:true})).toBeVisible({timeout:2000})
  await starter.getByRole('button',{name:'Создать свой рецепт',exact:true}).click()
  await expect(page.getByRole('heading',{name:'Новый рецепт'})).toBeVisible()
  await expect(page.getByRole('heading',{name:'Параметры · '+name,exact:true})).toBeVisible()
  await expect(page.getByLabel('Название',{exact:true})).toHaveValue(new RegExp(name))
  expect(await snap()).toEqual(before)
  await b('← Назад').click()
  await expect(starter).toBeVisible()
  expect(await snap()).toEqual(before)
  await starter.getByRole('button',{name:'Создать свой рецепт',exact:true}).click()
  await expect(page.getByRole('heading',{name:'Новый рецепт'})).toBeVisible()
  await b('Сохранить').click()
  await expect(page).toHaveURL(/#\/recipes$/)
  const after=await snap()
  expect(JSON.parse(after[1]!)).toMatchObject([{method}])
  expect([after[0],after[2],after[3]]).toEqual([before[0],before[2],before[3]])
 })
}

for (const [roastLevel, width] of [['light', 320], ['dark', 390]] as const) {
  test('Moccamaster auto temperature '+roastLevel, async ({page}) => {
    await page.setViewportSize({width,height:width===320?568:844})
    await page.goto('/#/')
    const b=(name:string)=>page.getByRole('button',{name,exact:true})
    if(await b('Понятно').isVisible())await b('Понятно').click()
    await b('Ввести вручную').click()
    await page.getByLabel('Название зерна').fill('Руанда QA')
    await page.getByText('Ещё о зерне (необязательно)',{exact:true}).click()
    await page.getByLabel('Обжарка',{exact:true}).selectOption(roastLevel)
    await b('Подтвердить зерно').click()
    await page.getByLabel('Способ заваривания').selectOption('moccamaster')
    const starter=page.getByRole('region',{name:'Стартовый рецепт'})
    await expect(starter.locator('.starter-plan')).toContainText('автонагрев')
    await expect(starter.locator('.starter-plan')).not.toContainText('°C')
    await expect(b('Заварить')).toBeInViewport({ratio:1})
    await starter.locator('summary').filter({hasText:/Почему такой рецепт|Подробнее о рецепте/}).click()
    await expect(starter).toContainText('Температуру штатного залива задаёт кофеварка')
    await expect(starter).not.toContainText('92–96 °C')
    await expect(starter).not.toContainText(/вода холоднее|горячее вода/)
    await expect(starter.getByRole('link',{name:'Про нагрев воды · Moccamaster USA'})).toHaveAttribute('href','https://us.moccamaster.com/blogs/blog/the-science-behind-the-perfect-cup-of-coffee')
    await starter.locator('summary').filter({hasText:/Почему такой рецепт|Подробнее о рецепте/}).click()
    expect(await page.evaluate(()=>localStorage.getItem('brewmate.recipes.v1'))).toBeNull()
    await b('Создать свой рецепт').click()
    await expect(page.getByLabel('Температура, °C',{exact:true})).toHaveValue('94')
    await expect(page.getByText('Плановый ориентир, не настройка автоматики.',{exact:true})).toBeVisible()
    await b('← Назад').click()
    expect(await page.evaluate(()=>localStorage.getItem('brewmate.recipes.v1'))).toBeNull()
    await expect(b('Заварить')).toBeVisible()
    await b('Заварить').click()
    await expect(b('Старт')).toBeEnabled()
    await expect(page.locator('.timer-facts')).toContainText('94 °C · ориентир')
    const rows=await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')!))
    expect(rows).toMatchObject([{method:'moccamaster',tempC:94}])
    expect(await page.evaluate(()=>localStorage.getItem('brewmate.logs.v1'))).toBeNull()
  })
}
