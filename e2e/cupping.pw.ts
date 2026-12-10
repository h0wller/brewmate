import { expect, test } from '@playwright/test'

test.use({ viewport: { width: 390, height: 844 } })

test.beforeEach(async ({ page, request }) => {
  const response = await request.post('/__e2e/switch', { data: { version: 'v1' } })
  expect(response.ok()).toBe(true)
  await page.goto('/#/cupping')
  await page.getByRole('button', { name: 'Новый каппинг' }).press('Enter')
})

test('the cupping title has a visible label that focuses its input', async ({ page }) => {
  const title = page.getByRole('textbox', { name: 'Название', exact: true })
  await expect(title).toBeVisible()
  await page.getByText('Название', { exact: true }).click()
  await expect(title).toBeFocused()
})

test('the selected cupping form is exposed and can be changed with the keyboard', async ({ page }) => {
  const sca = page.getByRole('button', { name: 'SCA', exact: true })
  const coe = page.getByRole('button', { name: 'CoE', exact: true })
  await expect(sca).toHaveAttribute('aria-pressed', 'true')
  await expect(coe).toHaveAttribute('aria-pressed', 'false')

  await coe.press('Space')
  await expect(coe).toBeFocused()
  await expect(sca).toHaveAttribute('aria-pressed', 'false')
  await expect(coe).toHaveAttribute('aria-pressed', 'true')

  await page.getByRole('button', { name: 'Создать', exact: true }).press('Enter')
  await expect(page.getByRole('heading', { level: 1, name: /· COE$/ })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { level: 1, name: /· COE$/ })).toBeVisible()
})
