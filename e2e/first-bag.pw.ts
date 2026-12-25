import { chromium, webkit, expect, test, type Locator } from '@playwright/test'
import glossarySeed from '../bean-glossary.json' with { type: 'json' }

const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGN8tD6fgRTARJLqUQ2jGoaUBgBQ3QIggE2fygAAAABJRU5ErkJggg==', 'base64')
const image = { name: 'bag.png', mimeType: 'image/png', buffer: tinyPng }
test.use({ serviceWorkers: 'block' })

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
      await page.getByText('Характеристики зерна · необязательно', { exact: true }).click()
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
    if (width === 320) {
      await button('Повторить').click()
    } else {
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
    let requestBody: Record<string, unknown> | undefined
    await page.route('**/api/vision', async route => {
      requestBody = route.request().postDataJSON()
      await route.fulfill({ json: { result: { bean: { name: 'Руанда', origin: '', variety: 'Red Bourbon', process: 'washed', elevationM: { min: 1700, max: 1900 }, roastLevel: 'light', temp: 100 } } } })
    })
    await page.goto('/#/')
    const bag = page.getByRole('region', { name: 'Новая пачка кофе' })
    await expect(bag.getByRole('button', { name: 'Сфотографировать пачку' })).toBeVisible()
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      bag.getByRole('button', { name: 'Сфотографировать пачку' }).click(),
    ])
    await chooser.setFiles(image)
    expect(requestBody).toBeUndefined()
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.beans.v1') || '[]'))).toEqual([])
    await bag.getByRole('button', { name: 'Распознать этикетку' }).click()
    await expect(bag.getByLabel('Название зерна')).toHaveValue('Руанда')
    expect(requestBody).toEqual({ task: 'package-label', image: expect.stringMatching(/^data:image\/jpeg;base64,/) })
    await expect(bag.getByLabel('Страна или регион')).toHaveValue('')
    await expect(bag.getByRole('combobox', { name: 'Обработка' })).toHaveValue('washed')
    await expect(bag.locator('input').and(bag.getByLabel('Разновидность', { exact: true }))).toHaveValue('Red Bourbon')
    await expect(bag.getByLabel('Высота, м над уровнем моря')).toHaveValue('1700–1900')
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.beans.v1') || '[]'))).toEqual([])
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
  await bag.getByText('Обжарка и заметки').click()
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

test('photo failure and explicit manual path both keep the first bean editable', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 })
  let scans = 0
  await page.route('**/api/vision', route => { scans++; return route.abort() })
  await page.goto('/#/')
  const bag = page.getByRole('region', { name: 'Новая пачка кофе' })
  await bag.getByRole('button', { name: 'Ввести вручную' }).click()
  await expect(bag.getByLabel('Название зерна')).toBeFocused()
  await bag.getByLabel('Название зерна').fill('Не сохранять')
  await bag.getByRole('button', { name: 'Отмена' }).click()
  await expect(bag.getByRole('button', { name: 'Сфотографировать пачку' })).toBeFocused()
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), bag.getByRole('button', { name: 'Выбрать фото' }).click()])
  await chooser.setFiles(image)
  await bag.getByRole('button', { name: 'Распознать этикетку' }).click()
  await expect(bag.getByRole('status')).toContainText('Нет связи')
  await expect(bag.getByLabel('Название зерна')).toHaveCount(0)
  await expect(bag.getByRole('button', { name: 'Повторить распознавание' })).toBeVisible()
  const photo = bag.getByRole('img', { name: 'Выбранное фото пачки' })
  const photoUrl = await photo.getAttribute('src')
  expect(photoUrl).toMatch(/^blob:/)
  await bag.getByRole('button', { name: 'Ввести вручную' }).click()
  await expect(photo).toHaveAttribute('src', photoUrl!)
  await expect(photo).toBeVisible()
  await expect(bag.getByRole('button', { name: /распознать этикетку|повторить распознавание/i })).toHaveCount(0)
  await expect(bag.getByText('Прочитать без отправки фото', { exact: true })).toHaveCount(0)
  await expect(bag.getByLabel('Название зерна')).toHaveValue('')
  await bag.getByRole('button', { name: 'Отмена' }).click()
  await expect(photo).toHaveCount(0)
  expect(scans).toBe(1)
  const [nextPhoto] = await Promise.all([page.waitForEvent('filechooser'), bag.getByRole('button', { name: 'Выбрать фото' }).click()])
  await nextPhoto.setFiles(image)
  await bag.getByRole('button', { name: 'Распознать этикетку' }).click()
  await expect(bag.getByRole('status')).toContainText('Нет связи')
  await bag.getByRole('button', { name: 'Ввести вручную' }).click()
  await expect(photo).toBeVisible()
  await bag.getByLabel('Название зерна').fill('Зерно без сети')
  await bag.getByText('Характеристики зерна · необязательно', { exact: true }).click()
  await bag.getByLabel('Высота, м над уровнем моря').fill('2000–1800')
  await bag.getByRole('button', { name: 'Подтвердить зерно' }).click()
  await expect(bag.getByRole('alert')).toContainText('Укажи число или диапазон')
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.beans.v1') || '[]'))).toEqual([])
  await bag.getByLabel('Высота, м над уровнем моря').fill('')
  await bag.getByRole('button', { name: 'Подтвердить зерно' }).click()
  await expect(page.getByRole('heading', { name: 'Зерно без сети', exact: true })).toBeVisible()
  await expect(photo).toHaveCount(0)
  expect(scans).toBe(2)
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.beans.v1') || '[]'))).toMatchObject([{ name: 'Зерно без сети' }])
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
  await page.getByRole('button', { name: 'Создать рецепт', exact: true }).click()
  await expect(page.getByText('Вода исходной чашки · Бутилированная без газа', { exact: true })).toBeVisible()
  await expect(water).toHaveValue('')
})

test('empty scans and limits keep the same photo and require an explicit retry', async ({ page }) => {
  let requests = 0
  await page.route('**/api/vision', async route => {
    requests++
    if (requests === 1) return route.fulfill({ json: { result: { bean: {} } } })
    if (requests === 2) return route.fulfill({ status: 429, json: { error: 'limit', scope: 'user' } })
    if (requests === 3) return route.fulfill({ status: 503, json: { error: 'busy' } })
    return route.fulfill({ json: { result: { bean: { name: 'Кения', origin: 'Nyeri' } } } })
  })
  await page.goto('/#/')
  const bag = page.getByRole('region', { name: 'Новая пачка кофе' })
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), bag.getByRole('button', { name: 'Сфотографировать пачку' }).click()])
  await chooser.setFiles(image)
  await bag.getByRole('button', { name: 'Распознать этикетку' }).click()
  const retry = bag.getByRole('button', { name: 'Повторить распознавание' })
  for (const reason of [/Этикетка не прочиталась/, /Личный бесплатный лимит/, /Сервис распознавания не ответил/]) {
    await expect(bag.getByRole('status')).toContainText(reason)
    await expect(bag.getByLabel('Название зерна')).toHaveCount(0)
    await expect(bag.getByText('Фото выбрано.', { exact: false })).toBeVisible()
    await retry.click()
  }
  await expect(bag.getByLabel('Название зерна')).toHaveValue('Кения')
  expect(requests).toBe(4)
})

test('camera fallback still sends a newly encoded JPEG, never the original', async ({ page }) => {
  await page.addInitScript(() => {
    window.createImageBitmap = async () => { throw new DOMException('Format not supported', 'NotSupportedError') }
  })
  await page.route('**/api/vision', async route => {
    const body = route.request().postDataJSON()
    expect(body.image).toMatch(/^data:image\/jpeg;base64,/)
    await route.fulfill({ json: { result: { bean: { name: 'С камеры' } } } })
  })
  await page.goto('/#/')
  const bag = page.getByRole('region', { name: 'Новая пачка кофе' })
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), bag.getByRole('button', { name: 'Сфотографировать пачку' }).click()])
  await chooser.setFiles(image)
  await bag.getByRole('button', { name: 'Распознать этикетку' }).click()
  await expect(bag.getByLabel('Название зерна')).toHaveValue('С камеры')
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
  await expect(bag.getByText('Сними этикетку крупным планом.', { exact: false })).toBeVisible()
  const select = async (label: string, name: string) => {
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      bag.getByRole('button', { name: label, exact: true }).click(),
    ])
    await chooser.setFiles({ ...image, name })
  }
  await select('Сфотографировать пачку', 'first.png')
  const preview = bag.getByRole('img', { name: 'Выбранное фото пачки' })
  await expect(preview).toBeVisible()
  await expect(preview).toHaveJSProperty('naturalWidth', 16)
  await expect(preview).toHaveAttribute('src', /^blob:/)
  const firstUrl = await preview.getAttribute('src')
  await select('Переснять', 'second.png')
  await expect(preview).not.toHaveAttribute('src', firstUrl!)
  await expect(preview).toHaveJSProperty('naturalWidth', 16)
  const secondUrl = await preview.getAttribute('src')
  await bag.getByRole('button', { name: 'Ввести вручную', exact: true }).click()
  await expect(preview).toHaveCount(0)
  await expect(bag.getByLabel('Название зерна')).toBeFocused()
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
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), bag.getByRole('button', { name: 'Сфотографировать пачку' }).click()])
  await chooser.setFiles({ name: 'test-label.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
  await expect(bag.getByRole('img')).toHaveJSProperty('naturalWidth', 900)
  expect(assets).toHaveLength(0)
  await bag.getByText('Прочитать без отправки фото', { exact: true }).click()
  await bag.getByRole('button', { name: 'Прочитать на устройстве' }).click()
  await expect(bag.getByRole('textbox', { name: 'Название зерна', exact: true })).toHaveValue('Rwanda Kivu', { timeout: 60_000 })
  await bag.getByText('Текст с этикетки', { exact: true }).click()
  await expect(bag.getByRole('button', { name: /Coffee name: Rwanda Kivu/i })).toBeVisible()
  await expect(bag.getByRole('textbox', { name: 'Страна или регион', exact: true })).toHaveValue('Rwanda')
  await expect(bag.getByRole('combobox', { name: 'Разновидность', exact: true })).toHaveValue('Bourbon')
  const country = bag.getByRole('textbox', { name: 'Страна или регион', exact: true })
  const variety = bag.getByRole('combobox', { name: 'Разновидность', exact: true })
  const process = bag.getByRole('combobox', { name: 'Обработка', exact: true })
  const elevation = bag.getByLabel('Высота, м над уровнем моря', { exact: true })
  await expect(country).toHaveAccessibleDescription('Из текста этикетки: «Country: Rwanda»')
  await expect(variety).toHaveAccessibleDescription('Из текста этикетки: «Variety: Bourbon»')
  await expect(process).toHaveAccessibleDescription('Из текста этикетки: «Process: washed»')
  await expect(elevation).toHaveAccessibleDescription('Из текста этикетки: «Altitude: 1850 m»')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  await bag.getByText('Текст с этикетки', { exact: true }).click()
  await page.screenshot({path: test.info().outputPath('ocr-evidence.png'), fullPage:true})
  await bag.getByText('Текст с этикетки', { exact: true }).click()
  await bag.getByLabel('Куда вставить строку').selectOption('origin')
  await bag.getByRole('button', { name: /^Variety: Bourbon/ }).click()
  await expect(country).not.toHaveAttribute('aria-describedby', /ocr/)
  await bag.getByRole('button', { name: 'Отменить вставку' }).click()
  await expect(country).toHaveValue('Rwanda')
  await expect(country).not.toHaveAttribute('aria-describedby', /ocr/)
  await variety.fill('Gesha')
  await process.selectOption('natural')
  await elevation.fill('1700')
  await expect(bag.locator('.first-bag-field-source')).toHaveCount(0)
  expect(assets).toContain('/local-ocr/v7/worker.min.js')
  expect(outbound).toEqual([])
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.beans.v1') || '[]'))).toEqual([])
})

test('unclassified local text waits for manual entry and can fill chosen fields line by line', async ({ context, page, baseURL }) => {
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
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), bag.getByRole('button', { name: 'Сфотографировать пачку' }).click()])
  await chooser.setFiles({ name: 'unlabelled.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
  await bag.getByText('Прочитать без отправки фото', { exact: true }).click()
  await bag.getByRole('button', { name: 'Прочитать на устройстве' }).click()
  await expect(bag.getByRole('status')).toContainText('Не удалось заполнить поля: Название зерна', { timeout: 60_000 })
  await expect(bag.getByText('Повторить распознавание', { exact: true })).toHaveCount(0)
  await bag.getByRole('button', { name: 'Повторить на устройстве', exact: true }).press('Enter')
  await expect(bag.getByRole('status')).toContainText('Не удалось заполнить поля: Название зерна', { timeout: 30_000 })
  await expect(bag.getByRole('img')).toBeVisible()
  await expect(bag.getByRole('textbox', { name: 'Название зерна', exact: true })).toHaveCount(0)
  await bag.getByText('Текст с этикетки', { exact: true }).click()
  await expect(bag.locator('.first-bag-label-raw')).toContainText(/KIVU.*Washing Station/s)
  const photo = bag.getByRole('img', { name: 'Выбранное фото пачки' })
  const photoUrl = await photo.getAttribute('src')
  expect(photoUrl).toMatch(/^blob:/)
  await bag.getByRole('button', { name: 'Ввести вручную', exact: true }).click()
  await expect(photo).toHaveAttribute('src', photoUrl!)
  await expect(photo).toBeVisible()
  await expect(bag.getByText('Текст с этикетки', { exact: true })).toHaveCount(1)
  await expect(bag.getByText('Прочитать без отправки фото', { exact: true })).toHaveCount(0)
  await expect(bag.getByRole('button', { name: /распознать этикетку|повторить распознавание|повторить на устройстве/i })).toHaveCount(0)
  const name = bag.getByRole('textbox', { name: 'Название зерна', exact: true })
  const country = bag.getByRole('textbox', { name: 'Страна или регион', exact: true })
  const variety = bag.getByRole('combobox', { name: 'Разновидность', exact: true })
  await expect(name).toHaveValue('')
  await bag.getByText('Текст с этикетки', { exact: true }).click()
  const copy = bag.getByRole('button', { name: 'Скопировать весь текст' })
  await copy.click()
  await expect(bag.getByText('Текст с этикетки скопирован.', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'copiedLabel'))).toMatch(/NORTH STAR\s+KIVU\s+Washing Station\s+Rwanda/)
  await copy.click()
  await expect(bag.getByText(/Копирование недоступно/)).toBeVisible()
  await expect(bag.locator('.first-bag-label-raw')).toContainText(/KIVU.*Washing Station/s)
  const target = bag.getByLabel('Куда вставить строку')
  await expect(target).toHaveValue('name')
  await bag.getByText('Характеристики зерна · необязательно', { exact: true }).click()
  await country.fill('Кения')
  await bag.getByRole('button', { name: /^KIVU/ }).press('Enter')
  const station = bag.getByRole('button', { name: /^Washing Station/ })
  await station.click()
  await station.click()
  await expect(name).toHaveValue('KIVU Washing Station')
  await expect(country).toHaveValue('Кения')
  await target.selectOption('origin')
  await bag.getByRole('button', { name: /^Rwanda/ }).click()
  await expect(country).toHaveValue('Rwanda')
  await bag.getByRole('button', { name: 'Отменить вставку' }).click()
  await expect(country).toHaveValue('Кения')
  await target.selectOption('variety')
  await bag.getByRole('button', { name: /^KIVU/ }).click()
  await expect(variety).toHaveValue('KIVU')
  await variety.fill('Bourbon')
  await expect(bag.getByRole('button', { name: 'Отменить вставку' })).toBeHidden()
  await target.selectOption('name')
  await name.fill('A'.repeat(120))
  await station.click()
  await expect(name).toHaveValue('A'.repeat(120))
  await expect(bag.getByText(/не поместится/)).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.beans.v1') || '[]'))).toEqual([])
  await name.fill('KIVU Washing Station')
  await bag.getByRole('button', { name: 'Подтвердить зерно' }).click()
  await expect(page.getByRole('heading', { name: 'KIVU Washing Station' })).toBeVisible()
  await expect(photo).toHaveCount(0)
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.beans.v1') || '[]'))).toMatchObject([
    { name: 'KIVU Washing Station', origin: 'Кения', variety: 'Bourbon' },
  ])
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
    await bag.getByText('Характеристики зерна · необязательно', { exact: true }).click()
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

  test(`partial scan after network retry keeps the photo and asks for a name at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
    const sent: string[] = []
    await page.route('**/api/vision', route => {
      sent.push(route.request().postDataJSON().image)
      return sent.length === 1 ? route.abort() : route.fulfill({
        json: { result: { bean: { origin: 'Руанда', process: 'washed', variety: 'Red Bourbon' } } },
      })
    })
    await page.goto('/#/')
    const bag = page.getByRole('region', { name: 'Новая пачка кофе' })
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), bag.getByRole('button', { name: 'Сфотографировать пачку' }).click()])
    await chooser.setFiles(image)
    const preview = bag.getByRole('img')
    const photo = await preview.getAttribute('src')
    await bag.getByRole('button', { name: 'Распознать этикетку' }).click()
    const retry = bag.getByRole('button', { name: 'Повторить распознавание' })
    await expect(retry).toBeVisible()
    await expect(preview).toHaveAttribute('src', photo!)
    await expect(bag.getByRole('form')).toHaveCount(0)
    await retry.click()
    const name = bag.getByLabel('Название зерна')
    await expect(name).toHaveAccessibleDescription('Допишите название зерна')
    expect(sent).toHaveLength(2)
    expect(sent[1]).toBe(sent[0])
    await expect(bag.getByLabel('Страна или регион')).toHaveValue('Руанда')
    await expect(bag.locator('select').and(bag.getByLabel('Обработка'))).toHaveValue('washed')
    const variety = await varietyField(bag, 'Red Bourbon')
    const date = bag.getByLabel('Дата обжарки')
    await expect(date).toBeHidden()
    const save = bag.locator('button[type=submit]')
    await expect(save).toHaveCount(1)
    await expect(save).toBeInViewport({ ratio: 1 })
    await save.click()
    await expect(name).toBeFocused()
    await name.fill('Киву')
    await expect(bag.getByText('Допишите название зерна')).toHaveCount(0)
    await bag.locator('select').and(bag.getByLabel('Обработка')).press('Tab')
    await expect(variety).toBeFocused()
    await variety.fill('Geisha')
    await variety.press('Tab')
    await expect(variety).toHaveValue('Geisha')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await bag.getByText('Дополнить данные о зерне').click()
    await date.fill('2026-03-10')
    await expect(date).toBeVisible()
    const beans = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.beans.v1') || '[]'))
    expect(await beans()).toEqual([])
    await save.click()
    await expect(page.getByRole('heading', { name: 'Киву', exact: true })).toBeVisible()
    expect(await beans()).toMatchObject([{ name: 'Киву', roastDate: '2026-03-10', origin: 'Руанда', process: 'washed', variety: 'Geisha' }])
    await expect(page.getByRole('timer')).toHaveCount(0)
  })

  test(`long scanned name and roast details stay visible until confirmation at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
    const bean = { name: 'Эфиопия Гуджи '.repeat(7).trim(), roastLevel: 'light', roastDate: '2026-03-10', notes: 'Мёд' }
    await page.route('**/api/vision', route => route.fulfill({ json: { result: { bean } } }))
    await page.goto('/#/')
    const bag = page.getByRole('region', { name: 'Новая пачка кофе' })
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), bag.getByRole('button', { name: 'Сфотографировать пачку' }).click()])
    await chooser.setFiles(image)
    await bag.getByRole('button', { name: 'Распознать этикетку' }).click()
    const name = bag.getByLabel('Название зерна')
    await expect(name).toHaveValue(bean.name)
    expect(await name.evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true)
    await expect(bag.getByRole('combobox', { name: 'Обжарка', exact: true })).toHaveValue('light')
    await expect(bag.getByLabel('Дата обжарки')).toBeVisible()
    await expect(bag.getByLabel('Заметки с пачки')).toBeVisible()
    await expect(bag.getByLabel('Страна или регион')).toBeHidden()
    await expect(bag.locator('input').and(bag.getByLabel('Разновидность', { exact: true }))).toBeHidden()
    await bag.getByText('Дополнить данные о зерне').click()
    await varietyField(bag, '')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.beans.v1') || '[]'))).toEqual([])
    await expect(page.getByRole('timer')).toHaveCount(0)
  })
}

for (const width of [320, 390]) {
  test(`English first-bag pilot preserves the original label data at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
    await page.goto('/?lang=en#/')
    const bag = page.getByRole('region', { name: 'New bag of coffee' })
    await expect(bag).toHaveAttribute('lang', 'en')
    await expect(page.locator('html')).toHaveAttribute('lang', 'ru')
    await expect(bag.getByRole('button', { name: 'Take a photo' })).toBeVisible()
    await bag.locator('input[type=file]').last().setInputFiles(image)
    await expect(bag.getByRole('img', { name: 'Selected photo of the coffee bag' })).toBeVisible()
    await expect(bag.getByRole('button', { name: 'Scan label', exact: true })).toBeVisible()
    await context.setOffline(true)
    await bag.getByRole('button', { name: 'Enter manually' }).click()
    await bag.getByLabel('Coffee name').fill('Эфиопия Сидамо')
    await expect(bag.getByLabel('Country or region')).toBeHidden()
    await bag.getByText('Coffee details · optional', { exact: true }).click()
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
  await bag.getByText('Характеристики зерна · необязательно', { exact: true }).click()
  await bag.getByLabel('Страна или регион').fill('Киву')
  await bag.locator('select').and(bag.getByLabel('Обработка')).selectOption('washed')
  await bag.getByLabel('Разновидность', { exact: true }).fill('Bourbon')
  const glossary = bag.locator('.bean-glossary')
  await expect(glossary).not.toHaveAttribute('open', '')
  await glossary.locator('summary').press('Enter')
  await expect(glossary).toContainText('Мытая обработка')
  await expect(glossary).toContainText('Происхождение и высота')
  await expect(glossary.getByRole('link', { name: 'Источник: Bourbon' })).toHaveAttribute('href', 'https://varieties.worldcoffeeresearch.org/varieties/bourbon')
  await expect(glossary).toContainText('Справочник не выставляет градусы и помол.')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  await bag.getByText('Обжарка и заметки', { exact: true }).click()
  await bag.locator('select').and(bag.getByLabel(/^Обжарка/)).selectOption('dark')
  await bag.getByRole('button', { name: 'Подтвердить зерно' }).click()
  await page.getByLabel('Способ заваривания').selectOption('v60')
  await expect(page.getByRole('region', { name: 'Стартовый рецепт' })).toContainText('90 °C')
})

test('updated bean glossary survives a cold offline launch without changing V60 at 320px', async ({ browserName, baseURL }, info) => {
  const browser = browserName === 'webkit' ? webkit : chromium
  const launch = (offline: boolean) => browser.launchPersistentContext(info.outputPath('glossary-profile'), {
    baseURL, offline, serviceWorkers: 'allow', isMobile: true, hasTouch: true, viewport: { width: 320, height: 740 },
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
    const glossary = () => page.locator('.bean-glossary')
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
    await page.getByText('Характеристики зерна · необязательно', { exact: true }).click()
    await page.getByLabel('Разновидность', { exact: true }).pressSequentially('Bourbon')
    await glossary().locator('summary').click()
    await expect(glossary()).toContainText(original)
    await glossary().evaluate(el => el.scrollIntoView({ block: 'center' }))
    await capture('bundled')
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
    await page.getByLabel('Обработка', { exact: true }).selectOption('natural-anaerobic', { timeout: 3000 })
    await page.getByRole('button', { name: 'Hario Switch', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Hario Switch · 15 г кофе', exact: true })).toBeVisible()
    await page.getByLabel('Своя доза, г').fill('12')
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
    const guide = planCard.locator('details.compact-explainer')
    await expect(guide).not.toHaveAttribute('open', '')
    await guide.getByText('Почему такой план', { exact: true }).click()
    await expect(guide.getByText(/Учтено: Метод · Hario Switch/)).toBeVisible()
    await expect(guide.getByText(/не измерение и не стандарт/)).toBeVisible()
    await guide.getByText('Почему такой план', { exact: true }).click()

    await page.getByLabel('Настройка помола', { exact: true }).evaluate(el => el.scrollIntoView({ block: 'center' }))
    await page.screenshot({path: info.outputPath('wonosalam-plan.png')})
    await page.getByRole('button', { name: 'Создать рецепт', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Редактирование рецепта' })).toBeVisible()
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
      recipes: JSON.parse(localStorage.getItem('brewmate.recipes.v1')!),
      profile: JSON.parse(localStorage.getItem('brewmate.grinder.v1')!),
    }))
    expect(result.beans).toMatchObject([{ process: 'natural-anaerobic' }])
    expect(result.recipes).toMatchObject([{ method: 'hario-switch', doseG: 12, waterG: 200, waterPlan: { name: '60/30', gh: 60, alkalinity: 30 }, grind: { grinder, setting: '50 кликов' } }])
    expect(result.recipes[0].waterTdsBand).toBeUndefined()
    expect(result.profile.calibration).toEqual({})
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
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
  await bag.getByText('Характеристики зерна · необязательно', { exact: true }).click()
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


test('cloud failure is shown beside scan at 320 px and pending manual path keeps photo', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  const synthetic = { name: 'synthetic.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABQAAAAoCAIAAABxU02MAAAAJklEQVR4nGM8sSCFgVzARLbOUc2jmkc1j2oe1TyqeVTzqOYRrxkApQICHF6+BOIAAAAASUVORK5CYII=', 'base64') }
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  let requests = 0
  await page.route('**/api/vision', async route => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: {} })
    requests++
    if (requests === 2) await pending
    await route.fulfill({ status: 503, json: { error: 'busy', retryAfterS: 30 } })
  })
  await page.goto('/#/')
  const bag = page.getByRole('region', { name: 'Новая пачка кофе' })
  await bag.locator('input[type=file]').first().setInputFiles(synthetic)
  await bag.getByRole('button', { name: 'Распознать этикетку', exact: true }).click()
  const status = bag.locator('[id$="-status"]')
  await expect(status).toContainText('Сервис распознавания не ответил')
  await expect(status).toBeInViewport({ ratio: 1 })
  await bag.getByRole('button', { name: 'Повторить распознавание' }).click()
  try {
    await expect.poll(() => requests).toBe(2)
    const photo = bag.getByRole('img', { name: 'Выбранное фото пачки' })
    const url = await photo.getAttribute('src')
    await bag.getByRole('button', { name: 'Ввести вручную' }).click()
    await expect(photo).toHaveAttribute('src', url!)
    await bag.getByLabel('Название зерна').fill('QA')
    release()
    await expect(bag.getByLabel('Название зерна')).toHaveValue('QA')
  } finally { release() }
})
