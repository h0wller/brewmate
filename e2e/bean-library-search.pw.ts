import { expect, test } from '@playwright/test'

test.use({ viewport: { width: 320, height: 640 } })

const beans = [
  { id: 'bm09-one', name: 'Сидамо', origin: 'Эфиопия', process: 'Мытая', createdAt: 1 },
  { id: 'bm09-two', name: 'Серрадо', origin: 'Бразилия', process: 'Натуральная', createdAt: 2 },
  { id: 'bm09-three', name: 'Декаф', createdAt: 3 },
]

test('searches the real library without changing records, preserving open and delete actions', async ({ page }) => {
  await page.addInitScript(records => localStorage.setItem('brewmate.beans.v1', JSON.stringify(records)), beans)
  await page.goto('/#/beans')
  const search = page.getByRole('searchbox', { name: 'Поиск зерна' })
  await expect(search).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  const firstBean = page.getByText('Сидамо', { exact: true })
  const secondBean = page.getByText('Серрадо', { exact: true })
  const thirdBean = page.getByText('Декаф', { exact: true })

  for (const query of [' СИДАМ ', 'фиопия', 'МЫТАЯ']) {
    await search.fill(query)
    await expect(firstBean).toBeVisible()
    await expect(secondBean).toHaveCount(0)
    await expect(thirdBean).toHaveCount(0)
  }
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.beans.v1')!))).toEqual(beans)

  await search.fill('несуществующее зерно')
  await expect(page.getByRole('main').getByRole('status')).toHaveText('Ничего не найдено')
  await expect(page.getByText('Добавь первое зерно 🫘')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Добавить зерно' })).toBeVisible()

  await search.fill('')
  await expect(firstBean).toBeVisible()
  await expect(secondBean).toBeVisible()
  await expect(thirdBean).toBeVisible()

  await search.fill('Бразилия')
  await page.getByRole('button', { name: 'Удалить: Серрадо', exact: true }).click()
  await expect(page.getByRole('main').getByRole('status')).toHaveText('Ничего не найдено')
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.beans.v1')!))).toEqual([beans[0], beans[2]])
  await search.fill('декаф')
  await page.getByRole('button', { name: /^Декаф/ }).press('Enter')
  await expect(page).toHaveURL(/#\/beans\/bm09-three$/)
})

test('empty library offers the existing add action rather than a no-match state', async ({ page }) => {
  await page.goto('/#/beans')
  await expect(page.getByText('Добавь первое зерно 🫘')).toBeVisible()
  await expect(page.getByText('Ничего не найдено')).toHaveCount(0)
  await expect(page.getByRole('searchbox', { name: 'Поиск зерна' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Добавить зерно' }).press('Enter')
  await expect(page).toHaveURL(/#\/beans\/[^/]+$/)
})
