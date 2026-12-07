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
