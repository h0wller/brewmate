import { expect, test } from '@playwright/test'

const bean = { id: 'lot-a', name: 'Руанда', roastDate: '2026-12-01', createdAt: 10 }
const imported = {
  id: 'from-roaster', title: 'Рецепт V60 с пачки', method: 'v60', doseG: 15, waterG: 245, tempC: 92,
  steps: [{ duration: 45, pourTo: 40 }, { duration: 90, pourTo: 245 }], createdAt: 1,
}
const link = 'https://roaster.example/kivu'
test.use({ serviceWorkers: 'block' })

for (const stale of [false, true]) {
  test(`binds a saved V60 recipe to an exact lot${stale ? ' and will not open an edited source' : ' without duplicating it'}`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 844 })
    await page.addInitScript(({ bean, imported }) => {
      if (localStorage.getItem('brewmate.beans.v1')) return
      localStorage.setItem('brewmate.beans.v1', JSON.stringify([bean, { ...bean, id: 'same-name' }]))
      localStorage.setItem('brewmate.recipes.v1', JSON.stringify([imported]))
    }, { bean, imported })
    await page.goto('/#/brew/from-roaster/edit')
    await page.getByText('Источник: рецепт обжарщика', { exact: true }).click()
    await page.getByRole('combobox', { name: 'Зерно', exact: true }).selectOption(bean.id)
    await page.getByLabel('Ссылка на рецепт обжарщика').fill(link)
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
    await expect(page).toHaveURL(/#\/recipes$/)
    const pick = async (id: string) => {
      await page.goto('/#/beans/' + id)
      await page.getByRole('button', { name: 'V60', exact: true }).click()
      await page.getByRole('button', { name: '15 г', exact: true }).click()
    }
    const card = page.getByRole('region', { name: 'Рецепт обжарщика для этой партии' })
    await pick('same-name')
    await expect(card).toHaveCount(0)
    await pick(bean.id)
    await expect(card).toContainText('245 г воды · 92 °C')
    await expect(card.getByRole('link', { name: /Открыть источник/ })).toHaveAttribute('href', link)
    if (stale) await page.evaluate(() => {
      const recipes = JSON.parse(localStorage.getItem('brewmate.recipes.v1')!)
      recipes[0].tempC = 95
      localStorage.setItem('brewmate.recipes.v1', JSON.stringify(recipes))
    })
    await card.getByRole('button', { name: 'Заварить по рецепту обжарщика' }).click()
    if (stale) {
      await expect(page.getByRole('alert')).toContainText('Партия, рецепт или настройки изменились')
      await expect(page).toHaveURL(/#\/beans\/lot-a$/)
    } else {
      await expect(page).toHaveURL(/#\/brew\/from-roaster$/)
      await expect(page.getByRole('button', { name: 'Старт', exact: true })).toBeVisible()
      await expect(page.getByRole('timer')).toHaveText('0:00')
    }
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!).length)).toBe(1)
  })
}

test('stored setting survives a size edit but cannot bypass a changed grinder', async ({ page }) => {
  const grinder = { id: 'comandante-c40', label: 'Дом', profileId: '01234567-1234-4321-8123-456789abcdef' }
  await page.addInitScript(({ grinder, bean, imported }) => {
    localStorage.setItem('brewmate.grinder.v1', JSON.stringify({ grinder, calibration: {} }))
    localStorage.setItem('brewmate.beans.v1', JSON.stringify([bean]))
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify([{ ...imported, favorite: true, beanId: bean.id,
      beanRoastDate: bean.roastDate, grind: { grinder, setting: '23', size: 'medium' } }]))
  }, { grinder, bean, imported })
  await page.goto('/#/brew/new')
  await page.getByRole('combobox', { name: 'Зерно', exact: true }).selectOption(bean.id)
  await page.getByRole('button', { name: 'Взять настройки' }).click()
  const context = page.locator('details.study-context:not([open]) > summary')
  if (await context.isVisible()) await context.click()
  await page.getByRole('button', { name: 'крупный', exact: true }).click()
  await expect(page.getByLabel('Настройка', { exact: true })).toHaveValue('23')
  await page.getByLabel('Название', { exact: true }).fill('Проба')
  await page.evaluate(() => localStorage.removeItem('brewmate.grinder.v1'))
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await expect(page.getByText(/Профиль кофемолки изменился/).first()).toBeVisible()
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!))).toHaveLength(1)
})
