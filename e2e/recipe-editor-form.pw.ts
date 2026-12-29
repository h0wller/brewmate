import { expect, test } from '@playwright/test'

// The compact form exists only in the production look: VITE_BM_RECIPE_STUDY=1.
test.skip(process.env.VITE_BM_RECIPE_STUDY !== '1', 'study build only')

// A transferred recipe: its grinder differs from the one in today's profile.
const theirs = { id: 'eureka-drogheria', label: 'Eureka Drogheria MCD4' }
const mine = { id: 'comandante-c40', label: 'Дом', profileId: '01234567-1234-4321-8123-456789abcdef' }
const recipe = (method: string) => ({
  id: 'r', title: 'Перенесённый', method, doseG: 15, waterG: 240, tempC: 0, createdAt: 1,
  grind: { grinder: theirs, setting: '6,5', size: 'medium' },
  waterPlan: { name: 'Вода дома' },
  steps: [
    { duration: 120, pourTo: 240, note: 'Настаивание', ...(method === 'hario-switch' ? { valve: 'closed' } : {}) },
    { duration: 60, pourTo: 240, note: 'Слив' },
  ],
})

for (const width of [320, 390]) for (const method of ['v60', 'hario-switch']) {
  test(`compact editor ${method} ${width}px guards amounts and keeps the transferred plan`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
    await page.addInitScript(({ r, mine }) => {
      if (localStorage.getItem('brewmate.recipes.v1')) return
      localStorage.setItem('brewmate.recipes.v1', JSON.stringify([r]))
      localStorage.setItem('brewmate.grinder.v1', JSON.stringify({ grinder: mine, calibration: { medium: '23 клика' } }))
    }, { r: recipe(method), mine })
    await page.goto('/#/brew/r/edit')
    const editor = page.locator('.recipeEditor')
    const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!)[0])
    const save = page.getByRole('button', { name: 'Сохранить', exact: true })
    const fits = () => page.evaluate(() => Math.max(document.documentElement.scrollWidth,
      ...[...document.querySelectorAll('.re-summary .chip')].map(chip => chip.scrollWidth > chip.clientWidth ? 9999 : 0)))

    await expect(editor.locator('.helptip')).toHaveCount(0)
    await expect(editor.getByText('Помол · 6,5')).toBeVisible()
    await expect(editor.getByText('Плановая вода · Вода дома')).toBeVisible()
    await expect(editor.getByText('Фактическую воду выбери перед стартом.')).toBeVisible()
    if (method === 'hario-switch') {
      await expect(editor.getByText('Клапан закрыт')).toBeVisible()
      await expect(editor.getByText('Клапан не указан')).toBeVisible()
    }
    expect(await fits()).toBeLessThanOrEqual(width)

    for (const [label, good] of [['Кофе, г', '15'], ['Вода, г', '240']]) {
      const amount = page.getByRole('textbox', { name: label, exact: true })
      for (const bad of ['', '0']) {
        await page.getByRole('button', { name: /связаны|независимы/ }).waitFor()
        await amount.fill(bad)
        await save.click()
        await expect(amount).toBeFocused()
        await expect(amount).toHaveAttribute('aria-invalid', 'true')
      }
      await amount.fill(good)
    }

    // A collapsed step with a bad duration opens itself and takes focus.
    await page.getByRole('button', { name: 'Изменить шаг 2' }).click()
    const duration = page.getByRole('textbox', { name: 'Шаг 2: секунды', exact: true })
    await duration.fill('')
    await page.getByRole('button', { name: 'Свернуть шаг 2' }).click()
    await expect(editor.getByText('время не указано')).toBeVisible()
    await save.click()
    await expect(duration).toBeFocused()
    await expect(duration).toHaveAttribute('aria-invalid', 'true')
    expect((await stored()).steps).toEqual(recipe(method).steps)
    await duration.fill('75')

    // Another grinder in the profile: the warning is open from the start.
    await expect(editor.getByText('В профиле другая кофемолка. Число в поле')).toBeVisible()
    await expect(page.getByLabel('Настройка', { exact: true })).toHaveValue('6,5')
    await page.getByRole('button', { name: 'Изменить воду' }).click()
    const waterSelect = page.getByLabel('Плановая вода', { exact: true })
    await expect(waterSelect).toBeVisible()
    await expect(waterSelect).toHaveCSS('appearance', 'none')
    await expect(waterSelect).toHaveCSS('color-scheme', 'dark')
    await expect(waterSelect).toHaveCSS('color', 'rgb(247, 245, 234)')
    await expect(waterSelect).toHaveCSS('background-color', 'rgb(37, 52, 46)')
    await waterSelect.scrollIntoViewIfNeeded()
    await page.screenshot({path: info.outputPath('editor-water-select.png')})
    expect(await fits()).toBeLessThanOrEqual(width)

    await page.getByLabel('Название', { exact: true }).fill('Изменённый')
    await save.click()
    await expect.poll(async () => (await stored()).title).toBe('Изменённый')
    const after = await stored()
    expect(after.grind).toEqual(recipe(method).grind)
    expect(after.waterPlan).toEqual(recipe(method).waterPlan)
    expect(after.tempC).toBe(0)
    expect(after.steps.map((s: { duration: number }) => s.duration)).toEqual([120, 75])
  })
}

for (const width of [320, 390]) {
  test(`compact Moccamaster editor ${width}px distinguishes planned from actual water`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
    await page.addInitScript(r => {
      if (!localStorage.getItem('brewmate.recipes.v1')) localStorage.setItem('brewmate.recipes.v1', JSON.stringify([r]))
    }, recipe('moccamaster'))
    await page.goto('/#/brew/r/edit')
    const editor = page.locator('.recipeEditor')
    await expect(editor.getByText('Плановая вода · Вода дома')).toBeVisible()
    await expect(editor.getByText('Этот метод не записывает фактическую воду.')).toBeVisible()
    await expect(editor.getByText('Фактическую воду выбери перед стартом.')).toHaveCount(0)
    await page.getByRole('button', { name: 'Изменить воду' }).click()
    await expect(page.getByLabel('Плановая вода', { exact: true })).toBeVisible()
    await expect(editor.getByText('Этот метод не записывает фактическую воду.')).toBeVisible()
    await page.getByRole('button', { name: 'Свернуть воду' }).click()
    await page.getByLabel('Название', { exact: true }).fill('Сохранённый план Moccamaster')
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
    const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!)[0])
    await expect.poll(async () => (await stored()).title).toBe('Сохранённый план Moccamaster')
    expect((await stored()).waterPlan).toEqual(recipe('moccamaster').waterPlan)
  })
}

// Follow the same timer -> settings entry the owner uses. Contrast is based on
// computed foreground/background in both states, not class names alone.
for (const width of [320, 390]) for (const colorScheme of ['light', 'dark'] as const) {
  test(`timer settings preserve palette and readable ratio toggle ${width}px ${colorScheme}`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
    await page.emulateMedia({ colorScheme })
    const r = { id: 'r', title: 'V60 · Проверка редактора', method: 'v60', doseG: 15, waterG: 240, tempC: 93, createdAt: 1,
      steps: [{ duration: 40, pourTo: 45, note: 'Блуминг' }, { duration: 140, pourTo: 240, note: 'Заливка' }] }
    await page.addInitScript(r => {
      if (!localStorage.getItem('brewmate.recipes.v1')) localStorage.setItem('brewmate.recipes.v1', JSON.stringify([r]))
    }, r)
    await page.goto('/#/brew/r')
    const consent = page.getByRole('button', { name: 'Понятно', exact: true })
    if (await consent.isVisible()) await consent.click()
    const edit = page.getByRole('button', { name: /Изменить рецепт/ })
    await expect(edit).toBeVisible()
    const button = await edit.boundingBox()
    expect(button!.height).toBeGreaterThanOrEqual(44)
    expect(button!.width).toBeGreaterThanOrEqual(44)
    // Secondary utility should be sized to its text, not the flexible header column.
    const contentWidth = await edit.evaluate(el => {
      const range = document.createRange(); range.selectNodeContents(el)
      const style = getComputedStyle(el)
      return range.getBoundingClientRect().width + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
        + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth)
    })
    expect(button!.width).toBeLessThanOrEqual(Math.max(44, contentWidth) + 2)
    const bodyPalette = () => page.locator('body').evaluate(el => [getComputedStyle(el).backgroundColor, getComputedStyle(el).color])
    const palette = await bodyPalette()
    const stored = () => page.evaluate(() => localStorage.getItem('brewmate.recipes.v1'))
    const raw = await stored()
    await page.getByRole('button', { name: 'Указать настройку', exact: true }).click()
    await expect(page.locator('.recipeEditor')).toBeVisible()
    expect(await bodyPalette()).toEqual(palette)
    const contrast = async () => page.getByRole('button', { name: /Доза и вода (связаны|независимы)/ }).evaluate(el => {
      const style = getComputedStyle(el)
      const luminance = (color: string) => {
        const rgb = color.match(/\d+(?:\.\d+)?/g)!.slice(0, 3).map(Number)
        return rgb.map(v => v / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
          .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0)
      }
      const l = [luminance(style.color), luminance(style.backgroundColor)].sort((a, b) => b - a)
      return (l[0] + 0.05) / (l[1] + 0.05)
    })
    const lock = page.getByRole('button', { name: /Доза и вода связаны/ })
    await expect(lock).toHaveAttribute('aria-pressed', 'true')
    expect(await contrast()).toBeGreaterThanOrEqual(4.5)
    await lock.click()
    const unlocked = page.getByRole('button', { name: /Доза и вода независимы/ })
    await expect(unlocked).toHaveAttribute('aria-pressed', 'false')
    expect(await contrast()).toBeGreaterThanOrEqual(4.5)
    await unlocked.click()
    await expect(lock).toHaveAttribute('aria-pressed', 'true')
    expect(await stored()).toBe(raw)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  })
}

for (const width of [320, 390]) for (const complete of [false, true]) {
  test(`V60 water · ${complete ? 'complete' : 'step exceeds total'} · ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
    const plan = {
      id: 'pv', title: 'V60 Светлый', method: 'v60', doseG: 15, waterG: 250, tempC: 93, createdAt: 1,
      steps: [{ duration: 40, pourTo: 50 }, { duration: 100, pourTo: 250 }],
      ...(complete ? { grind: { grinder: mine, size: 'medium', setting: '23 клика' } } : {}),
    }
    await page.addInitScript(({ plan, mine }) => {
      if (localStorage.getItem('brewmate.recipes.v1') !== null) return
      localStorage.setItem('brewmate.recipes.v1', JSON.stringify([plan]))
      localStorage.setItem('brewmate.grinder.v1', JSON.stringify({ grinder: mine, calibration: {} }))
    }, { plan, mine })
    const raw = () => page.evaluate(() => localStorage.getItem('brewmate.recipes.v1'))
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const warning = page.getByText('Шаг 2 — до 250 г, а всего воды 220 г.', { exact: false })
    const openTimer = async () => {
      await button('Сохранить').click()
      await page.getByText(plan.title, { exact: true }).click()
      await expect(button('Старт')).toBeVisible()
    }
    await page.goto('/#/brew/pv/edit')
    await expect(button('Сохранить')).toBeVisible()
    await expect(warning).toHaveCount(0)
    if (!complete) {
      await button('🔗 Доза и вода связаны').click()
      await page.getByLabel('Вода, г', { exact: true }).fill('220')
      expect(await raw()).toBe(JSON.stringify([plan]))
      await page.screenshot({ path: info.outputPath('editor.png'), fullPage: true })
      await expect(warning).toContainText('До веса, г')
      await openTimer()
      const before = await raw()
      await expect(warning).toBeVisible()
      await page.screenshot({ path: info.outputPath('before-start.png'), fullPage: true })
      await button('Проверить воду').click()
      await button('Изменить шаг 2').click()
      const target = page.getByLabel('Шаг 2: вес, г', { exact: true })
      await expect(target).toHaveValue('250')
      await target.fill('220')
      await expect(warning).toHaveCount(0)
      expect(await raw()).toBe(before)
    }
    await openTimer()
    const saved = await raw()
    const [recipe] = JSON.parse(saved!)
    expect(recipe.waterG).toBe(complete ? 250 : 220)
    expect(recipe.steps[1].pourTo).toBe(recipe.waterG)
    expect(recipe.grind).toEqual(plan.grind)
    await expect(page.getByText(/Шаг \d+ — до .*а всего воды/)).toHaveCount(0)
    await expect(button('Проверить воду')).toHaveCount(0)
    await button('Старт').click()
    await expect(button('Пауза')).toBeVisible()
    expect(await raw()).toBe(saved)
    await page.screenshot({ path: info.outputPath('running.png'), fullPage: true })
  })
}
