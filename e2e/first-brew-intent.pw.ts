import { expect, test } from '@playwright/test'

test('first brew offers two offline paths and previews pours without writing data', async ({ context, page, request }) => {
  const response = await request.post('/__e2e/switch', { data: { version: 'v1' } })
  expect(response.ok()).toBe(true)
  await page.setViewportSize({ width: 320, height: 844 })
  await page.goto('/#/')
  const card = page.getByRole('region', { name: 'Начни с первой чашки' })
  await expect(card).toBeVisible()
  await page.evaluate(async () => { await navigator.serviceWorker.ready })
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
  await context.setOffline(true)
  await page.reload()
  const prompt = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await prompt.isVisible()) await prompt.click()
  expect(await page.evaluate(() => navigator.onLine)).toBe(false)
  const snapshot = () => page.evaluate(() => Array.from({ length: localStorage.length }, (_, i) => {
    const key = localStorage.key(i)!
    return [key, localStorage.getItem(key)]
  }).sort())
  const before = await snapshot()
  await expect(card.getByRole('heading', { name: 'Заварить по готовому плану' })).toBeVisible()
  await expect(card.getByRole('heading', { name: 'Настроить всё вручную' })).toBeVisible()
  const plan = card.locator('details')
  await expect(plan).not.toHaveAttribute('open', '')
  await plan.getByText('Посмотреть шаги V60').press('Enter')
  await expect(plan.getByRole('listitem')).toHaveText([
    '0:00–0:45 · до 45 г', '0:45–1:30 · до 150 г', '1:30–3:00 · до 250 г',
  ])
  await expect(plan.locator('summary')).toBeFocused()
  expect(await snapshot()).toEqual(before)
  await plan.locator('summary').press('Space')
  await expect(plan.getByRole('list')).toBeHidden()

  await card.getByRole('button', { name: 'Создать свой рецепт' }).press('Enter')
  await expect(page).toHaveURL(/#\/brew\/new$/)
  await expect(page.getByLabel('Название', { exact: true })).toHaveValue('')
  await page.getByRole('button', { name: /Назад/ }).click()
  expect(await snapshot()).toEqual(before)

  await card.getByRole('button', { name: 'Начать с V60' }).press('Enter')
  await expect(page).toHaveURL(/#\/first-brew$/)
  await expect(page.getByLabel('Шаг 3: вес, г')).toHaveValue('250')
  expect(await snapshot()).toEqual(before)
  await page.getByRole('button', { name: /Назад/ }).click()
  await expect(card).toBeVisible()
  expect(await snapshot()).toEqual(before)
})
