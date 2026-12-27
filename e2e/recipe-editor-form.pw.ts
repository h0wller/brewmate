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
