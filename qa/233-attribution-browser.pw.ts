import { test, expect } from '@playwright/test'

test('real mobile viewport: method provenance, offline Companion and generated Moccamaster plan', async ({ page, context, baseURL }) => {
  const origin = new URL(baseURL!).origin
  const forbidden: string[] = []
  await context.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin || url.pathname.startsWith('/api/')) {
      forbidden.push(url.origin === origin ? url.pathname : url.origin)
      return route.abort()
    }
    return route.continue()
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/#/beans')
  await page.getByRole('button', { name: 'Добавить зерно' }).click()
  await page.getByPlaceholder('Эфиопия Иргачефф').fill('QA preset provenance')
  const roastDate = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10)
  await page.locator('input[type=date]').fill(roastDate)
  await expect(page.getByText(/Обжарке: [234] дн\./)).toBeVisible()
  const dose = page.getByRole('button', { name: '15 г', exact: true })
  if (!(await dose.getAttribute('class'))?.split(' ').includes('on')) await dose.click()
  await expect(dose).toHaveClass(/\bon\b/)
  const methods = [
    ['V60', 'Hario UK:', 'Блюм: 60 с.'],
    ['Капельная', 'Для конкретной капельной кофеварки', 'Блюм: 45 с.'],
    ['Френч-пресс', 'Bodum (CHAMBORD)', 'Отдельное предсмачивание не предусмотрено этим рецептом.'],
    ['Аэропресс', 'AeroPress предлагает', 'Отдельное предсмачивание не предусмотрено этим рецептом.'],
    ['Каппинг', 'SCA 102-2024 задаёт', 'Отдельное предсмачивание не предусмотрено этим рецептом.'],
    ['Moccamaster', 'Ручное предсмачивание — эксперимент BrewMate', 'Ручное предсмачивание (опционально): 35 с.'],
  ]
  const disclaimer = 'Стартовые параметры BrewMate — не измерение и не стандарт.'
  const panel = page.locator('.companion-panel')
  for (const [method, boundary, bloom] of methods) {
    const chip = page.getByRole('button', { name: method, exact: true })
    if (!(await chip.getAttribute('class'))?.split(' ').includes('on')) await chip.click()
    await expect(chip).toHaveClass(/\bon\b/)
    await expect(page.getByText(disclaimer, { exact: true })).toBeVisible()
    await expect(page.getByText(boundary, { exact: false }).first()).toBeVisible()
    if (method === 'Moccamaster') {
      const ranges = 'Стартовые диапазоны BrewMate:'
      const grindOnly = 'Moccamaster USA Support: качественный ориентир только по помолу'
      await expect(page.getByText(ranges, { exact: false })).toBeVisible()
      await expect(page.getByText(grindOnly, { exact: false })).toBeVisible()
      await expect(page.getByText('Источник: Moccamaster USA Support. Стартовый диапазон:', { exact: false })).toHaveCount(0)
    }
    await page.getByRole('button', { name: 'Открыть компаньона' }).click()
    const messages = panel.locator('.companion-msg.assistant')
    const before = await messages.count()
    await panel.getByRole('button', { name: 'Рецепт по зерну' }).click()
    await expect(messages).toHaveCount(before + 1)
    await expect(messages.last()).toContainText(disclaimer)
    await expect(messages.last()).toContainText(boundary)
    await expect(messages.last()).toContainText(bloom)
    await expect(messages.last()).not.toContainText('Блюм: 0 с.')
    if (method === 'Moccamaster') {
      await expect(messages.last()).toContainText('Стартовые диапазоны BrewMate:')
      await expect(messages.last()).toContainText('Moccamaster USA Support: качественный ориентир только по помолу')
      await expect(messages.last()).toContainText('16.7–18.2 г воды на 1 г кофе, 92–96 °C.')
      await expect(messages.last()).not.toContainText('Источник: Moccamaster USA Support. Стартовый диапазон:')
      console.log('F233_01_BROWSER', 'app ranges and separate grind-only source visible')
    }
    await panel.getByRole('button', { name: 'Закрыть', exact: true }).click()
    await expect(panel).toHaveCount(0)
    console.log('PRESET_UI', method, bloom)
  }
  await page.getByRole('button', { name: 'Сделать рецепт → в таймер' }).click()
  await expect(page).toHaveURL(/#\/brew\/[^/]+\/edit$/)
  await expect(page.getByLabel('Шаг 2: секунды', { exact: true })).toHaveValue('35')
  await expect(page.getByLabel('Шаг 2: заметка', { exact: true })).toHaveValue(/Предсмачивание \(опционально\)/)
  // NumField deliberately renders zero as an empty field. Assert the raw persisted
  // numeric zero and all step values as well, so an absent value cannot pass.
  await expect(page.getByLabel('Шаг 1: вес, г', { exact: true })).toHaveValue('')
  await expect(page.getByLabel('Шаг 2: вес, г', { exact: true })).toHaveValue('38')
  await expect(page.getByLabel('Шаг 3: вес, г', { exact: true })).toHaveValue('251')
  const recipeId = await page.evaluate(() => decodeURIComponent(location.hash.split('/')[2]))
  const readPlan = () => page.evaluate(id => {
    const raw = localStorage.getItem('brewmate.recipes.v1')
    if (raw === null) throw new Error('missing recipe storage')
    const matches = JSON.parse(raw).filter((recipe: { id: string }) => recipe.id === id)
    if (matches.length !== 1) throw new Error('expected one generated recipe')
    const recipe = matches[0]
    return { title: recipe.title, method: recipe.method, doseG: recipe.doseG, waterG: recipe.waterG,
      steps: recipe.steps.map((step: { duration: number; pourTo: number }) => ({
        duration: step.duration, pourTo: step.pourTo,
      })) }
  }, recipeId)
  const expected = { title: 'QA preset provenance · Moccamaster', method: 'moccamaster', doseG: 15, waterG: 251,
    steps: [{ duration: 30, pourTo: 0 }, { duration: 35, pourTo: 38 }, { duration: 240, pourTo: 251 }] }
  await expect.poll(readPlan).toEqual(expected)
  const savedTitle = 'QA preset provenance saved'
  await page.getByPlaceholder('V60 15 г').fill(savedTitle)
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await expect(page).toHaveURL(/#\/$/)
  await page.reload()
  await expect.poll(readPlan).toEqual({ ...expected, title: savedTitle })
  console.log('PRESET_PERSISTED_PLAN', JSON.stringify(await readPlan()))
  expect(forbidden).toEqual([])
})
