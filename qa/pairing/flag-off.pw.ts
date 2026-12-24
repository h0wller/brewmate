import { expect, test } from '@playwright/test'

/* Без VITE_BM_PAIRING=1 relay выключен: секции нет, прямой экран ничего не делает,
   и ни один запрос к /api/pairing не уходит. */
test('QR relay is hidden and makes no requests without VITE_BM_PAIRING', async ({ page }) => {
  const pairingRequests: string[] = []
  page.on('request', request => {
    if (request.url().includes('/api/pairing')) pairingRequests.push(request.url())
  })

  await page.goto('/#/settings')
  await expect(page.getByRole('heading', { name: 'Настройки', exact: true })).toBeVisible()
  await expect(page.getByText('Подключить второй телефон по QR')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Создать QR для подключения' })).toHaveCount(0)

  await page.goto('/#/pair/' + 'a'.repeat(32) + '/' + 'b'.repeat(32))
  await expect(page.locator('.pairing-error')).toContainText('Обмен по QR не настроен')
  await expect(page.getByRole('status').filter({ hasText: 'Журналы объединены' })).toHaveCount(0)

  expect(pairingRequests).toEqual([])
})
