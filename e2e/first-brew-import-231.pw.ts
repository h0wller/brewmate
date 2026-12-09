import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

const fixture = readFileSync(new URL('./fixtures/first-brew-231.json', import.meta.url))
const fixtureSha = '9b0232350c2ca91e5e3811e1f6111a6e5ffff6d42fafd169301dbadf6f1e3ed0'
const title = 'ДЕМО · V60 / 15 г'
const recipeKey = 'brewmate.recipes.v1'
const logsKey = 'brewmate.logs.v1'
const steps = [
  { duration: 45, pourTo: 45, note: 'Блюминг до 45 г' },
  { duration: 45, pourTo: 150, note: 'Влить до 150 г' },
  { duration: 90, pourTo: 250, note: 'Влить до 250 г и дождаться окончания пролива' },
]

async function dismissOfflineReadyPrompt(page: Page) {
  const prompt = page.locator('.pwa-update').filter({ hasText: 'BrewMate готов работать офлайн' })
  await prompt.waitFor({ state: 'visible', timeout: 1500 }).catch(() => undefined)
  if (await prompt.isVisible()) await prompt.getByRole('button', { name: 'Понятно' }).click()
}

async function stored(page: Page, key: string) {
  return page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]'), key)
}

async function upload(page: Page, bytes: Buffer) {
  await page.goto('/#/settings')
  await dismissOfflineReadyPrompt(page)
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: /Рецепты из CoffeeJSON/ }).click()
  await (await chooser).setFiles({ name: 'starter-v60.json', mimeType: 'application/json', buffer: bytes })
}

test.beforeEach(async ({ request }) => {
  expect(createHash('sha256').update(fixture).digest('hex')).toBe(fixtureSha)
  const response = await request.post('/__e2e/switch', { data: { version: 'v1' } })
  expect(response.ok()).toBe(true)
})

test('published starter fixture → actual UI import → full timer → sensory feedback → dose trial', async ({ page, context }) => {
  await page.goto('/#/')
  await dismissOfflineReadyPrompt(page)
  expect(await stored(page, recipeKey)).toEqual([])
  expect(await stored(page, logsKey)).toEqual([])
  await upload(page, fixture)
  await expect(page.getByText(/Импортировано рецептов: 1/)).toBeVisible()
  const recipes = await stored(page, recipeKey)
  expect(recipes).toHaveLength(1)
  const baseline = recipes[0]
  expect(baseline).toMatchObject({ title, method: 'v60', doseG: 15, waterG: 250, tempC: 93, steps })
  expect(baseline.id).toBeTruthy()
  expect(baseline.id).not.toBe('event-v60-example')
  for (const field of ['beanId', 'grind', 'waterTdsBand', 'trial', 'rating', 'taste', 'finalG', 'curve']) {
    expect(Object.hasOwn(baseline, field), field).toBe(false)
  }
  expect(await stored(page, logsKey)).toEqual([])
  await page.goto('/#/')
  await dismissOfflineReadyPrompt(page)
  await expect(page.getByText(title, { exact: true })).toBeVisible()
  await page.reload()
  await dismissOfflineReadyPrompt(page)
  await expect(page.getByText(title, { exact: true })).toBeVisible()
  expect(await stored(page, recipeKey)).toEqual(recipes)
  await page.getByText(title, { exact: true }).click()
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Старт', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Пауза', exact: true })).toBeVisible()
  // Real 180-second timer; no injected clock, no preseeded log or fake scale samples.
  await expect(page.getByRole('button', { name: /Записать в журнал/ })).toBeVisible({ timeout: 195_000 })
  expect(await stored(page, logsKey)).toEqual([])
  await page.getByRole('button', { name: /Записать в журнал/ }).click()
  await expect(page).toHaveURL(/#\/journal\//)
  const before = await stored(page, logsKey)
  expect(before).toHaveLength(1)
  expect(before[0]).toMatchObject({ recipeId: baseline.id, title, doseG: 15, waterG: 250, tempC: 93, steps })
  expect(before[0].durationS).toBeGreaterThanOrEqual(179)
  for (const field of ['rating', 'taste', 'finalG', 'curve']) expect(Object.hasOwn(before[0], field), field).toBe(false)
  // Explicit synthetic sensory labels entered via UI, not real sensory evidence.
  await page.getByRole('button', { name: 'Оценка: 2 из 5', exact: true }).click()
  await page.getByRole('button', { name: 'Водянисто', exact: true }).click()
  await expect.poll(async () => (await stored(page, logsKey))[0]).toMatchObject({ id: before[0].id, rating: 2, taste: 'weak' })
  const rated = (await stored(page, logsKey))[0]
  expect(rated).toMatchObject({ id: before[0].id, rating: 2, taste: 'weak' })
  await expect(page.getByText(/Следующий шаг:/)).toBeVisible()
  await page.getByRole('button', { name: 'Создать отдельный пробный рецепт', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Старт', exact: true })).toBeVisible()
  const after = await stored(page, recipeKey)
  expect(after).toHaveLength(2)
  expect(after.find((r: { id: string }) => r.id === baseline.id)).toEqual(baseline)
  const trial = after.find((r: { id: string }) => r.id !== baseline.id)
  expect(trial).toMatchObject({ doseG: 15.8, waterG: 250, tempC: 93, steps, trial: { sourceLogId: rated.id, variable: 'dose', baselineTaste: 'weak' } })
  expect(trial.grind).toBeUndefined()
  expect(await stored(page, logsKey)).toEqual([rated])
  // Offline read of actual saved objects in the same context, after SW control.
  await page.evaluate(async () => { await navigator.serviceWorker.ready })
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  await context.setOffline(true)
  try {
    await page.reload()
    await expect(page.getByRole('button', { name: 'Старт', exact: true })).toBeVisible()
    expect(await page.evaluate(() => navigator.onLine)).toBe(false)
    expect(await stored(page, recipeKey)).toEqual(after)
    expect(await stored(page, logsKey)).toEqual([rated])
  } finally { await context.setOffline(false) }
})

test('existing recipe survives import and malformed file does not overwrite saved data', async ({ page }) => {
  await page.goto('/#/brew/new')
  await dismissOfflineReadyPrompt(page)
  await page.getByPlaceholder('V60 15 г').fill('QA existing recipe')
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await expect(page.getByText('QA existing recipe', { exact: true })).toBeVisible()
  const existing = await stored(page, recipeKey)
  expect(existing).toHaveLength(1)
  await upload(page, fixture)
  await expect(page.getByText(/Импортировано рецептов: 1/)).toBeVisible()
  const merged = await stored(page, recipeKey)
  expect(merged).toHaveLength(2)
  expect(merged.find((r: { id: string }) => r.id === existing[0].id)).toEqual(existing[0])
  expect(await stored(page, logsKey)).toEqual([])
  const raw = await page.evaluate(key => localStorage.getItem(key), recipeKey)
  await upload(page, Buffer.from('{"coffeejson":'))
  await expect(page.getByText(/Импорт CoffeeJSON: файл — не JSON/)).toBeVisible()
  expect(await page.evaluate(key => localStorage.getItem(key), recipeKey)).toBe(raw)
  await page.goto('/#/')
  await expect(page.getByText('QA existing recipe', { exact: true })).toBeVisible()
  await expect(page.getByText(title, { exact: true })).toBeVisible()
})
