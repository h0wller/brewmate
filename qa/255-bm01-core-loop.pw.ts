import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import type { Recipe, BrewLog } from '../src/types'
import { hasUserReportedBrewLogField } from '../src/brewlog/provenance'

const bean = { id: 'bm01-synthetic-bean', name: 'Synthetic BM01 bean', roastDate: '2026-11-24', createdAt: 1 }
const title = 'Synthetic BM01 short recipe'
const logKey = 'brewmate.logs.v1'
const recipeKey = 'brewmate.recipes.v1'
const read = <T>(page: Page, key: string): Promise<T[]> =>
  page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]'), key)
const plan = ({ method, doseG, waterG, tempC, beanId, beanRoastDate, waterTdsBand, steps, grind }: Recipe | BrewLog) =>
  ({ method, doseG, waterG, tempC, beanId, beanRoastDate, waterTdsBand, steps, grind })

test('BM01/02 actual offline bean to recipe to rated cup to repeat', async ({ page, context, request, baseURL }) => {
  expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
  const origin = new URL(baseURL!).origin
  const outbound: string[] = []
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin || url.pathname.startsWith('/api/')) {
      outbound.push(url.origin === origin ? url.pathname : url.origin)
      return route.abort()
    }
    return route.continue()
  })
  await context.addInitScript(({ origin, bean }) => {
    if (location.origin !== origin || localStorage.getItem('__bm01_seeded')) return
    localStorage.setItem('brewmate.beans.v1', JSON.stringify([bean]))
    localStorage.setItem('__bm01_seeded', 'yes')
  }, { origin, bean })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/#/beans')
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)
  const ready = page.locator('.pwa-update').filter({ hasText: 'BrewMate готов работать офлайн' })
  await ready.waitFor({ state: 'visible', timeout: 1500 }).catch(() => undefined)
  if (await ready.isVisible()) await ready.getByRole('button', { name: 'Понятно' }).click()
  await context.setOffline(true)
  expect(await page.evaluate(() => navigator.onLine)).toBe(false)
  await page.getByText(bean.name, { exact: true }).click()
  await expect(page.getByRole('heading', { name: bean.name, exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'V60', exact: true }).click()
  await page.getByRole('button', { name: '15 г', exact: true }).click()
  await page.getByRole('button', { name: /Низкий TDS/ }).click()
  await page.getByRole('button', { name: 'Сделать рецепт → в таймер' }).click()
  await expect(page.getByRole('heading', { name: 'Редактирование рецепта' })).toBeVisible()
  await page.getByPlaceholder('V60 15 г').fill(title)
  const durations = page.getByLabel(/^Шаг \d+: секунды$/)
  const count = await durations.count()
  expect(count).toBeGreaterThan(0)
  // Artificial short timer durations are a test fixture, not a coffee recommendation.
  for (let i = 0; i < count; i++) await durations.nth(i).fill('1')
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  const recipes = await read<Recipe>(page, recipeKey)
  expect(recipes).toHaveLength(1)
  const recipe = recipes[0]
  expect(recipe).toMatchObject({ title, method: 'v60', doseG: 15, beanId: bean.id, beanRoastDate: bean.roastDate, waterTdsBand: 'low' })
  expect(recipe.steps).toHaveLength(count)
  expect(recipe.steps.every(s => s.duration === 1)).toBe(true)
  await page.getByText(title, { exact: true }).click()
  await page.getByRole('button', { name: 'Старт', exact: true }).click()
  await expect(page.getByRole('button', { name: /Записать в журнал/ })).toBeVisible({ timeout: 15000 })
  await page.getByRole('button', { name: /Записать в журнал/ }).click()
  await expect(page).toHaveURL(/#\/journal\//)
  const logs = await read<BrewLog>(page, logKey)
  expect(logs).toHaveLength(1)
  expect(logs[0].recipeId).toBe(recipe.id)
  expect(plan(logs[0])).toEqual(plan(recipe))
  expect(logs[0]).not.toHaveProperty('finalG')
  expect(logs[0]).not.toHaveProperty('curve')
  const rating = page.getByRole('button', { name: 'Оценка: 4 из 5', exact: true })
  const taste = page.getByRole('button', { name: 'Баланс', exact: true })
  await rating.click()
  await taste.click()
  await expect(rating).toHaveAttribute('aria-pressed', 'true')
  await expect(taste).toHaveAttribute('aria-pressed', 'true')
  const [rated] = await read<BrewLog>(page, logKey)
  expect(rated).toMatchObject({ id: logs[0].id, rating: 4, taste: 'balanced' })
  expect(hasUserReportedBrewLogField(rated, 'rating')).toBe(true)
  expect(hasUserReportedBrewLogField(rated, 'taste')).toBe(true)
  await page.reload()
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible()
  await expect(rating).toHaveAttribute('aria-pressed', 'true')
  await expect(taste).toHaveAttribute('aria-pressed', 'true')
  expect(await read<BrewLog>(page, logKey)).toEqual([rated])
  const journalBefore = await page.evaluate(key => localStorage.getItem(key), logKey)
  await page.getByRole('button', { name: 'Создать рецепт по плану записи', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Повтор · ' + title, exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Старт', exact: true })).toBeEnabled()
  const after = await read<Recipe>(page, recipeKey)
  expect(after).toHaveLength(2)
  const repeated = after.find(r => r.id !== recipe.id)!
  expect(plan(repeated)).toEqual(plan(recipe))
  expect(after.find(r => r.id === recipe.id)).toEqual(recipe)
  expect(await page.evaluate(key => localStorage.getItem(key), logKey)).toBe(journalBefore)
  expect(outbound).toEqual([])
})
