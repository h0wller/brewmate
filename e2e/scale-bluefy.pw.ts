import { expect, test } from '@playwright/test'

test('scale pairing offers Bluefy only when an Apple mobile browser lacks Web Bluetooth', async ({ context }) => {
  const recipe = { id: 'scale-help', title: 'V60', method: 'v60', doseG: 15, waterG: 250,
    tempC: 93, steps: [{ duration: 45, pourTo: 250 }], createdAt: 1, updatedAt: 1 }
  for (const available of [false, true]) {
    const page = await context.newPage()
    await page.setViewportSize({ width: 390, height: 844 })
    try {
      await page.addInitScript(({ recipe, available }) => {
        Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'iPhone' })
        Object.defineProperty(navigator, 'bluetooth', { configurable: true,
          value: available ? { requestDevice: async () => { throw { name: 'NotFoundError' } } } : undefined,
        })
        localStorage.setItem('brewmate.recipes.v1', JSON.stringify([recipe]))
      }, { recipe, available })
      await page.goto('/#/brew/scale-help', { waitUntil: 'domcontentloaded' })
      const consent = page.getByRole('button', { name: 'Понятно', exact: true })
      if (await consent.isVisible()) await consent.click()
      const connect = page.getByRole('button', { name: /Подключить весы/ })
      const help = page.getByText('Весы на iPhone и iPad: через Bluefy', { exact: true })
      await expect(page.getByRole('button', { name: 'Старт', exact: true })).toBeVisible()
      if (available) {
        await expect(connect).toBeVisible()
        await expect(help).toHaveCount(0)
        await connect.click()
        const notSelected = page.getByRole('status').filter({ hasText: 'Весы не выбраны.' })
        await expect(notSelected).toBeVisible()
        await expect(connect).toBeEnabled()
        await expect(page.getByRole('button', { name: 'Старт', exact: true })).toBeEnabled()
        await connect.click()
        await expect(notSelected).toBeVisible()
        await page.getByRole('button', { name: 'Старт', exact: true }).click()
        await expect(page.getByRole('button', { name: 'Старт', exact: true })).toHaveCount(0)
      } else {
        await expect(connect).toHaveCount(0)
        await help.click()
        await expect(page.getByRole('link', { name: 'Bluefy', exact: true }))
          .toHaveAttribute('href', 'https://apps.apple.com/app/bluefy-web-ble-browser/id1492822055')
        await expect(page.getByText('Рецепты из Safari не появятся в Bluefy автоматически.', { exact: false })).toBeVisible()
        await expect(page.locator('.scaleBox code')).toHaveText(new URL(page.url()).origin + '/#/')
      }
    } finally { await page.close() }
  }
})
