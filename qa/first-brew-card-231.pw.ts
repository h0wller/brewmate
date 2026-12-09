import { expect, test } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'

for (const width of [320, 390]) {
  test(`starter card at ${width}px: native controls, distinct explicit actions and no writes`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto('/qa/first-brew-card-231/')
    const region = page.getByRole('region', { name: 'Начни с первой чашки' })
    await expect(region).toBeVisible()
    await expect(region.getByText(/15 г.*250 г.*93/)).toBeVisible()
    await expect(region.getByText(/пример/i)).toBeVisible()
    const start = region.getByRole('button', { name: 'Начать с V60', exact: true })
    const custom = region.getByRole('button', { name: 'Создать свой рецепт', exact: true })
    await expect(start).toBeVisible()
    await expect(custom).toBeVisible()
    await expect(page.getByTestId('actions')).toHaveText('[]')
    const storageBefore = await page.evaluate(() => Object.keys(localStorage))
    expect(storageBefore).toEqual([])
    for (const button of [start, custom]) {
      const b = await button.boundingBox()
      expect(b).not.toBeNull()
      expect(b!.height).toBeGreaterThanOrEqual(44)
      expect(b!.x).toBeGreaterThanOrEqual(0)
      expect(b!.x + b!.width).toBeLessThanOrEqual(width)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    const a11y = await new AxeBuilder({ page }).include('main').analyze()
    expect(a11y.violations).toEqual([])
    await page.keyboard.press('Tab')
    await expect(start).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('actions')).toHaveText('["starter"]')
    await page.keyboard.press('Tab')
    await expect(custom).toBeFocused()
    await page.keyboard.press('Space')
    await expect(page.getByTestId('actions')).toHaveText('["starter","custom"]')
    expect(await page.evaluate(() => Object.keys(localStorage))).toEqual(storageBefore)
    expect(errors).toEqual([])
  })
}
