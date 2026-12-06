import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import type { BrewLog, Recipe } from '../src/types'

const recipeKey = 'brewmate.recipes.v1'
const logKey = 'brewmate.logs.v1'
const plan = {
  method: 'v60', doseG: 15, waterG: 250, tempC: 92,
  beanId: 'historical-bean', beanRoastDate: '2026-11-24', waterTdsBand: 'low',
  grind: { grinder: { id: 'custom', label: 'Старая кофемолка' }, setting: '22 клика', size: 'medium' },
  steps: [{ duration: 30, pourTo: 50, note: 'Блюм' }, { duration: 45, pourTo: 250, note: 'Лить по кругу' }],
} satisfies Partial<Recipe>
const original: Recipe = {
  ...plan, id: 'original', title: 'Изменённый V60', createdAt: 2, updatedAt: 3, waterG: 300,
  steps: [{ duration: 60, pourTo: 300, note: 'Новый шаг' }],
}
const log: BrewLog = {
  ...plan, id: 'historical', recipeId: original.id, title: 'Исторический V60',
  createdAt: 2, startedAt: 1, durationS: 150, finalG: 220,
  curve: [{ t: 1, g: 0 }, { t: 150, g: 220 }],
  taste: 'balanced', rating: 4, notes: 'Сенсорные заметки',
  trial: { sourceLogId: 'earlier', variable: 'grind', baselineTaste: 'bitter' },
  reference: { sourceLogId: 'older', sourceRating: 5 },
}

async function openEntry(page: Page, recipes: Recipe[], entry: BrewLog) {
  await page.addInitScript(({ recipeKey, logKey, recipes, entry }) => {
    if (sessionStorage.getItem('repeat-test-seeded')) return
    localStorage.setItem(recipeKey, JSON.stringify(recipes))
    localStorage.setItem(logKey, JSON.stringify([entry]))
    sessionStorage.setItem('repeat-test-seeded', 'yes')
  }, { recipeKey, logKey, recipes, entry })
  await page.goto(`/#/journal/${entry.id}`)
  await expect(page.getByRole('heading', { name: entry.title })).toBeVisible()
}

const readRecipes = (page: Page): Promise<Recipe[]> =>
  page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]'), recipeKey)

const repeat = (page: Page) => page.getByRole('button', { name: 'Создать рецепт по плану записи' })

for (const scenario of ['edited', 'deleted'] as const) {
  test(`repeats the saved 250 g plan offline after the original was ${scenario}`, async ({ page, context }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const originals = scenario === 'edited' ? [original] : []
    await openEntry(page, originals, log)
    expect(await readRecipes(page)).toEqual(originals)
    const journalBefore = await page.evaluate(key => localStorage.getItem(key), logKey)
    await context.setOffline(true)
    await expect(repeat(page)).toBeVisible()
    expect((await repeat(page).boundingBox())?.height).toBeGreaterThanOrEqual(44)
    await repeat(page).press('Enter')

    await expect(page.getByRole('heading', { name: `Повтор · ${log.title}` })).toBeFocused()
    await expect(page.getByRole('button', { name: 'Старт' })).toBeEnabled()
    await expect(page.getByText('250 г', { exact: true })).toBeVisible()
    await expect(page.getByText('Лить по кругу')).toBeVisible()
    await expect(page.getByText('300 г', { exact: true })).toHaveCount(0)
    await expect(page.getByText('220 г', { exact: true })).toHaveCount(0)

    const [created, ...remaining] = await readRecipes(page)
    expect(created.id).not.toBe(original.id)
    await expect(page).toHaveURL(`/#/brew/${created.id}`)
    expect(created).toEqual({
      ...plan, id: expect.any(String), title: `Повтор · ${log.title}`,
      createdAt: expect.any(Number), updatedAt: expect.any(Number),
    })
    expect(remaining).toEqual(originals)
    expect(await page.evaluate(key => localStorage.getItem(key), logKey)).toBe(journalBefore)
    await page.goBack()
    await expect(repeat(page)).toBeVisible()
    expect(await readRecipes(page)).toHaveLength(originals.length + 1)
  })
}

test('a damaged plan cannot open a timer or create a recipe', async ({ page }) => {
  const damaged = { ...log, steps: null } as unknown as BrewLog
  await openEntry(page, [original], damaged)
  await expect(page.getByText('План записи неполный или повреждён — повтор недоступен.')).toBeVisible()
  await expect(repeat(page)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Старт' })).toHaveCount(0)
  expect(await readRecipes(page)).toEqual([original])
})

test('a failed local write keeps the entry open and allows retry', async ({ page }) => {
  await openEntry(page, [original], log)
  await page.evaluate(key => {
    const originalSetItem = Storage.prototype.setItem
    Storage.prototype.setItem = function (k, v) {
      if (k === key) {
        Storage.prototype.setItem = originalSetItem
        throw new DOMException('test write failure', 'QuotaExceededError')
      }
      return originalSetItem.call(this, k, v)
    }
  }, recipeKey)

  await repeat(page).press('Enter')
  await expect(page.getByRole('status').filter({ hasText: 'Не удалось сохранить рецепт' })).toBeVisible()
  await expect(page).toHaveURL(`/#/journal/${log.id}`)
  expect(await readRecipes(page)).toEqual([original])

  await repeat(page).press('Enter')
  await expect(page.getByRole('button', { name: 'Старт' })).toBeEnabled()
  expect(await readRecipes(page)).toHaveLength(2)
})
