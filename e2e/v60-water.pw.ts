import { chromium, expect, test, webkit, type Page } from '@playwright/test'
import { WATER_KEY } from '../src/water/profiles'
import type { BrewLog } from '../src/types'

const plan = { title: 'Утро', method: 'v60', doseG: 15, waterG: 250, tempC: 93, steps: [{ duration: 180, pourTo: 250 }] }
const recipe = { ...plan, id: 'v60', createdAt: 1 }
const legacy = { ...plan, id: 'old', title: 'Старая чашка', startedAt: 2, durationS: 180, createdAt: 3 }
const water = { name: 'Фильтр', gh: 0, alkalinity: 12.5, tds: 87 }
const profiles = [{ ...water, id: 'original', source: 'Заметка только в профиле' }, { id: 'other', name: 'Другая вода' }]
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const chooser = (page: Page) => page.getByRole('combobox', { name: /Вода для этой чашки/ })
const backup = (page: Page) => page.getByRole('region', { name: 'Резервная копия' })
const logs = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1')!) as BrewLog[])

async function finish(page: Page) {
  await button(page, 'Пауза').click()
  await page.getByRole('button', { name: /Закончить и записать/ }).click()
  await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
}

async function checkRepeat(page: Page) {
  await expect(page.getByText(/^Вода чашки · Фильтр/)).toContainText('GH 0 мг/л CaCO₃ · Щёлочность 12.5 мг/л CaCO₃ · TDS 87 мг/л')
  await button(page, 'Создать рецепт').click()
  await expect(page.getByText(/^Вода исходной чашки · Фильтр/)).toContainText('TDS 87 мг/л')
  await expect(chooser(page)).toHaveValue('')
  await expect(button(page, 'Старт')).toBeEnabled()
}

test('V60 water survives profile edit, deletion, cold offline restart and transfer without carrying over', async ({ browserName, baseURL, request }, info) => {
  test.setTimeout(60_000)
  expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
  const engine = browserName === 'webkit' ? webkit : chromium
  const launch = (dir: string, offline = false) => engine.launchPersistentContext(info.outputPath(dir), {
    baseURL, offline, isMobile: true, hasTouch: true, viewport: { width: 320, height: 740 },
  })
  const file = info.outputPath('backup.json')
  let ctx = await launch('original')
  try {
    let page = await ctx.newPage()
    await page.goto('/')
    await page.evaluate(async ({ key, recipe, profiles, legacy }) => {
      localStorage.setItem(key, JSON.stringify(profiles))
      localStorage.setItem('brewmate.recipes.v1', JSON.stringify([recipe]))
      localStorage.setItem('brewmate.logs.v1', JSON.stringify([legacy]))
      await navigator.serviceWorker.ready
    }, { key: WATER_KEY, recipe, profiles, legacy })
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
    await page.reload()
    await page.goto('/#/brew/v60')
    if (await button(page, 'Понятно').isVisible()) await button(page, 'Понятно').click()
    await expect(chooser(page)).toHaveValue('')
    await chooser(page).selectOption('profile:original')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
    await button(page, 'Старт').click()
    await finish(page)
    const [cup] = await logs(page)
    expect(cup).toMatchObject(plan)
    expect(cup.waterSnapshot).toEqual(water)
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!))).toEqual([recipe])
    await page.goto('/#/lab/water')
    await page.getByText('Фильтр', { exact: true }).click()
    await page.getByLabel('Название воды').fill('Новая вода')
    await page.getByLabel(/Общая жёсткость/).fill('77')
    await button(page, 'Сохранить').click()
    await page.getByText('Новая вода', { exact: true }).click()
    expect((await logs(page))[0]).toEqual(cup)
    page.once('dialog', d => d.accept())
    await button(page, 'Удалить профиль').click()
    await expect(page.getByText('Новая вода')).toHaveCount(0)
    expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), WATER_KEY)).toEqual([profiles[1]])
    await ctx.close()

    ctx = await launch('original', true)
    page = await ctx.newPage()
    await page.goto('/#/journal')
    expect(await page.evaluate(() => navigator.onLine)).toBe(false)
    await page.getByRole('button', { name: /Утро.*Фильтр/ }).click()
    await checkRepeat(page)
    await button(page, 'Старт').click()
    await finish(page)
    const [repeat, original] = await logs(page)
    expect(original).toEqual(cup)
    expect(repeat).toMatchObject({ doseG: 15, tempC: 93, waterG: 250, steps: plan.steps })
    expect(repeat).not.toHaveProperty('waterSnapshot')
    await page.goto('/#/journal/old')
    await expect(page.getByText('Вода чашки · не указана')).toBeVisible()
    await button(page, 'Создать рецепт').click()
    await expect(chooser(page)).toHaveValue('')
    await expect(button(page, 'Старт')).toBeEnabled()
    await page.goto('/#/settings')
    const downloading = page.waitForEvent('download')
    await backup(page).getByRole('button', { name: /Скачать копию/ }).click()
    await (await downloading).saveAs(file)
    await ctx.close()

    ctx = await launch('clean')
    page = await ctx.newPage()
    await page.goto('/#/settings')
    await backup(page).locator('input[type=file]').setInputFiles(file)
    await expect(backup(page).getByRole('status')).toContainText('Импорт завершён')
    expect((await logs(page)).find(row => row.id === cup.id)).toEqual(cup)
    await page.goto('/#/journal/' + cup.id)
    await checkRepeat(page)
  } finally { await ctx.close() }
})

test('V60 water is confirmed at start, survives a paused reload and is not preselected on repeat', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await page.goto('/')
  await page.evaluate(({ key, recipe, profiles }) => {
    localStorage.setItem(key, JSON.stringify(profiles))
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify([recipe]))
  }, { key: WATER_KEY, recipe, profiles })
  await page.reload()
  await page.goto('/#/brew/v60')
  await chooser(page).selectOption('profile:original')
  const changed = { id: 'original', name: 'Фильтр', tds: 0 }
  await page.evaluate(({ key, changed }) => localStorage.setItem(key, JSON.stringify([changed])), { key: WATER_KEY, changed })
  await button(page, 'Старт').click()
  await expect(page.getByText(/Профиль воды изменился/)).toBeVisible()
  await expect(chooser(page)).toHaveValue('')
  await chooser(page).selectOption('profile:original')
  await button(page, 'Старт').click()
  await button(page, 'Пауза').click()
  await page.evaluate(({ key, profiles }) => localStorage.setItem(key, JSON.stringify(profiles)), { key: WATER_KEY, profiles })
  await page.reload()
  await expect(button(page, 'Продолжить')).toBeEnabled()
  await page.getByRole('button', { name: /Закончить и записать/ }).click()
  await expect(page.getByText('Вода чашки · Фильтр · TDS 0 мг/л', { exact: true })).toBeVisible()
  expect((await logs(page))[0].waterSnapshot).toEqual({ name: 'Фильтр', tds: 0 })
  await button(page, 'Создать рецепт').click()
  await expect(page.getByText('Вода исходной чашки · Фильтр · TDS 0 мг/л', { exact: true })).toBeVisible()
  await expect(chooser(page)).toHaveValue('')
  await expect(button(page, 'Старт')).toBeEnabled()
})

for (const width of [320, 390]) {
  test(`compare V60 snapshots after profile changes at ${width}px`, async ({ context, page }) => {
    await page.setViewportSize({ width, height: 760 })
    const name = 'ВодаБезПробелов'.repeat(4)
    const partial = { ...legacy, id: 'partial', waterSnapshot: { name: 'Родник', gh: 20, tds: 0 } }
    const original = { id: 'original', name, gh: 0, alkalinity: 12.5 }
    await context.addInitScript(({ key, recipe, original, legacy, partial }) => {
      const recipesKey = 'brewmate.recipes.v1'
      if (localStorage.getItem(recipesKey) !== null) return
      localStorage.setItem(key, JSON.stringify([original, { id: 'spring', ...partial.waterSnapshot }]))
      localStorage.setItem(recipesKey, JSON.stringify([recipe]))
      localStorage.setItem('brewmate.logs.v1', JSON.stringify([partial, legacy]))
    }, { key: WATER_KEY, recipe, original, legacy, partial })
    await page.goto('/#/brew/v60')
    if (await button(page, 'Понятно').isVisible()) await button(page, 'Понятно').click()
    await chooser(page).selectOption('profile:' + original.id)
    await button(page, 'Старт').click()
    await finish(page)
    const before = await logs(page)
    // Rename the first profile and remove the second, then remount the app.
    await page.evaluate(key => localStorage.setItem(key, JSON.stringify([
      { id: 'original', name: 'После правки', gh: 99 },
    ])), WATER_KEY)
    await page.reload()
    await page.goto('/#/journal')
    await button(page, 'Сравнить чашки').click()
    const panel = page.getByRole('region', { name: 'Сравнение чашек' })
    await panel.getByRole('combobox', { name: 'Первая чашка', exact: true }).selectOption(before[0].id)
    const second = panel.getByRole('combobox', { name: 'Вторая чашка', exact: true })
    await second.selectOption(partial.id)
    const summary = panel.getByText(/^Вода · А/)
    await expect(summary).toHaveText(`Вода · А — ${name} · Б — Родник`)
    await expect(panel.getByText(/^Важный контекст:/)).toContainText('это не доказывает её влияние на вкус')
    const details = panel.locator('.journal-comparison-details')
    await expect(details.getByText('Щёлочность')).toBeHidden()
    await details.locator('summary').click()
    const row = (label: string) => details.getByRole('row').filter({ hasText: label })
    await expect(row('Жёсткость GH')).toContainText('Различается')
    await expect(row('Жёсткость GH').locator('td')).toHaveText(['0 мг/л CaCO₃', '20 мг/л CaCO₃'])
    await expect(row('Щёлочность').locator('td')).toHaveText(['12.5 мг/л CaCO₃', 'Нет данных'])
    await expect(row('TDS воды').filter({ hasNotText: 'Категория' }).locator('td')).toHaveText(['Нет данных', '0 мг/л'])
    await expect(details.getByText('Различается', { exact: true })).toHaveCount(1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await second.selectOption(legacy.id)
    await expect(summary).toHaveText(`Вода · А — ${name} · Б — Не указана`)
    await expect(panel.getByText(/^Важный контекст:/)).toContainText('вода указана только для одной чашки')
    expect(await logs(page)).toEqual(before)
  })
}

test('recipe card shows saved planned water without changing the recipe at 320px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  const chosen = { id: 'card-water', name: 'Тестовый профиль воды ' + 'БезПробелов'.repeat(7), gh: 60, alkalinity: 25 }
  await page.addInitScript(({ key, chosen, recipe }) => {
    if (localStorage.getItem('brewmate.recipes.v1') !== null) return
    localStorage.setItem(key, JSON.stringify([chosen]))
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify([recipe]))
  }, { key: WATER_KEY, chosen, recipe })
  await page.goto('/#/recipes')
  if (await button(page, 'Понятно').isVisible()) await button(page, 'Понятно').click()

  const card = page.locator('.recipe-card').filter({ hasText: recipe.title })
  await expect(card.getByText('Вода по плану:', { exact: false })).toHaveCount(0)
  await card.getByRole('link').click()
  await page.getByRole('button', { name: /Изменить рецепт/ }).click()
  await page.getByRole('combobox', { name: 'Плановая вода', exact: true }).selectOption('profile:card-water')
  await button(page, 'Сохранить').click()

  await expect(page.getByRole('heading', { name: 'Рецепты', exact: true })).toBeVisible()
  await expect(card.getByText(`Вода по плану: ${chosen.name}`, { exact: true })).toBeVisible()
  await expect(card).toContainText('15 г · 250 г воды · 93°C')
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!)[0])).toMatchObject({
    ...plan, waterPlan: { name: chosen.name, gh: chosen.gh, alkalinity: chosen.alkalinity },
  })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  await page.reload()
  await expect(card.getByText(`Вода по плану: ${chosen.name}`, { exact: true })).toBeVisible()
})

test('recipe water stays planned and separate from the water actually used', async ({ page, context, request }) => {
  expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
  await page.setViewportSize({ width: 320, height: 740 })
  await page.goto('/')
  await page.evaluate(({ key, recipe, profiles }) => {
    localStorage.setItem(key, JSON.stringify(profiles))
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify([recipe]))
  }, { key: WATER_KEY, recipe, profiles })
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  await page.goto('/#/brew/v60')
  await page.reload()
  if (await button(page, 'Понятно').isVisible()) await button(page, 'Понятно').click()
  await page.getByRole('button', { name: /Изменить рецепт/ }).click()
  const planned = page.getByRole('combobox', { name: 'Плановая вода', exact: true })
  await planned.selectOption('profile:original')
  await button(page, 'Сохранить').click()
  await expect(page.getByRole('heading', { name: 'Рецепты', exact: true })).toBeVisible()
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!)[0].waterPlan)).toEqual(water)
  await page.evaluate(({ key, other }) => localStorage.setItem(key, JSON.stringify([other])), { key: WATER_KEY, other: profiles[1] })
  await context.setOffline(true)
  await page.goto('/#/brew/v60')
  await page.reload()
  await expect(page.getByText(/^Плановая вода · Фильтр/)).toContainText('GH 0 мг/л CaCO₃')
  await expect(chooser(page)).toHaveValue('')
  await page.getByRole('button', { name: /Изменить рецепт/ }).click()
  await expect(planned).toHaveValue('saved')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  await page.goto('/#/brew/v60')
  await chooser(page).selectOption('profile:other')
  await button(page, 'Старт').click()
  await finish(page)
  const [cup] = await logs(page)
  expect(cup.waterSnapshot).toEqual({ name: 'Другая вода' })
  expect(cup.waterPlan).toEqual(water)
})

const composition = { name: 'Одна вода', gh: 40, alkalinity: 0 }
const firstMix = {
  ...composition,
  mix: { finalMl: 1000, base: { gh: 0, alkalinity: 0 }, parts: [{ name: 'Mg', axis: 'gh', concentration: 1000, ml: 40 }] },
}
const secondMix = {
  ...composition,
  mix: { ...firstMix.mix, parts: [{ ...firstMix.mix.parts[0], concentration: 2000, ml: 20 }] },
}

test('legacy and damaged water plans never borrow a matching profile’s mix', async ({ page }) => {
  const damaged = { ...composition, mix: { ...firstMix.mix, parts: [{ name: 'Mg', axis: 'gh', ml: 40 }] } }
  await page.goto('/')
  await page.evaluate(({ key, recipe, composition, damaged, secondMix }) => {
    localStorage.setItem(key, JSON.stringify([{ ...secondMix, id: 'lookalike' }]))
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify([
      { ...recipe, waterPlan: composition }, { ...recipe, id: 'damaged', waterPlan: damaged },
    ]))
  }, { key: WATER_KEY, recipe, composition, damaged, secondMix })
  await page.reload()
  for (const id of ['v60', 'damaged']) {
    await page.goto('/#/brew/' + id)
    await expect(page.getByText(/^Плановая вода · Одна вода/)).toContainText('GH 40 мг/л CaCO₃ · Щёлочность 0 мг/л CaCO₃')
    await expect(page.getByText(/Как приготовить воду/)).toHaveCount(0)
    await expect(chooser(page)).toHaveValue('')
    await page.getByRole('button', { name: /Изменить рецепт/ }).click()
    await expect(page.getByRole('combobox', { name: 'Плановая вода', exact: true })).toHaveValue('saved')
    await button(page, 'Сохранить').click()
    await expect(page).toHaveURL(/#\/recipes$/)
    await page.goto('/#/brew/' + id)
    await expect(button(page, 'Старт')).toBeEnabled()
    await expect(page.getByText(/Как приготовить воду/)).toHaveCount(0)
  }
})

test('V60 keeps different instructions with identical readings through a paused offline reload and repeat', async ({ page, context, request }) => {
  expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
  await page.goto('/')
  await page.evaluate(({ key, recipe, firstMix, secondMix }) => {
    localStorage.setItem(key, JSON.stringify([{ ...secondMix, id: 'other' }]))
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify([{ ...recipe, waterPlan: firstMix }]))
  }, { key: WATER_KEY, recipe, firstMix, secondMix })
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  await page.reload()
  await page.goto('/#/brew/v60')
  await chooser(page).selectOption('profile:other')
  await button(page, 'Старт').click()
  await button(page, 'Пауза').click()
  await page.evaluate(key => localStorage.removeItem(key), WATER_KEY)
  await context.setOffline(true)
  await page.reload()
  await expect(button(page, 'Продолжить')).toBeEnabled()
  await page.getByRole('button', { name: /Закончить и записать/ }).click()
  await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
  const [cup] = await logs(page)
  expect(cup.waterPlan).toEqual(firstMix)
  expect(cup.waterSnapshot).toEqual(secondMix)
  const checkInstruction = async (label: string, dose: string) => {
    const summary = page.getByText(label, { exact: true })
    await summary.click()
    await expect(summary.locator('..')).toContainText(dose)
  }
  await checkInstruction('Как приготовить воду по плану', 'GH 1000 мг/л CaCO₃ · отмерить 40 мл')
  await checkInstruction('Как приготовить воду чашки', 'GH 2000 мг/л CaCO₃ · отмерить 20 мл')
  await button(page, 'Создать рецепт').click()
  const waterChoice = page.getByRole('dialog', { name: 'Какую воду взять для повтора?' })
  await waterChoice.getByText('Инструкция для воды чашки', { exact: true }).click()
  await expect(waterChoice).toContainText('GH 2000 мг/л CaCO₃ · отмерить 20 мл')
  await waterChoice.getByText('Инструкция для плановой воды', { exact: true }).click()
  await expect(waterChoice).toContainText('GH 1000 мг/л CaCO₃ · отмерить 40 мл')
  await waterChoice.getByRole('button', { name: /^План:/ }).click()
  await expect(page.getByRole('timer')).toHaveText('0:00')
  await expect(chooser(page)).toHaveValue('')
  await checkInstruction('Как приготовить воду по плану', 'GH 1000 мг/л CaCO₃ · отмерить 40 мл')
  await checkInstruction('Как приготовить воду исходной чашки', 'GH 2000 мг/л CaCO₃ · отмерить 20 мл')
  expect(await logs(page)).toEqual([cup])
})

for (const width of [320, 390]) {
  test(`V60 water trial goes from a recorded cup to an offline repeat at ${width}px`, async ({ page, context, request }, info) => {
    expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
    await page.setViewportSize({ width, height: 740 })
    const before = { ...legacy, id: 'water-base', title: 'Первая чашка', waterSnapshot: water }
    const target = { name: 'Другая вода' }
    await page.goto('/')
    await page.evaluate(({ before, profiles, key }) => {
      localStorage.setItem('brewmate.logs.v1', JSON.stringify([before]))
      localStorage.setItem(key, JSON.stringify(profiles))
    }, { before, profiles, key: WATER_KEY })
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
    await context.setOffline(true)
    await page.goto('/#/journal/water-base')
    await page.reload()
    if (await button(page, 'Понятно').isVisible()) await button(page, 'Понятно').click()

    await button(page, 'Доработать').click()
    await page.getByText('Настроить вручную', { exact: true }).click()
    await page.getByRole('combobox', { name: 'Что изменить', exact: true }).selectOption('waterPlan')
    await page.getByRole('combobox', { name: 'Плановая вода для пробы' }).selectOption('other')
    await page.screenshot({ path: info.outputPath('water-trial-1-plan.png') })
    await button(page, 'Создать пробу с другой водой').click()
    await expect(page.getByRole('timer')).toHaveText('0:00')
    await expect(page.getByText('Плановая вода · Другая вода', { exact: true })).toBeVisible()
    await expect(chooser(page)).toHaveValue('')
    await chooser(page).selectOption('profile:other')
    await page.screenshot({ path: info.outputPath('water-trial-2-actual.png') })
    await button(page, 'Старт').click()
    await finish(page)
    const trialUrl = page.url()
    const [trial, original] = await logs(page)
    expect(original).toEqual(before)
    expect(trial).toMatchObject({
      doseG: plan.doseG, waterG: plan.waterG, tempC: plan.tempC, steps: plan.steps,
      waterSnapshot: target, waterTrialTarget: target,
    })

    await page.evaluate(key => localStorage.removeItem(key), WATER_KEY)
    await page.reload()
    await page.getByText('Сравнить с исходной чашкой', { exact: true }).click()
    await expect(page.getByText(/Записаны разные профили воды/)).toContainText('Одна проба не объясняет разницу во вкусе.')
    await expect(page.getByRole('row', { name: /Вода Фильтр Другая вода/ })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await page.screenshot({ path: info.outputPath('water-trial-3-comparison.png') })

    await button(page, 'Повторить').click()
    await button(page, 'Сохранить удачный план').click()
    await expect(page.getByRole('timer')).toHaveText('0:00')
    const repeatUrl = page.url()
    const readRecipes = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!))
    const afterSave = await readRecipes()
    expect(afterSave[0].waterPlan).toEqual(target)
    expect(afterSave[0]).not.toHaveProperty('waterTrialTarget')
    await page.goto(trialUrl)
    await button(page, 'Сохранить удачный план').click()
    await expect(page).toHaveURL(repeatUrl)
    expect(await readRecipes()).toEqual(afterSave)
    await page.close()
    const reopened = await context.newPage()
    await reopened.goto('/#/recipes')
    const name = afterSave[0].title
    await reopened.getByText(name, { exact: true }).click()
    await expect(reopened).toHaveURL(repeatUrl)
    await expect(reopened.getByRole('timer')).toHaveText('0:00')
    await expect(reopened.getByText('Плановая вода · Другая вода', { exact: true })).toBeVisible()
    await expect(chooser(reopened)).toHaveValue('')
    await reopened.screenshot({ path: info.outputPath('water-trial-4-repeat.png') })
  })
}

test('Switch logs explicitly selected water without changing the saved plan or valve steps', async ({ page, context, request }) => {
  expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
  await page.setViewportSize({ width: 320, height: 740 })
  const steps = [
    { duration: 60, pourTo: 250, valve: 'closed', note: 'Выдержать' },
    { duration: 60, pourTo: 250, valve: 'open', note: 'Слить' },
  ]
  const switchRecipe = { ...recipe, id: 'switch-cup', title: 'Switch', method: 'hario-switch', steps, waterPlan: water }
  await page.goto('/')
  await page.evaluate(({ key, switchRecipe, profiles }) => {
    localStorage.setItem(key, JSON.stringify(profiles))
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify([switchRecipe]))
  }, { key: WATER_KEY, switchRecipe, profiles })
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  await context.setOffline(true)
  await page.goto('/#/brew/switch-cup')
  await page.reload()
  if (await button(page, 'Понятно').isVisible()) await button(page, 'Понятно').click()

  await expect(page.getByText(/^Плановая вода · Фильтр/)).toBeVisible()
  await expect(chooser(page)).toHaveValue('')
  await chooser(page).selectOption('profile:other')
  await expect(page.getByRole('timer')).toHaveText('0:00')
  await expect(page.locator('.steps li')).toContainText([/Выдержать.*закрой вручную/, /Слить.*открой вручную/])
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  await page.clock.install()
  await button(page, 'Старт').click()
  const active = page.locator('.steps [aria-current="step"]')
  await expect(active).toContainText('Клапан: закрой вручную')
  await page.clock.fastForward(61_000)
  await expect(active).toContainText('Клапан: открой вручную')
  await finish(page)

  await expect(page.getByText('Вода чашки · Другая вода', { exact: true })).toBeVisible()
  const [cup] = await logs(page)
  expect(cup).toMatchObject({ method: 'hario-switch', steps, waterSnapshot: { name: 'Другая вода' } })
  expect(cup.waterPlan).toEqual(water)
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!))).toEqual([switchRecipe])
  await page.goto('/#/brew/switch-cup')
  await expect(chooser(page)).toHaveValue('')
  await expect(page.getByRole('timer')).toHaveText('0:00')
})

const repeatA = { name: 'План A', gh: 0, alkalinity: 25 }
const repeatB = { name: 'Чашка B', gh: 35, alkalinity: 12 }
for (const scenario of ['trial-actual','trial-target','ordinary-actual','switch-plan','matched','planned-only','recorded-only','unknown','partial','stale','route-changed'] as const) {
  test(`repeat water choice: ${scenario}`, async ({ page, context }, info) => {
    await page.setViewportSize({ width: scenario === 'trial-target' ? 320 : 390, height: 844 })
    const planned = scenario === 'recorded-only' || scenario === 'unknown' ? undefined : repeatA
    const actual = scenario === 'planned-only' || scenario === 'unknown' ? undefined
      : scenario === 'matched' ? repeatA : scenario === 'partial' ? { name: repeatA.name, gh: repeatA.gh } : repeatB
    const isSwitch = scenario === 'switch-plan'
    const cup: BrewLog = { ...legacy, id: 'repeat-source', title: 'Исходная чашка', doseG: 17, waterG: 270, tempC: 92,
      method: isSwitch ? 'hario-switch' : 'v60',
      steps: isSwitch ? [{ duration: 90, pourTo: 270, valve: 'closed' }, { duration: 45, pourTo: 270, valve: 'open' }] : [{ duration: 135, pourTo: 270 }],
      grind: { size: 'medium' }, waterPlan: planned, waterSnapshot: actual,
      ...(scenario.startsWith('trial-') ? { waterTrialTarget: repeatA } : {}) }
    await context.addInitScript(cup => {
      if (localStorage.getItem('brewmate.logs.v1') !== null) return
      localStorage.setItem('brewmate.logs.v1', JSON.stringify([cup]))
      localStorage.setItem('brewmate.recipes.v1', '[]')
    }, cup)
    await page.goto('/#/journal/repeat-source')
    const notice = button(page, 'Понятно')
    if (await notice.isVisible()) await notice.click()
    if (scenario.startsWith('trial-')) await button(page, 'Повторить').click()
    if (scenario === 'trial-target') {
      // A failed note must be resolved before opening a picker that can commit a repeat.
      await page.evaluate(() => {
        const original = Storage.prototype.setItem
        Storage.prototype.setItem = function(key, value) {
          if (key === 'brewmate.logs.v1') throw new DOMException('fixture', 'QuotaExceededError')
          return original.call(this, key, value)
        }
      })
      await page.locator('#log-notes').fill('Незавершённая заметка')
      await expect(page.getByText(/Заметка не сохранена/)).toBeVisible()
    }
    const repeat = button(page, scenario.startsWith('trial-') ? 'Сохранить удачный план' : 'Создать рецепт')
    await expect(repeat).toBeVisible()
    const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))
    const original = await logs(page)
    await repeat.click()
    const dialog = page.getByRole('dialog', { name: 'Какую воду взять для повтора?' })
    if (scenario === 'trial-target') {
      await expect(dialog).toHaveCount(0)
      await expect(page.getByText(/Сначала сохраните или сбросьте черновик заметки/)).toBeVisible()
      await expect(page.locator('#log-notes')).toHaveValue('Незавершённая заметка')
      expect(await stored()).toEqual([])
      expect(await logs(page)).toEqual(original)
      await button(page, 'Сбросить черновик заметки').click()
      await expect(page.locator('#log-notes')).toHaveValue('')
      await expect(page.getByText(/Сначала сохраните или сбросьте/)).toHaveCount(0)
      await repeat.click()
    }
    const needsChoice = ['trial-actual','trial-target','ordinary-actual','switch-plan','stale','route-changed'].includes(scenario)
    if (needsChoice) {
      await expect(dialog).toBeVisible()
      await expect(dialog.getByRole('button', { name: 'Отмена', exact: true })).toBeFocused()
      expect(await stored()).toEqual([])
      expect(await logs(page)).toEqual(original)
      await expect(dialog.getByRole('button', { name: /^Вода чашки: Чашка B/ })).toBeVisible()
      await expect(dialog.getByRole('button', { name: /^(План|Цель пробы): План A/ })).toBeVisible()
      if (scenario === 'trial-target') {
        await expect(dialog.getByRole('button', { name: /^Цель пробы:/ })).toBeVisible()
        await dialog.getByRole('button', { name: 'Отмена', exact: true }).click()
        await expect(dialog).toHaveCount(0)
        await expect(repeat).toBeFocused()
        await expect(page.locator('#log-notes')).toHaveValue('')
        expect(await stored()).toEqual([])
        await repeat.click()
        await expect(dialog).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(dialog).toHaveCount(0)
        expect(await stored()).toEqual([])
        await repeat.click()
        await expect(dialog).toBeVisible()
        await expect(dialog.getByRole('button', { name: 'Отмена', exact: true })).toBeFocused()
        await page.screenshot({path: info.outputPath('repeat-water-choice-320.png')})
      }
      if (scenario === 'route-changed') {
        await page.goto('/#/journal')
        await expect(dialog).toHaveCount(0)
        expect(await stored()).toEqual([])
        await page.goto('/#/journal/repeat-source')
        await expect(dialog).toHaveCount(0)
        await repeat.click()
        await expect(dialog).toBeVisible()
      }
      if (scenario === 'stale') {
        const other = await context.newPage()
        await other.goto('/')
        await other.evaluate(() => {
          const entries = JSON.parse(localStorage.getItem('brewmate.logs.v1')!)
          entries[0].waterSnapshot = { name: 'Чашка C' }
          localStorage.setItem('brewmate.logs.v1', JSON.stringify(entries))
        })
        await other.close()
        await dialog.getByRole('button', { name: /^Вода чашки:/ }).click()
        await expect(dialog.getByRole('alert')).toBeVisible()
        await expect(dialog).toBeVisible()
        expect(await stored()).toEqual([])
        return
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width)
      const choice = dialog.getByRole('button', { name: scenario === 'trial-target' || scenario === 'switch-plan' ? /^(План|Цель пробы):/ : /^Вода чашки:/ })
      // A repeated event on the same button must not create another saved recipe.
      await choice.evaluate((element: HTMLButtonElement) => { element.click(); element.click() })
    } else await expect(dialog).toHaveCount(0)
    await expect(page.getByRole('timer')).toHaveText('0:00')
    await expect(chooser(page)).toHaveValue('')
    const saved = await stored()
    expect(saved).toHaveLength(1)
    const selected = ['trial-actual','ordinary-actual','recorded-only','route-changed'].includes(scenario) ? repeatB
      : scenario === 'unknown' ? undefined : repeatA
    expect(saved[0].waterPlan).toEqual(selected)
    expect(saved[0]).toMatchObject({ doseG: cup.doseG, waterG: cup.waterG, tempC: cup.tempC, grind: cup.grind, steps: cup.steps,method:cup.method })
    expect(saved[0]).not.toHaveProperty('waterTrialTarget')
    expect(saved[0]).not.toHaveProperty('waterSnapshot')
    expect(await logs(page)).toEqual(original)
    if (selected) await expect(page.locator('.timer-summary')).toContainText('Плановая вода · ' + selected.name)
    if (scenario === 'planned-only') await expect(page.getByText('Вода исходной чашки · не указана', { exact: true })).toBeVisible()
    if (scenario === 'partial') await expect(page.getByText(/Недостаточно данных, чтобы сопоставить/)).toBeVisible()
    await expect(button(page, 'Старт')).toBeEnabled()
  })
}

test('repeat water choice: A/B comparison cannot bypass the picker', async ({page, context}) => {
  const first: BrewLog = { ...legacy, id:'compare-a', title:'Первая чашка', waterSnapshot:repeatA }
  const second: BrewLog = { ...legacy, id:'compare-b', title:'Вторая чашка', waterPlan:repeatA, waterSnapshot:repeatB, tempC:92 }
  await context.addInitScript(cups => {
    if (localStorage.getItem('brewmate.logs.v1') === null) localStorage.setItem('brewmate.logs.v1', JSON.stringify(cups))
  }, [first,second])
  await page.goto('/#/journal')
  if (await button(page,'Понятно').isVisible()) await button(page,'Понятно').click()
  await button(page,'Сравнить чашки').click()
  await page.getByRole('combobox',{name:'Первая чашка',exact:true}).selectOption(first.id)
  await page.getByRole('combobox',{name:'Вторая чашка',exact:true}).selectOption(second.id)
  await button(page,'Повторить план Б').click()
  const dialog=page.getByRole('dialog',{name:'Какую воду взять для повтора?'})
  await expect(dialog).toBeVisible()
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')??'[]'))).toEqual([])
  await dialog.getByRole('button',{name:/^Вода чашки:/}).click()
  await expect(page.getByRole('timer')).toHaveText('0:00')
  await expect(chooser(page)).toHaveValue('')
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')??'[]'))).toMatchObject([{ waterPlan:repeatB,tempC:second.tempC }])
  expect(await logs(page)).toEqual([first,second])
})


test('repeat water choice: a delayed series choice rechecks the verdict and never saves an excluded cup', async ({page,context}) => {
  const water = {...repeatB, tds:85}
  const grinder = {id:'comandante-c40',label:'Дом',profileId:'01234567-1234-4321-8123-456789abcdef'}
  const first: BrewLog = {...legacy,id:'series-a',recipeId:'recipe-a',title:'Исходная',beanId:'lot',beanRoastDate:'2026-05-01',
    doseG:15,waterSnapshot:water,grind:{size:'medium',setting:'23 клика',grinder}}
  const second: BrewLog = {...first,id:'series-b',recipeId:'recipe-b',title:'Проба',doseG:16,createdAt:100,startedAt:10,waterPlan:repeatA}
  await context.addInitScript(({first,second})=>{
    if(localStorage.getItem('brewmate.logs.v1')!==null)return
    localStorage.setItem('brewmate.logs.v1',JSON.stringify([first,second]))
    localStorage.setItem('brewmate.trial-source.v1.'+second.recipeId,JSON.stringify([first.id,first.createdAt]))
    localStorage.setItem('brewmate.decision.v1.'+JSON.stringify([first.id,first.createdAt]),'Доработать')
    localStorage.setItem('brewmate.decision.v1.'+JSON.stringify([second.id,second.createdAt]),'Повторить')
  },{first,second})
  await page.goto('/#/journal/series-a')
  if(await button(page,'Понятно').isVisible())await button(page,'Понятно').click()
  await page.locator('summary').filter({hasText:'Серия V60'}).click()
  await button(page,'Открыть план на завтра').click()
  const dialog=page.getByRole('dialog',{name:'Какую воду взять для повтора?'})
  await expect(dialog).toBeVisible()
  const other=await context.newPage()
  await other.goto('/')
  await other.evaluate(second=>localStorage.setItem('brewmate.decision.v1.'+JSON.stringify([second.id,second.createdAt]),'Не повторять'),second)
  await other.close()
  await dialog.getByRole('button',{name:/^Вода чашки:/}).click()
  await expect(dialog.getByRole('alert')).toContainText('Серия изменилась')
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')??'[]'))).toEqual([])
  expect(await logs(page)).toEqual([first,second])
})

for (const width of [320, 390]) test(`inline water knowledge optional mineral help · ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 844 })
  const original = JSON.stringify([{ ...recipe, waterTdsBand: 'low' }])
  await page.addInitScript(raw => {
    if (localStorage.getItem('brewmate.recipes.v1') === null) localStorage.setItem('brewmate.recipes.v1', raw)
  }, original)
  await page.goto('/#/brew/v60/edit')
  const editor = page.locator('.recipeEditor')
  const expand = editor.getByRole('button', { name: 'Изменить воду' })
  if (await expand.isVisible()) await expand.click()
  const snapshot = () => page.evaluate(() => ({
    recipes: localStorage.getItem('brewmate.recipes.v1'), water: localStorage.getItem('brewmate.water-profiles.v1'),
    logs: localStorage.getItem('brewmate.logs.v1'),
  }))
  const before = await snapshot()
  expect(before.recipes).toBe(original); expect(before.water).toBeNull()
  const draft = editor.locator('.context-edit').filter({ has: page.getByLabel('Название воды') })
  const open = async () => { await editor.getByRole('button',{name:'Добавить воду',exact:true}).click(); await draft.getByLabel('Название воды').fill('Домашний осмос (QA)') }
  await open()
  const disclosure = draft.locator('details').filter({hasText:'Если знаешь состав'})
  const hint = disclosure.locator('[data-knowledge-rule="EK-W03"]')
  const gh = disclosure.getByLabel('GH · мг/л CaCO₃'), alk = disclosure.getByLabel('Щёлочность · мг/л CaCO₃')
  await expect(hint).toBeHidden()
  await disclosure.getByText('Если знаешь состав',{exact:true}).click()
  await expect(gh).toHaveValue(''); await expect(alk).toHaveValue('')
  await expect(hint).toBeVisible()
  await hint.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}))
  const bounds = await hint.boundingBox()
  expect(bounds).not.toBeNull()
  expect(bounds!.x).toBeGreaterThanOrEqual(0)
  expect(bounds!.x+bounds!.width).toBeLessThanOrEqual(width)
  expect(bounds!.y).toBeGreaterThanOrEqual(48)
  expect(bounds!.y+bounds!.height).toBeLessThan(780)
  await page.screenshot({path:info.outputPath('water-help.png')})
  await expect(hint).toContainText('не замер воды в чашке')
  await expect(hint).toContainText('мг/л CaCO₃')
  await expect(hint).toContainText('измерь щёлочность (KH) с единицами')
  await gh.fill('0'); await expect(gh).toHaveValue('0'); await expect(alk).toHaveValue('')
  expect(await snapshot()).toEqual(before)
  await draft.getByRole('button',{name:'Отмена',exact:true}).click()
  expect(await snapshot()).toEqual(before)
  await open()
  await expect(hint).toBeHidden()
  await expect(draft.getByRole('button',{name:'Сохранить и выбрать',exact:true})).toBeEnabled()
  await draft.getByRole('button',{name:'Сохранить и выбрать',exact:true}).click()
  const profile = JSON.parse((await snapshot()).water!)[0]
  expect(profile).toEqual({id:expect.any(String),name:'Домашний осмос (QA)'})
  await expect(editor.getByLabel('Плановая вода',{exact:true})).toHaveValue('profile:'+profile.id)
  expect((await snapshot()).recipes).toBe(before.recipes)
  expect((await snapshot()).logs).toBe(before.logs)
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
})
