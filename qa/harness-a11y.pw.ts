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
