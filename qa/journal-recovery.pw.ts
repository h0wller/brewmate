import { expect, test } from '@playwright/test'
import type { BrowserContext, Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'

const logsKey = 'brewmate.logs.v1'
const deletedKey = 'brewmate.deleted.v1'
const opaque = { version: 2, kind: 'future', proof: 'synthetic-recovery-e2e' }
const log = {
  id: 'opaque-recovery-e2e', title: 'Recovery V60', method: 'v60',
  doseG: 15, waterG: 250, tempC: 93, steps: [],
  startedAt: 1, durationS: 120, createdAt: 1, updatedAt: 10,
  curve: [{ t: 0, g: 0 }, { t: null, g: 240, evidence: opaque }],
}
const rawJournal = JSON.stringify([log], null, 2)
const rawDeleted = JSON.stringify({ [log.id]: 5 })
const recipe = {
  id: 'recovery-import-recipe', title: 'Recovery import recipe', method: 'v60',
  doseG: 15, waterG: 250, tempC: 93, steps: [], createdAt: 2, updatedAt: 2,
}

async function seedProtected(context: BrowserContext) {
  await context.addInitScript(({ key, raw, deletedKey, deleted }) => {
    // Shared origin marker: never reseed on reload or in a second tab.
    // Otherwise an overwrite bug could be hidden by the test fixture.
    if (location.origin !== 'http://127.0.0.1:4173' ||
        localStorage.getItem('__recovery_e2e_seeded') === 'yes') return
    localStorage.setItem(key, raw)
    localStorage.setItem(deletedKey, deleted)
    localStorage.setItem('__recovery_e2e_seeded', 'yes')
    localStorage.setItem('brewmate.sync.v1', JSON.stringify({
      url: 'https://journal-recovery.invalid', anonKey: 'synthetic-key', code: 'BM-TEST-TEST-TEST',
    }))
  }, { key: logsKey, raw: rawJournal, deletedKey, deleted: rawDeleted })
}

const readJournal = (page: Page) => page.evaluate(key => localStorage.getItem(key), logsKey)
const readDeleted = (page: Page) => page.evaluate(key => localStorage.getItem(key), deletedKey)
const warning = (page: Page) => page.locator('.storageWarn')
const expectProtected = async (page: Page) => {
  await expect(warning(page)).toContainText('Исходный журнал содержит повреждённые или несовместимые данные')
  expect(await readJournal(page)).toBe(rawJournal)
  expect(await readDeleted(page)).toBe(rawDeleted)
}

async function storageSnapshot(page: Page) {
  return page.evaluate(() => Object.fromEntries(
    Object.keys(localStorage).filter(key => key.startsWith('brewmate.')).sort()
      .map(key => [key, localStorage.getItem(key)]),
  ))
}

async function upload(page: Page, data: unknown) {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: /Загрузить из файла/ }).click(),
  ])
  await chooser.setFiles({
    name: 'synthetic-backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(data)),
  })
}

test('protected journal survives mount, reload and opening a second tab', async ({ context, page }) => {
  await seedProtected(context)
  await page.goto('/#/settings')
  await expectProtected(page)
  await page.reload()
  await expectProtected(page)
  const second = await context.newPage()
  await second.goto('/#/settings')
  await expectProtected(second)
  await expectProtected(page)
  await second.close()
})

test('recovery download is byte-exact and memory copy is explicitly separate', async ({ context, page }, testInfo) => {
  await seedProtected(context)
  await page.goto('/#/settings')
  await expectProtected(page)
  const [recovery] = await Promise.all([
    page.waitForEvent('download'),
    warning(page).getByRole('button', { name: 'Скачать защищённую копию' }).click(),
  ])
  expect(recovery.suggestedFilename()).toMatch(/^brewmate-journal-recovery-.*\.json$/)
  const rawPath = testInfo.outputPath('recovery.json')
  await recovery.saveAs(rawPath)
  expect(await readFile(rawPath, 'utf8')).toBe(rawJournal)
  await expect(warning(page)).toContainText('не полная резервная копия')

  const [memory] = await Promise.all([
    page.waitForEvent('download'),
    warning(page).getByRole('button', { name: 'Скачать отдельную копию из памяти' }).click(),
  ])
  expect(memory.suggestedFilename()).toMatch(/^brewmate-memory-.*\.json$/)
  const memoryPath = testInfo.outputPath('memory.json')
  await memory.saveAs(memoryPath)
  const backup = JSON.parse(await readFile(memoryPath, 'utf8'))
  expect(backup.app).toBe('brewmate')
  expect(backup.logs[0].curve).toEqual([{ t: 0, g: 0 }])
  await expect(warning(page)).toContainText('Копия из памяти')
  expect(await readJournal(page)).toBe(rawJournal)
})

test('protected local journal rejects valid import and sync before writes or network', async ({ context, page }) => {
  await seedProtected(context)
  const requests: string[] = []
  await context.route('https://journal-recovery.invalid/**', async route => {
    requests.push(route.request().url())
    await route.abort()
  })
  await page.goto('/#/settings')
  await expectProtected(page)
  const before = await storageSnapshot(page)
  await upload(page, { app: 'brewmate', version: 1, recipes: [recipe] })
  await expect(page.getByText(/^❌ Импорт: Исходный журнал содержит/)).toBeVisible()
  expect(await storageSnapshot(page)).toEqual(before)
  await page.getByRole('button', { name: /Синхронизировать/ }).click()
  await expect(page.getByText(/^❌ Исходный журнал содержит/)).toBeVisible()
  expect(requests).toEqual([])
  expect(await storageSnapshot(page)).toEqual(before)
})

test('healthy local state rejects incompatible backup before importing unrelated recipes', async ({ page }) => {
  await page.goto('/#/settings')
  await expect(page.getByRole('heading', { name: 'Настройки' })).toBeVisible()
  const before = await storageSnapshot(page)
  await upload(page, { app: 'brewmate', version: 1, recipes: [recipe], logs: [log] })
  await expect(page.getByText(/^❌ Импорт: Повреждённая точка кривой/)).toBeVisible()
  expect(await storageSnapshot(page)).toEqual(before)
})

test('compatible backup imports and exports valid opaque evidence unchanged', async ({ page }, testInfo) => {
  const validLog = { ...log, curve: [{ t: 0, g: 0 }, { t: 120, g: 240, evidence: opaque }] }
  await page.goto('/#/settings')
  await expect(page.getByRole('heading', { name: 'Настройки' })).toBeVisible()
  await upload(page, { app: 'brewmate', version: 1, recipes: [recipe], logs: [validLog] })
  await expect(page.getByText(/✅ Импортировано: рецептов 1/)).toBeVisible()
  const stored = JSON.parse((await readJournal(page)) ?? '[]')
  expect(stored[0].curve[1].evidence).toEqual(opaque)
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: /Скачать копию$/ }).click(),
  ])
  expect(download.suggestedFilename()).toMatch(/^brewmate-\d{4}-\d{2}-\d{2}\.json$/)
  const path = testInfo.outputPath('ordinary-backup.json')
  await download.saveAs(path)
  const exported = JSON.parse(await readFile(path, 'utf8'))
  expect(exported.logs[0].curve[1].evidence).toEqual(opaque)
  expect(exported.recipes.some((item: { id: string }) => item.id === recipe.id)).toBe(true)
})
