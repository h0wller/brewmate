import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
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

async function openEntry(page: Page, recipes: Recipe[], entry: BrewLog, history = [entry]) {
  await page.addInitScript(({ recipeKey, logKey, recipes, history }) => {
    if (localStorage.getItem('repeat-test-seeded')) return
    localStorage.setItem(recipeKey, JSON.stringify(recipes))
    localStorage.setItem(logKey, JSON.stringify(history))
    localStorage.setItem('repeat-test-seeded', 'yes')
  }, { recipeKey, logKey, recipes, history })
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

test('repeat does not write over a deletion, edit or addition committed by another tab', async ({ page, context }) => {
  const editable = { ...original, id: 'editable', title: 'Editable' }
  await openEntry(page, [original, editable], log)
  const other = await context.newPage()
  await other.goto('/')
  await expect(other.getByText('Editable', { exact: true })).toBeVisible()
  const changed = { ...editable, title: 'Edited by the other tab' }
  const added = { ...original, id: 'added', title: 'Added by the other tab' }
  await other.evaluate(({ key, recipes }) => localStorage.setItem(key, JSON.stringify(recipes)),
    { key: recipeKey, recipes: [changed, added] })
  await repeat(page).press('Enter')

  await expect(page.getByRole('button', { name: 'Старт' })).toBeEnabled()
  expect((await readRecipes(page)).slice(1)).toEqual([changed, added])
})

test('repeat refuses invalid persisted recipes without replacing them', async ({ page }) => {
  await openEntry(page, [original], log)
  await page.evaluate(key => localStorage.setItem(key, '{broken'), recipeKey)
  await repeat(page).press('Enter')
  expect(await page.evaluate(key => localStorage.getItem(key), recipeKey)).toBe('{broken')
  await expect(page.getByRole('status').filter({ hasText: 'Не удалось сохранить рецепт' })).toBeVisible()
  await expect(page).toHaveURL(`/#/journal/${log.id}`)
  await page.reload()
  await repeat(page).press('Enter')
  await expect(page.getByRole('status').filter({ hasText: 'Не удалось сохранить рецепт' })).toBeVisible()
  expect(await page.evaluate(key => localStorage.getItem(key), recipeKey)).toBe('{broken')
})

test('repeat does not substitute an empty list when the recipe read throws', async ({ page }) => {
  await openEntry(page, [original], log)
  await page.evaluate(key => {
    const getItem = Storage.prototype.getItem
    Storage.prototype.getItem = function (k) {
      if (k === key) {
        Storage.prototype.getItem = getItem
        throw new DOMException('test read failure', 'SecurityError')
      }
      return getItem.call(this, k)
    }
  }, recipeKey)
  await repeat(page).press('Enter')
  await expect(page.getByRole('status').filter({ hasText: 'Не удалось сохранить рецепт' })).toBeVisible()
  expect(await readRecipes(page)).toEqual([original])
})

for (const [name, grind, expected] of [
  ['invalid', { setting: 22 }, undefined],
  ['partly invalid', { size: 'medium', grinder: { id: 123 } }, undefined],
  ['legacy', '22 клика', { setting: '22 клика' }],
  ['absent', undefined, undefined],
] as const) {
  test(`repeat distinguishes ${name} saved grind after reload`, async ({ page }) => {
    const entry = { ...log, grind } as BrewLog
    await openEntry(page, [original], entry)
    await page.reload()
    if (name === 'invalid' || name === 'partly invalid') {
      await expect(page.getByText('План записи неполный или повреждён — повтор недоступен.')).toBeVisible()
      await expect(repeat(page)).toHaveCount(0)
      expect(await readRecipes(page)).toEqual([original])
      return
    }
    await repeat(page).press('Enter')
    await expect(page.getByRole('button', { name: 'Старт' })).toBeEnabled()
    expect((await readRecipes(page))[0].grind).toEqual(expected)
  })
}

test('opening or editing a cup preserves the usable and damaged parts of saved grind', async ({ page }) => {
  const grind = { setting: '22 клика', size: 'medium', grinder: { id: 123, label: 'legacy' } }
  const entry = { ...log, grind } as unknown as BrewLog
  const readStoredLog = () => page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]')[0], logKey)
  await openEntry(page, [original], entry)
  await expect(page.getByText(/15 г кофе.*22 клика/)).toBeVisible()
  expect(await readStoredLog()).toEqual(entry)
  await expect(repeat(page)).toHaveCount(0)

  await page.getByRole('textbox').fill('Новая заметка')
  expect(await readStoredLog()).toMatchObject({ grind, notes: 'Новая заметка' })
  await page.reload()
  await expect(page.getByText(/15 г кофе.*22 клика/)).toBeVisible()
  await expect(repeat(page)).toHaveCount(0)
  expect(await readRecipes(page)).toEqual([original])
})

test('repeat rechecks the raw grind when storage changes after opening the entry', async ({ page }) => {
  const entry: BrewLog = { ...log, grind: { setting: '22 клика' } }
  await openEntry(page, [original], entry)
  await expect(repeat(page)).toBeVisible()
  const changed = [{ ...entry, grind: { ...entry.grind, grinder: { id: 123 } } }]
  await page.evaluate(({ key, logs }) => localStorage.setItem(key, JSON.stringify(logs)), { key: logKey, logs: changed })

  await repeat(page).press('Enter')
  await expect(page.getByRole('status').filter({ hasText: 'Не удалось подтвердить сохранённый помол' })).toBeVisible()
  await expect(page).toHaveURL(`/#/journal/${log.id}`)
  expect(await readRecipes(page)).toEqual([original])
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]'), logKey)).toEqual(changed)
})

for (const incomingDamaged of [false, true]) {
  test(`import keeps the ${incomingDamaged ? 'damaged' : 'corrected'} grind of the newer winner`, async ({ page }, testInfo) => {
    const cleanGrind = { size: 'medium', setting: '22 клика' } as const
    const damagedGrind = { ...cleanGrind, grinder: { id: 123, label: 'bad grinder ID' } }
    const local = {
      ...log, updatedAt: 10, notes: 'Local copy',
      grind: incomingDamaged ? cleanGrind : damagedGrind,
    } as BrewLog
    const incoming = {
      ...log, updatedAt: 20, notes: 'Incoming winner',
      grind: incomingDamaged ? damagedGrind : cleanGrind,
    }
    await openEntry(page, [original], local)
    await page.goto('/#/settings')
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('button', { name: /Загрузить из файла/ }).click(),
    ])
    await chooser.setFiles({
      name: 'synthetic-grind-backup.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ app: 'brewmate', version: 1, logs: [incoming] })),
    })
    await expect(page.getByText(/✅ Импортировано:.*завариваний 1/)).toBeVisible()
    expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]'), logKey)).toEqual([incoming])
    if (incomingDamaged) {
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name: /Скачать копию$/ }).click(),
      ])
      const path = testInfo.outputPath('winner-backup.json')
      await download.saveAs(path)
      expect(JSON.parse(await readFile(path, 'utf8')).logs).toEqual([incoming])
    }
    await page.goto(`/#/journal/${log.id}`)
    await page.reload()
    await expect(page.getByText(/15 г кофе.*22 клика/)).toBeVisible()
    if (incomingDamaged) {
      await expect(page.getByText('План записи неполный или повреждён — повтор недоступен.')).toBeVisible()
      await expect(repeat(page)).toHaveCount(0)
    } else {
      await repeat(page).press('Enter')
      await expect(page.getByRole('button', { name: 'Старт' })).toBeEnabled()
      expect((await readRecipes(page))[0].grind).toEqual(cleanGrind)
    }
  })
}

test('a damaged historical trial is excluded without changing the verdict for valid trials', async ({ page }) => {
  const source: BrewLog = {
    ...log, trial: undefined, reference: undefined, taste: 'bitter', rating: 3,
    provenance: { version: 1, fields: {
      taste: { kind: 'user_reported', capturedAtMs: 2 },
      rating: { kind: 'user_reported', capturedAtMs: 2 },
    } },
  }
  const validTrials = ['a', 'b', 'c'].map(id => ({
    ...source, id, taste: 'balanced' as const, rating: 4,
    grind: { ...plan.grind, size: 'medium_coarse' as const },
    trial: { sourceLogId: source.id, variable: 'grind' as const, baselineTaste: 'bitter' as const },
  }))
  const damaged = { ...validTrials[0], id: 'damaged', steps: null } as unknown as BrewLog
  await openEntry(page, [original], source, [source, damaged, ...validTrials])
  await expect(page.getByText('3 проб с сенсорными отметками · положительных 3', { exact: false })).toBeVisible()
  await expect(page.getByText('Повторяемый практический сигнал (эвристика BrewMate)')).toBeVisible()
  await repeat(page).press('Enter')
  await expect(page.getByRole('button', { name: 'Старт' })).toBeEnabled()
})
