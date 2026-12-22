import { expect, test, type Page } from '@playwright/test'

// Count visible actions across the whole current screen, including links outside the main card.
function actions(page: Page, name: RegExp) {
  return page.getByRole('button', { name }).or(page.getByRole('link', { name }))
}

test.use({ viewport: { width: 320, height: 760 } })

test('Lab has a single entry to classic cupping', async ({ page }) => {
  await page.goto('/#/lab')
  await expect(page.getByRole('heading', { name: 'Лаборатория' })).toBeVisible()
  const cupping = actions(page, /каппинг|классический SCA/i)
  await expect(cupping).toHaveCount(1)
  await cupping.click()
  await expect(page).toHaveURL(/#\/cupping$/)
  const classic = page.getByRole('radio', { name: 'Классический SCA' })
  await expect(classic).toHaveCount(1)
  await classic.click()
  await expect(classic).toBeChecked()
})

test('one new recipe action per screen, independent of starter and repeat shortcuts', async ({ page }) => {
  const create = actions(page, /^(?:новый рецепт|создать (?:свой |новый )?рецепт|добавить рецепт)$/i)
  const nav = page.getByRole('navigation', { name: 'Основная навигация' })
  const recipes = nav.getByRole('button', { name: 'Рецепты', exact: true })
  await page.goto('/#/')
  await expect(recipes).toHaveCount(1)
  await expect(nav.getByRole('button', { name: 'Заварить', exact: true })).toHaveCount(0)
  await recipes.press('Enter')
  await expect(page).toHaveURL(/#\/recipes$/)
  await expect(page.getByRole('heading', { name: 'Рецепты', exact: true })).toBeFocused()
  await expect(recipes).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('button', { name: 'Старт', exact: true })).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem('brewmate.recipes.v1'))).toBeNull()
  await expect(page.getByRole('region', { name: 'Начни с первой чашки' })).toBeVisible()
  await expect(create).toHaveCount(1)
  await create.click()
  await expect(page).toHaveURL(/#\/brew\/new$/)

  await page.evaluate(() => {
    const plan = { id: 'plan', title: 'Утро', method: 'v60', doseG: 15, waterG: 250, tempC: 93,
      steps: [{ duration: 180, pourTo: 250 }], createdAt: 1 }
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify([plan]))
    localStorage.setItem('brewmate.beans.v1', JSON.stringify([{ id: 'lot', name: 'Кения', createdAt: 1 }]))
    localStorage.setItem('brewmate.logs.v1', JSON.stringify([{ ...plan, id: 'cup', startedAt: 1, durationS: 180 }]))
  })
  await page.goto('/#/')
  const saved = await page.evaluate(() => localStorage.getItem('brewmate.recipes.v1'))
  await recipes.click()
  await expect(page).toHaveURL(/#\/recipes$/)
  await page.reload()
  await expect(page.getByText('Утро', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('brewmate.recipes.v1'))).toBe(saved)
  await expect(create).toHaveCount(1)
  await create.click()
  await expect(page).toHaveURL(/#\/brew\/new$/)

  await page.goto('/#/beans/lot')
  await page.getByRole('button', { name: 'V60', exact: true }).click()
  await page.getByLabel('Своя доза, г').fill('15')
  await expect(create).toHaveCount(1)

  await page.goto('/#/journal/cup')
  await expect(page.getByRole('heading', { name: 'Утро', exact: true })).toBeVisible()
  await expect(create).toHaveCount(1)
})
