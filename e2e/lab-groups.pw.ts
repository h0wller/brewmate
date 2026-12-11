import { expect, test } from '@playwright/test'

test('live Lab exposes its existing tools in three labelled keyboard groups at 320px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto('/#/lab')
  const main = page.getByRole('main')
  await expect(main.getByRole('heading', { name: 'Лаборатория', exact: true })).toBeVisible()
  const groups = [
    ['Чашка', 'Каппинг'],
    ['Зерно и помол', 'Зерно', 'Моя кофемолка', 'Анализ помола'],
    ['Служебные инструменты', 'Настройки', 'AI-тест', 'Настройки AI'],
  ]
  await expect(main.getByRole('region')).toHaveCount(groups.length)
  for (const [heading, ...tools] of groups) {
    const group = main.getByRole('region', { name: heading, exact: true })
    await expect(group.getByRole('button')).toHaveCount(tools.length)
    for (const label of tools) {
      const button = group.getByRole('button', { name: label, exact: true })
      await expect(button).toBeVisible()
      const box = await button.boundingBox()
      expect(box?.width).toBeGreaterThanOrEqual(44)
      expect(box?.height).toBeGreaterThanOrEqual(44)
    }
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  const cup = main.getByRole('button', { name: 'Каппинг', exact: true })
  await cup.focus()
  await page.keyboard.press('Tab')
  await expect(main.getByRole('button', { name: 'Зерно', exact: true })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/#\/beans$/)
})
