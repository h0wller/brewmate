import { expect, test } from '@playwright/test'

test('first brew offers two offline paths and previews pours without writing data', async ({ context, page, request }) => {
  const response = await request.post('/__e2e/switch', { data: { version: 'v1' } })
  expect(response.ok()).toBe(true)
  await page.setViewportSize({ width: 320, height: 844 })
  await page.goto('/#/recipes')
  const card = page.getByRole('region', { name: 'Начни с первой чашки' })
  await expect(card).toBeVisible()
  await page.evaluate(async () => { await navigator.serviceWorker.ready })
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
  await context.setOffline(true)
  await page.reload()
  const prompt = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await prompt.isVisible()) await prompt.click()
  expect(await page.evaluate(() => navigator.onLine)).toBe(false)
  const snapshot = () => page.evaluate(() => Array.from({ length: localStorage.length }, (_, i) => {
    const key = localStorage.key(i)!
    return [key, localStorage.getItem(key)]
  }).sort())
  const before = await snapshot()
  await expect(card.getByRole('heading', { name: 'Заварить по готовому плану' })).toBeVisible()
  await expect(card.getByRole('heading', { name: 'Настроить всё вручную' })).toBeVisible()
  const plan = card.locator('details')
  await expect(plan).not.toHaveAttribute('open', '')
  await plan.getByText('Посмотреть шаги V60').press('Enter')
  await expect(plan.getByRole('listitem')).toHaveText([
    '0:00–0:45 · до 45 г', '0:45–1:30 · до 150 г', '1:30–3:00 · до 250 г',
  ])
  await expect(plan.locator('summary')).toBeFocused()
  expect(await snapshot()).toEqual(before)
  await plan.locator('summary').press('Space')
  await expect(plan.getByRole('list')).toBeHidden()

  await card.getByRole('button', { name: 'Создать свой рецепт' }).press('Enter')
  await expect(page).toHaveURL(/#\/brew\/new$/)
  await expect(page.getByLabel('Название', { exact: true })).toHaveValue('')
  await page.getByRole('button', { name: /Назад/ }).click()
  expect(await snapshot()).toEqual(before)

  await card.getByRole('button', { name: 'Начать с V60' }).press('Enter')
  await expect(page).toHaveURL(/#\/first-brew$/)
  await expect(page.getByLabel('Шаг 3: вес, г')).toHaveValue('250')
  expect(await snapshot()).toEqual(before)
  await page.getByRole('button', { name: /Назад/ }).click()
  await expect(card).toBeVisible()
  expect(await snapshot()).toEqual(before)
})

test('mobile Brew action offers the first V60 without creating a recipe or starting the timer', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/#/')
  const consent = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await consent.isVisible()) await consent.click()
  await page.getByRole('navigation', { name: 'Основная навигация' })
    .getByRole('button', { name: 'Заварить', exact: true }).click()
  await expect(page).toHaveURL(/#\/recipes$/)
  await page.getByRole('button', { name: 'Начать с V60' }).click()
  await expect(page).toHaveURL(/#\/first-brew$/, { timeout: 3000 })
  await expect(page.getByLabel('Шаг 3: вес, г')).toHaveValue('250')
  await expect(page.getByRole('button', { name: 'Старт', exact: true })).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem('brewmate.recipes.v1'))).toBeNull()
})

test('mobile Brew action gives visible feedback for saved recipes without starting the timer', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript(() => {
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify([{
      id: 'my-v60', title: 'Мой V60', method: 'v60', doseG: 15, waterG: 250,
      tempC: 93, steps: [{ duration: 45, pourTo: 250 }], createdAt: 1, updatedAt: 1,
    }]))
  })
  const brew = page.getByRole('navigation', { name: 'Основная навигация' })
    .getByRole('button', { name: 'Заварить', exact: true })
  await page.goto('/#/')
  const consent = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await consent.isVisible()) await consent.click()
  const before = await page.evaluate(() => localStorage.getItem('brewmate.recipes.v1'))
  const nav = page.getByRole('navigation', { name: 'Основная навигация' })
  const today = nav.getByRole('button', { name: 'Сегодня', exact: true })
  await expect(today).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('heading', { name: 'Сегодня', exact: true })).toBeVisible()
  await expect(page.getByText('Мой V60', { exact: true })).toHaveCount(0)
  await brew.press('Enter')
  await expect(page).toHaveURL(/#\/recipes$/)
  await expect(brew).toHaveAttribute('aria-current', 'page')
  await expect(today).not.toHaveAttribute('aria-current', 'page')
  const chooser = page.getByRole('heading', { name: 'Рецепты', exact: true })
  await expect(chooser).toBeInViewport({ timeout: 3000 })
  await expect(chooser).toBeFocused()
  await page.goBack()
  await expect(page.getByRole('heading', { name: 'Сегодня', exact: true })).toBeVisible()
  await page.goForward()
  await page.getByRole('link', { name: /^Мой V60/ }).press('Enter')
  await expect(page).toHaveURL(/#\/brew\/my-v60$/)
  await expect(page.getByRole('button', { name: 'Старт', exact: true })).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('brewmate.recipes.v1'))).toBe(before)
})

test('new recipe starts with saved beans before dose and water', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript(() => {
    localStorage.setItem('brewmate.beans.v1', JSON.stringify([{
      id: 'rwanda', name: 'Руанда', roastDate: '2026-12-10', createdAt: 1, updatedAt: 1,
    }]))
  })
  await page.goto('/#/first-brew')
  const consent = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await consent.isVisible()) await consent.click()
  const bean = page.getByRole('combobox', { name: 'Зерно', exact: true })
  const dose = page.getByRole('textbox', { name: 'Кофе, г', exact: true })
  const water = page.getByRole('textbox', { name: 'Вода, г', exact: true })
  await expect(bean).toBeInViewport({ timeout: 3000 })
  expect((await bean.boundingBox())!.y).toBeLessThan((await dose.boundingBox())!.y)
  await page.setViewportSize({ width: 1100, height: 844 })
  const steps = page.locator('.recipe-steps')
  expect((await bean.boundingBox())!.y).toBeLessThan((await steps.boundingBox())!.y)
  await page.setViewportSize({ width: 390, height: 844 })
  const before = [await dose.inputValue(), await water.inputValue()]
  await bean.selectOption('rwanda')
  expect([await dose.inputValue(), await water.inputValue()]).toEqual(before)
  expect(await page.evaluate(() => localStorage.getItem('brewmate.recipes.v1'))).toBeNull()
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await expect(page).toHaveURL(/#\/recipes$/)
  await expect(page.getByRole('button', { name: 'Старт', exact: true })).toHaveCount(0)
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!)[0]))
    .toMatchObject({ beanId: 'rwanda', beanRoastDate: '2026-12-10', doseG: 15, waterG: 250 })
})

test('old imported bean metadata cannot block the new recipe form', async ({ page }) => {
  await page.goto('/#/settings', { waitUntil: 'domcontentloaded' })
  const consent = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await consent.isVisible()) await consent.click()
  const legacy = { id: 'legacy-bean', roastDate: { year: 2020 }, createdAt: 1 }
  const [file] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: /Загрузить из файла/ }).click(),
  ])
  await file.setFiles({ name: 'legacy-backup.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ beans: [legacy] })) })
  await expect(page.getByText(/Импортировано:/)).toBeVisible()
  await page.getByRole('navigation', { name: 'Основная навигация' })
    .getByRole('button', { name: 'Заварить', exact: true }).click()
  await page.getByRole('button', { name: 'Начать с V60' }).click()
  const bean = page.getByRole('combobox', { name: 'Зерно', exact: true })
  await expect(bean).toBeVisible({ timeout: 5000 })
  await expect(bean.getByRole('option', { name: 'Без названия', exact: true })).toBeAttached()
  await bean.selectOption('legacy-bean')
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await expect(page).toHaveURL(/#\/recipes$/)
  const raw = await page.evaluate(() => ({
    recipes: JSON.parse(localStorage.getItem('brewmate.recipes.v1')!),
    beans: JSON.parse(localStorage.getItem('brewmate.beans.v1')!),
  }))
  expect(raw.recipes[0]).toMatchObject({ beanId: 'legacy-bean' })
  expect(raw.recipes[0]).not.toHaveProperty('beanRoastDate')
  expect(raw.beans[0]).toEqual(legacy)
})

test('Hario Switch recipe exposes manual valve stages in its timer', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/#/brew/new')
  const consent = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await consent.isVisible()) await consent.click()
  await page.getByRole('combobox', { name: 'Метод', exact: true }).selectOption('hario-switch')
  await page.getByRole('button', { name: 'Взять настройки' }).click()
  const firstValve = page.getByLabel('Шаг 1: клапан', { exact: true })
  const secondValve = page.getByLabel('Шаг 2: клапан', { exact: true })
  await expect(firstValve).toHaveValue('closed')
  await expect(secondValve).toHaveValue('open')
  await firstValve.selectOption('open')
  await secondValve.selectOption('closed')
  await page.getByLabel('Название', { exact: true }).fill('Мой Switch')
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await page.getByText('Мой Switch', { exact: true }).click()
  const timer = page.url()
  await page.reload()
  await page.getByRole('button', { name: /Изменить рецепт/ }).click()
  await expect(firstValve).toHaveValue('open')
  await expect(secondValve).toHaveValue('closed')
  await page.goto(timer)
  await page.clock.install()
  await page.getByRole('button', { name: 'Старт', exact: true }).click()
  const active = page.locator('.steps [aria-current="step"]')
  await expect(active).toContainText('Клапан: открой вручную')
  await page.clock.fastForward(121_000)
  await expect(active).toContainText('Клапан: закрой вручную')
})

test('distinguishes identically named saved recipes by method on an offline reopen', async ({ context, page, request }) => {
  expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
  await page.goto('/')
  const recipes = JSON.stringify(['v60', 'hario-switch', 'legacy-dripper'].map(method => ({
    id: 'plan-' + method, method, title: 'Утро', doseG: 15, waterG: 250, tempC: 93,
    steps: [{ duration: 60, pourTo: 250 }], createdAt: 1,
  })))
  await page.evaluate(async data => {
    localStorage.setItem('brewmate.recipes.v1', data)
    await navigator.serviceWorker.ready
  }, recipes)
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  await page.close()
  await context.setOffline(true)
  const offline = await context.newPage()
  await offline.setViewportSize({ width: 320, height: 720 })
  await offline.goto('/#/recipes')
  const prompt = offline.getByRole('button', { name: 'Понятно', exact: true })
  if (await prompt.isVisible()) await prompt.click()
  const cards = offline.getByRole('link', { name: /Утро/ })
  await expect(cards).toHaveCount(3)
  expect(new Set(await cards.allTextContents()).size).toBe(3)
  await expect(offline.getByRole('link', { name: /Утро.*V60/ })).toHaveAttribute('href', '#/brew/plan-v60')
  await expect(offline.getByRole('link', { name: /Утро.*legacy-dripper/ })).toHaveCount(1)
  await offline.getByRole('link', { name: /Утро.*Hario Switch/ }).click()
  await expect(offline).toHaveURL(/#\/brew\/plan-hario-switch$/)
  await expect(offline.getByText('Hario Switch', { exact: true })).toBeVisible()
  await expect(offline.getByRole('button', { name: 'Старт', exact: true })).toBeEnabled()
  expect(await offline.evaluate(() => localStorage.getItem('brewmate.recipes.v1'))).toBe(recipes)
})
