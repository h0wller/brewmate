import { writeFile } from 'node:fs/promises'
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

for (const { screen, route, readyButton } of [
  { screen: 'recipes', route: '/#/', readyButton: 'Новый рецепт' },
  { screen: 'recipe editor', route: '/#/brew/new', readyButton: 'Сохранить' },
]) {
  test(`${screen} has no axe violations`, async ({ page }, testInfo) => {
    await page.goto(route)
    await expect(page.getByRole('button', { name: readyButton, exact: true })).toBeVisible()

    const results = await new AxeBuilder({ page }).analyze()
    const report = testInfo.outputPath('axe-results.json')
    await writeFile(report, JSON.stringify(results, null, 2))
    await testInfo.attach('axe-results', { path: report, contentType: 'application/json' })
    expect(results.violations.map(({ id, impact, nodes }) => ({
      id, impact, targets: nodes.map(({ target }) => target),
    }))).toEqual([])
  })
}

for (const width of [320, 390]) {
  test('recipe editor supports keyboard labels, converter disclosure and save at ' + width + 'px', async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await page.goto('/#/brew/new')
    const main = page.getByRole('main')
    await expect(main.getByRole('heading', { level: 1, name: 'Новый рецепт', exact: true })).toBeVisible()
    const title = main.getByRole('textbox', { name: 'Название', exact: true })
    const setting = main.getByRole('textbox', { name: 'Настройка', exact: true })
    await expect.soft(title).toBeVisible({ timeout: 1000 })
    await expect.soft(setting).toBeVisible({ timeout: 1000 })

    const toggle = main.getByRole('button', { name: /Перевести из другой кофемолки/ })
    await toggle.focus()
    await expect(toggle).toBeFocused()
    await expect.soft(toggle).toHaveAttribute('aria-expanded', 'false', { timeout: 1000 })
    await page.keyboard.press('Enter')
    const expanded = main.getByRole('button', { name: /Скрыть конвертер помола/ })
    await expect(expanded).toBeFocused()
    await expect.soft(expanded).toHaveAttribute('aria-expanded', 'true', { timeout: 1000 })
    const close = main.getByRole('button', { name: 'Закрыть конвертер', exact: true })
    await expect(close).toBeVisible()
    await close.focus()
    await page.keyboard.press('Enter')
    await expect.soft(toggle).toBeFocused({ timeout: 1000 })
    await expect(close).toHaveCount(0)

    // Use the existing placeholder to continue the RED run even if a field
    // has no useful accessible name yet.
    const titleInput = main.getByPlaceholder('V60 15 г')
    await titleInput.focus()
    await page.keyboard.type('Keyboard recipe ' + width)
    await expect(titleInput).toHaveValue('Keyboard recipe ' + width)
    const stepNote = main.getByRole('textbox', { name: 'Шаг 1: заметка' })
    await stepNote.focus()
    await expect(stepNote).toBeFocused()
    await expect.soft(stepNote).toBeInViewport({ ratio: 1, timeout: 1000 })
    const removeStep = main.getByRole('button', { name: 'Удалить шаг 1', exact: true })
    await removeStep.focus()
    await expect(removeStep).toBeFocused()
    await expect.soft(removeStep).toBeInViewport({ ratio: 1, timeout: 1000 })

    const save = main.getByRole('button', { name: 'Сохранить', exact: true })
    await save.focus()
    await expect(save).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/#\/$/)
    await expect(page.getByText('Keyboard recipe ' + width, { exact: true })).toBeVisible()
    const recipes = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))
    expect(recipes).toEqual(expect.arrayContaining([expect.objectContaining({ title: 'Keyboard recipe ' + width })]))
  })
}

test('J150-01: AI Test Bench exposes exactly one main landmark', async ({ page }, testInfo) => {
  await page.goto('/#/bench')
  await expect(page.getByRole('heading', { name: 'AI Test Bench', exact: true })).toBeVisible()
  await expect.soft(page.getByRole('main')).toHaveCount(1)
  await expect.soft(page.locator('main main')).toHaveCount(0)
  const results = await new AxeBuilder({ page }).analyze()
  const report = testInfo.outputPath('axe-bench.json')
  await writeFile(report, JSON.stringify(results, null, 2))
  await testInfo.attach('axe-bench', { path: report, contentType: 'application/json' })
  // This route has historical accessibility debt. Gate landmark regressions
  // introduced by the global main, without suppressing any rules in the scan.
  expect(results.violations.filter(({ id }) => id === 'landmark-one-main' ||
    id === 'landmark-main-is-top-level' || id === 'landmark-no-duplicate-main')).toEqual([])
})

test('J150-02: expanded calibration help is readable and retains the linked field name', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/#/brew/new')
  const help = page.getByRole('button', { name: 'Что такое Калибровка кофемолки?', exact: true })
  await help.click()
  const tip = page.getByRole('tooltip')
  await expect(tip).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Настройка', exact: true })).toBeVisible()
  const contrast = await tip.evaluate(el => {
    const rgb = (color: string) => (color.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number)
    const luminance = (color: string) => rgb(color).map(x => x / 255)
      .map(x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)
      .reduce((sum, x, i) => sum + x * [0.2126, 0.7152, 0.0722][i], 0)
    const style = getComputedStyle(el)
    const foreground = luminance(style.color)
    const background = luminance(style.backgroundColor)
    return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05)
  })
  expect.soft(contrast).toBeGreaterThanOrEqual(4.5)
  const results = await new AxeBuilder({ page }).analyze()
  const report = testInfo.outputPath('axe-calibration-open.json')
  await writeFile(report, JSON.stringify(results, null, 2))
  await testInfo.attach('axe-calibration-open', { path: report, contentType: 'application/json' })
  expect(results.violations.map(({ id, impact, nodes }) => ({
    id, impact, targets: nodes.map(({ target }) => target),
  }))).toEqual([])
})
