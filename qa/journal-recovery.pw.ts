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

async function seedProtected(context: BrowserContext, raw = rawJournal, deleted = rawDeleted, recipes: (typeof recipe)[] = []) {
  const origin = new URL(test.info().project.use.baseURL!).origin
  await context.addInitScript(({ key, raw, deletedKey, deleted, recipes, origin }) => {
    // Shared origin marker: never reseed on reload or in a second tab.
    // Otherwise an overwrite bug could be hidden by the test fixture.
    if (location.origin !== origin ||
        localStorage.getItem('__recovery_e2e_seeded') === 'yes') return
    localStorage.setItem(key, raw)
    localStorage.setItem(deletedKey, deleted)
    if (recipes.length) localStorage.setItem('brewmate.recipes.v1', JSON.stringify(recipes))
    localStorage.setItem('__recovery_e2e_seeded', 'yes')
    localStorage.setItem('brewmate.sync.v1', JSON.stringify({
      url: 'https://journal-recovery.invalid', anonKey: 'synthetic-key', code: 'BM-TEST-TEST-TEST',
    }))
  }, { key: logsKey, raw, deletedKey, deleted, recipes, origin })
}

const readJournal = (page: Page) => page.evaluate(key => localStorage.getItem(key), logsKey)
const readDeleted = (page: Page) => page.evaluate(key => localStorage.getItem(key), deletedKey)

// These recovery scenarios exercise the confirmed deletion write path. The
// product requires native confirmation; a bare Playwright click dismisses it.
async function confirmJournalDeletion(page: Page) {
  const confirmation = page.waitForEvent('dialog').then(async dialog => {
    const type = dialog.type()
    const message = dialog.message()
    // Dismiss anything unexpected instead of approving an unrelated dialog.
    if (type !== 'confirm' || !message.includes(log.title)) {
      await dialog.dismiss()
    } else {
      await dialog.accept()
    }
    expect(type).toBe('confirm')
    expect(message).toContain(log.title)
  })
  await Promise.all([
    confirmation,
    page.getByRole('button', { name: 'Удалить запись', exact: true }).click(),
  ])
}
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

test('protected journal: import the separate memory download in a fresh profile without reviving a deleted cup', async ({ context, page, browser, baseURL }, testInfo) => {
  const marker = { [log.id]: 5, 'previously-deleted': 50 }
  const bytes = JSON.stringify(marker)
  await seedProtected(context, rawJournal, bytes, [recipe])
  await page.goto('/#/settings')
  const download = async (label: string, filename: string) => {
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      warning(page).getByRole('button', { name: label, exact: true }).click(),
    ])
    const path = testInfo.outputPath(filename)
    await file.saveAs(path)
    return path
  }
  const rawPath = await download('Скачать защищённую копию', 'raw-journal.json')
  const memoryPath = await download('Скачать отдельную копию из памяти', 'memory-backup.json')
  expect(await readFile(rawPath, 'utf8')).toBe(rawJournal)
  const memory = JSON.parse(await readFile(memoryPath, 'utf8'))
  expect(memory.deleted).toEqual(marker)
  expect(memory.logs[0].curve).toEqual([{ t: 0, g: 0 }])

  const clean = await browser.newContext({ baseURL, serviceWorkers: 'block' })
  try {
    const target = await clean.newPage()
    await target.goto('/#/settings')
    await expect(target.getByRole('heading', { name: 'Настройки', exact: true })).toBeVisible()
    const before = await storageSnapshot(target)
    const importFile = async (path: string) => {
      const [chooser] = await Promise.all([
        target.waitForEvent('filechooser'),
        target.getByRole('button', { name: /Загрузить из файла/ }).click(),
      ])
      await chooser.setFiles(path)
    }
    await importFile(rawPath)
    await expect(target.getByText(/^❌ Импорт:/)).toBeVisible()
    expect(await storageSnapshot(target)).toEqual(before)
    await importFile(memoryPath)
    await expect(target.getByText(/^✅ Импорт завершён/)).toBeVisible()
    expect(JSON.parse((await readJournal(target))!)).toEqual(memory.logs)
    expect(JSON.parse((await readDeleted(target))!)).toEqual(marker)

    const deletedCup = { ...memory.logs[0], id: 'previously-deleted', title: 'Старая удалённая чашка' }
    await upload(target, { app: 'brewmate', version: 1, logs: [deletedCup] })
    await expect(target.getByText(/^✅ Импорт завершён/)).toBeVisible()
    await target.goto('/#/journal')
    await target.reload()
    await expect(target.getByText(log.title, { exact: true })).toBeVisible()
    await expect(target.getByText(deletedCup.title, { exact: true })).toHaveCount(0)
    expect(JSON.parse((await readJournal(target))!)).toEqual(memory.logs)
    expect(JSON.parse((await readDeleted(target))!)).toEqual(marker)
  } finally { await clean.close() }
  expect(await readJournal(page)).toBe(rawJournal)
  expect(await readDeleted(page)).toBe(bytes)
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
  await page.getByRole('button', { name: 'Обновить журнал' }).click()
  await expect(page.getByText(/^❌ Исходный журнал содержит/)).toBeVisible()
  expect(requests).toEqual([])
  expect(await storageSnapshot(page)).toEqual(before)
})

test('healthy local state rejects incompatible backup before importing unrelated recipes', async ({ page }) => {
  await page.goto('/#/settings')
  await expect(page.getByRole('heading', { name: 'Настройки', exact: true })).toBeVisible()
  const before = await storageSnapshot(page)
  await upload(page, { app: 'brewmate', version: 1, recipes: [recipe], logs: [log] })
  await expect(page.getByText(/^❌ Импорт: Повреждённая точка кривой/)).toBeVisible()
  expect(await storageSnapshot(page)).toEqual(before)
})

test('compatible backup imports and exports valid opaque evidence unchanged', async ({ page }, testInfo) => {
  const validLog = { ...log, curve: [{ t: 0, g: 0 }, { t: 120, g: 240, evidence: opaque }] }
  await page.goto('/#/settings')
  await expect(page.getByRole('heading', { name: 'Настройки', exact: true })).toBeVisible()
  await upload(page, { app: 'brewmate', version: 1, recipes: [recipe], logs: [validLog] })
  await expect(page.getByText(/В файле: рецептов 1/)).toBeVisible()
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

const entry = '/#/journal/' + log.id
const notes = (page: Page) => page.getByLabel('Заметка о вкусе или следующей пробе', { exact: true })
const rating = (page: Page) => page.getByRole('button', { name: 'Оценка: 4 из 5' })
const healthyLog = { ...log, notes: 'saved note', curve: [{ t: 0, g: 0 }] }

async function injectWriteFailure(context: BrowserContext) {
  await context.addInitScript(() => {
    const original = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage && sessionStorage.getItem('__journal_fail_key') === key) {
        throw new DOMException('synthetic write failure', 'QuotaExceededError')
      }
      return original.call(this, key, value)
    }
  })
}
const failWrites = (page: Page, key: string) => page.evaluate(key => sessionStorage.setItem('__journal_fail_key', key), key)
const allowWrites = (page: Page) => page.evaluate(() => sessionStorage.removeItem('__journal_fail_key'))

test('protected note is a visibly unsaved draft, not committed to the backup or analytics', async ({ context, page }, testInfo) => {
  await seedProtected(context)
  await page.goto(entry)
  await expectProtected(page)
  await notes(page).fill('unsaved draft')
  await expect(notes(page)).toHaveValue('unsaved draft')
  await expect(page.getByText(/Заметка не сохранена/)).toBeVisible()
  expect(await readJournal(page)).toBe(rawJournal)
  await Promise.all([
    page.waitForEvent('download'),
    warning(page).getByRole('button', { name: 'Скачать защищённую копию' }).click(),
  ])
  const [memory] = await Promise.all([
    page.waitForEvent('download'),
    warning(page).getByRole('button', { name: 'Скачать отдельную копию из памяти' }).click(),
  ])
  const path = testInfo.outputPath('unsaved-note-memory.json')
  await memory.saveAs(path)
  const backup = JSON.parse(await readFile(path, 'utf8'))
  expect(backup.logs[0].notes).toBeUndefined()
  expect(backup.deleted).toEqual(JSON.parse(rawDeleted))
  await page.reload()
  await expectProtected(page)
  await expect(notes(page)).toHaveValue('')
})

test('protected sensory edit never becomes a confirmed rating', async ({ context, page }) => {
  await seedProtected(context)
  await page.goto(entry)
  await expectProtected(page)
  await expect(rating(page)).toHaveAttribute('aria-pressed', 'false')
  await rating(page).click()
  await expect(rating(page)).toHaveAttribute('aria-pressed', 'false')
  await expect(page.getByText('Изменение не сохранено. Повторите после проверки хранилища.')).toBeVisible()
  expect(await readJournal(page)).toBe(rawJournal)
})

test('protected deletion stays on entry and cannot create an optimistic tombstone', async ({ context, page }) => {
  await seedProtected(context)
  await page.goto(entry)
  await expectProtected(page)
  await warning(page).getByRole('button', { name: 'Закрыть' }).click()
  await confirmJournalDeletion(page)
  await expect(page).toHaveURL(/#\/journal\/opaque-recovery-e2e$/)
  await expect(page.getByRole('heading', { name: log.title })).toBeVisible()
  await expect(page.getByText('Удаление не выполнено. Запись оставлена в журнале.')).toBeVisible()
  await expectProtected(page)
  await page.reload()
  await expect(page.getByRole('heading', { name: log.title })).toBeVisible()
  await expectProtected(page)
})

test('failed empty-note draft retries only the note after another confirmed edit', async ({ context, page }) => {
  await seedProtected(context, JSON.stringify([healthyLog]))
  await injectWriteFailure(context)
  await page.goto(entry)
  await expect(notes(page)).toHaveValue('saved note')
  await failWrites(page, logsKey)
  await notes(page).fill('')
  await expect(notes(page)).toHaveValue('')
  await expect(page.getByText(/Заметка не сохранена/)).toBeVisible()
  expect(JSON.parse((await readJournal(page))!)[0].notes).toBe('saved note')
  await allowWrites(page)
  await rating(page).click()
  await expect(rating(page)).toHaveAttribute('aria-pressed', 'true')
  await expect(notes(page)).toHaveValue('')
  await expect(page.getByText(/Заметка не сохранена/)).toBeVisible()
  await page.getByRole('button', { name: 'Повторить сохранение заметки' }).click()
  await expect(page.getByText(/Заметка не сохранена/)).toHaveCount(0)
  const stored = JSON.parse((await readJournal(page))!)[0]
  expect(stored.notes).toBe('')
  expect(stored.rating).toBe(4)
  await page.reload()
  await expect(notes(page)).toHaveValue('')
  await expect(rating(page)).toHaveAttribute('aria-pressed', 'true')
})

test('journal deletion distinguishes marker failure and partial persistence, then safely retries', async ({ context, page }) => {
  const markers = { ...JSON.parse(rawDeleted), historical: 50 }
  await seedProtected(context, JSON.stringify([healthyLog]), JSON.stringify(markers))
  await injectWriteFailure(context)
  await page.goto(entry)
  await expect(notes(page)).toHaveValue('saved note')
  const before = await readJournal(page)
  await failWrites(page, deletedKey)
  await confirmJournalDeletion(page)
  await expect(page).toHaveURL(/#\/journal\/opaque-recovery-e2e$/)
  await expect(page.getByText('Удаление не выполнено. Запись оставлена в журнале.')).toBeVisible()
  expect(await readJournal(page)).toBe(before)
  expect(JSON.parse((await readDeleted(page))!)).toEqual(markers)

  await failWrites(page, logsKey)
  await confirmJournalDeletion(page)
  await expect(page).toHaveURL(/#\/journal\/opaque-recovery-e2e$/)
  await expect(page.getByText(/Метка удаления сохранена, но запись ещё осталась/)).toBeVisible()
  expect(await readJournal(page)).toBe(before)
  const partial = JSON.parse((await readDeleted(page))!)
  expect(partial[log.id]).toBeGreaterThanOrEqual(log.updatedAt)
  expect(partial.historical).toBe(50)

  await page.reload()
  await expect(page.getByText(/Метка удаления сохранена, но запись ещё осталась/)).toBeVisible()
  await allowWrites(page)
  await confirmJournalDeletion(page)
  await expect(page).toHaveURL(/#\/journal$/)
  expect(JSON.parse((await readJournal(page))!)).toEqual([])
  expect(JSON.parse((await readDeleted(page))!).historical).toBe(50)
})

test('healthy journal deletion commits both keys before navigating', async ({ context, page }) => {
  await seedProtected(context, JSON.stringify([healthyLog]))
  await page.goto(entry)
  await expect(notes(page)).toHaveValue('saved note')
  await confirmJournalDeletion(page)
  await expect(page).toHaveURL(/#\/journal$/)
  expect(JSON.parse((await readJournal(page))!)).toEqual([])
  expect(JSON.parse((await readDeleted(page))!)[log.id]).toBeGreaterThanOrEqual(log.updatedAt)
})

for (const partial of [false, true]) {
  test('pending recipe tombstone survives ' + (partial ? 'marker-only' : 'complete') + ' journal deletion (M-04)', async ({ context, page }, testInfo) => {
    const historical = { historical: 50 }
    await seedProtected(context, JSON.stringify([healthyLog]), JSON.stringify(historical), [recipe])
    await injectWriteFailure(context)
    await page.goto('/#/brew/' + recipe.id + '/edit')
    await expect(page.getByPlaceholder('V60 15 г')).toHaveValue(recipe.title)
    await failWrites(page, deletedKey)
    await page.getByRole('button', { name: 'Удалить рецепт' }).click()
    await expect(page).toHaveURL(/#\/recipes$/)
    await expect(warning(page)).toContainText('Не удалось сохранить данные')
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))).toEqual([])
    expect(JSON.parse((await readDeleted(page))!)).toEqual(historical)

    // Stay in the same document: reloading here would erase the pending intent
    // before the operation under test.
    await allowWrites(page)
    await page.getByRole('button', { name: /Журнал/ }).click()
    await page.getByText(log.title, { exact: true }).click()
    await expect(notes(page)).toHaveValue('saved note')
    if (partial) await failWrites(page, logsKey)
    await confirmJournalDeletion(page)
    if (partial) {
      await expect(page).toHaveURL(/#\/journal\/opaque-recovery-e2e$/)
      await expect(page.getByText(/Метка удаления сохранена, но запись ещё осталась/)).toBeVisible()
    } else {
      await expect(page).toHaveURL(/#\/journal$/)
      expect(JSON.parse((await readJournal(page))!)).toEqual([])
    }
    const committed = JSON.parse((await readDeleted(page))!)
    expect(committed.historical).toBe(50)
    expect(committed[recipe.id]).toBeGreaterThanOrEqual(recipe.updatedAt)
    expect(committed[log.id]).toBeGreaterThanOrEqual(log.updatedAt)
    await allowWrites(page)

    // Ordinary backup must reflect the confirmed marker map.
    await page.getByRole('navigation', { name: 'Основная навигация' })
      .getByRole('button', { name: 'Сегодня', exact: true }).click()
    await expect(page).toHaveURL(/#\/$/)
    await page.getByRole('button', { name: 'Настройки' }).click()
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: /Скачать копию$/ }).click(),
    ])
    const path = testInfo.outputPath('pending-marker-backup.json')
    await download.saveAs(path)
    expect(JSON.parse(await readFile(path, 'utf8')).deleted).toEqual(committed)

    // Exercise the real sync client against a synthetic stale remote snapshot.
    // The .invalid host is fully intercepted, never a production service.
    const writes: unknown[] = []
    await context.route('https://journal-recovery.invalid/**', async route => {
      const method = route.request().method()
      const headers = {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET,PATCH,OPTIONS',
        'access-control-allow-headers': route.request().headers()['access-control-request-headers'] ?? '*',
      }
      if (method === 'OPTIONS') return route.fulfill({ status: 204, headers })
      if (method === 'GET') return route.fulfill({
        json: [{ data: { recipes: [recipe], logs: [healthyLog], deleted: historical }, updated_at: '2026-01-01T00:00:00.000Z' }],
        headers,
      })
      if (method === 'PATCH') {
        writes.push(route.request().postDataJSON().data)
        return route.fulfill({ json: [{ id: 'BM-TEST-TEST-TEST' }], headers })
      }
      return route.abort()
    })
    await page.getByRole('button', { name: 'Обновить журнал' }).click()
    await expect(page.getByText(/Готово: данные синхронизированы с сервером/)).toBeVisible()
    expect(writes).toHaveLength(1)
    expect(writes[0]).toMatchObject({ recipes: [], logs: [], deleted: committed })
    expect(JSON.parse((await readDeleted(page))!)).toEqual(committed)
    expect(JSON.parse((await readJournal(page))!)).toEqual([])
    const lastSync = page.getByText(/^Последний успешный обмен:/)
    await expect(lastSync).toBeVisible()
    const syncTime = await lastSync.innerText()
    await page.reload()
    await expect(lastSync).toHaveText(syncTime)
    await page.getByRole('navigation', { name: 'Основная навигация' })
      .getByRole('button', { name: 'Сегодня', exact: true }).click()
    await expect(page).toHaveURL(/#\/$/)
    await page.getByRole('button', { name: 'Рецепты', exact: true }).click()
    await expect(page).toHaveURL(/#\/recipes$/)
    await expect(page.getByText(recipe.title, { exact: true })).toHaveCount(0)
  })
}
// #129: exercise the actual settings UI, Supabase client and local apply.
// Only the synthetic server is intercepted; no real service is contacted.
for (const outcome of ['late-protection', 'success', 'server-rejection'] as const) {
  test('#129 distinguishes server and local outcomes: ' + outcome, async ({ context, page }) => {
    await seedProtected(context, JSON.stringify([healthyLog]), '{}')
    const requests: string[] = []
    const writes: unknown[] = []
    let beforeLocalApply: Awaited<ReturnType<typeof storageSnapshot>> | undefined
    await context.route('https://journal-recovery.invalid/**', async route => {
      const method = route.request().method()
      const headers = {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET,PATCH,OPTIONS',
        'access-control-allow-headers': route.request().headers()['access-control-request-headers'] ?? '*',
      }
      if (method === 'OPTIONS') return route.fulfill({ status: 204, headers })
      requests.push(method)
      if (method === 'GET') return route.fulfill({
        json: [{ data: { recipes: [recipe], logs: [], deleted: {} }, updated_at: '2026-01-01T00:00:00.000Z' }],
        headers,
      })
      if (method === 'PATCH') {
        writes.push(route.request().postDataJSON().data)
        if (outcome === 'server-rejection') return route.fulfill({
          status: 403, headers, json: { code: '42501', message: 'synthetic rejection' },
        })
        if (outcome === 'late-protection') {
          // The server write is in flight: introduce opaque local evidence
          // after preflight and after the outgoing payload has been prepared.
          await page.evaluate(({ key, raw }) => localStorage.setItem(key, raw), { key: logsKey, raw: rawJournal })
          beforeLocalApply = await storageSnapshot(page)
        }
        return route.fulfill({ json: [{ id: 'BM-TEST-TEST-TEST' }], headers })
      }
      return route.abort()
    })

    await page.goto('/#/settings')
    const sync = page.getByRole('button', { name: 'Обновить журнал' })
    await expect(sync).toBeEnabled()
    const before = await storageSnapshot(page)
    await sync.click()

    if (outcome === 'late-protection') {
      await expect(page.getByText(/^⚠️ Серверная синхронизация завершена, но локальное применение остановлено:/)).toContainText('provenance неизвестной версии')
      expect(beforeLocalApply).toBeDefined()
      expect(await storageSnapshot(page)).toEqual(beforeLocalApply)
      expect(await readJournal(page)).toBe(rawJournal)
      await expect(page.getByText(/^❌ /)).toHaveCount(0)
    } else if (outcome === 'server-rejection') {
      await expect(page.getByText(/^❌ Недостаточно прав на запись данных синхронизации/)).toBeVisible()
      expect(await storageSnapshot(page)).toEqual(before)
      await expect(page.getByText(/^⚠️ Серверная синхронизация завершена/)).toHaveCount(0)
    } else {
      await expect(page.getByText(/^✅ Готово: данные синхронизированы с сервером и сохранены на устройстве/)).toBeVisible()
      const stored = JSON.parse((await storageSnapshot(page))['brewmate.recipes.v1'] ?? '[]')
      expect(stored).toEqual(expect.arrayContaining([expect.objectContaining({ id: recipe.id, title: recipe.title })]))
      expect(JSON.parse((await readJournal(page)) ?? '[]')).toEqual(expect.arrayContaining([expect.objectContaining({ id: healthyLog.id, notes: healthyLog.notes })]))
    }

    await expect(sync).toBeEnabled()
    if (outcome !== 'success') await expect(page.getByText(/^✅ Готово: данные синхронизированы/)).toHaveCount(0)
    expect(requests).toEqual(['GET', 'PATCH'])
    expect(writes).toHaveLength(1)
    expect(writes[0]).toMatchObject({
      recipes: expect.arrayContaining([expect.objectContaining({ id: recipe.id })]),
      logs: expect.arrayContaining([expect.objectContaining({ id: healthyLog.id })]),
    })
  })
}


const beansKey = 'brewmate.beans.v1'
const localBean = { id: 'backup-bean-overlap', name: 'Local bean', createdAt: 100, updatedAt: 110 }

const beanImportCases = [
  { title: 'newer independent bean', beans: [{ ...localBean, name: 'Incoming bean', createdAt: 120, updatedAt: 125 }], deleted: {}, refuse: true },
  { title: 'older independent bean', beans: [{ ...localBean, name: 'Incoming bean', createdAt: 90, updatedAt: 95 }], deleted: {}, refuse: true },
  { title: 'ordinary edit to the same bean', beans: [{ ...localBean, name: 'Edited bean', updatedAt: 125 }], deleted: {}, refuse: false },
  { title: 'separate bean', beans: [{ ...localBean, id: 'different-bean', name: 'Separate bean' }], deleted: {}, refuse: false, retain: true },
  { title: 'old bean without creation time', beans: [{ id: localBean.id, name: 'Legacy bean', updatedAt: 125 }], deleted: {}, refuse: false },
  { title: 'legacy deletion marker without a live bean', beans: [], deleted: { [localBean.id]: 125 }, refuse: false },
]

for (const scenario of beanImportCases) {
  test('backup bean identity: ' + scenario.title, async ({ page, context, baseURL }) => {
    const origin = new URL(baseURL!).origin
    await context.addInitScript(({ key, row, origin }) => {
      if (location.origin !== origin || localStorage.getItem('__bean_overlap_seeded')) return
      localStorage.setItem('__bean_overlap_seeded', 'yes')
      localStorage.setItem(key, JSON.stringify([row]))
    }, { key: beansKey, row: localBean, origin })
    await page.goto('/#/settings')
    await expect(page.getByRole('heading', { name: 'Настройки', exact: true })).toBeVisible()
    const before = await storageSnapshot(page)
    expect(JSON.parse(before[beansKey]!)).toEqual([localBean])
    await upload(page, { app: 'brewmate', version: 1, recipes: [recipe], beans: scenario.beans, deleted: scenario.deleted })
    await expect(page.getByText(/В файле: рецептов 1|записи о зерне с одинаковым ID/)).toBeVisible()
    const after = await storageSnapshot(page)
    if (scenario.refuse) {
      await expect(page.getByText(/записи о зерне с одинаковым ID/)).toBeVisible()
      await expect(page.getByText(/Импорт завершён/)).toHaveCount(0)
      expect(after).toEqual(before)
    } else {
      await expect(page.getByText(/В файле: рецептов 1/)).toBeVisible()
      expect(JSON.parse(after['brewmate.recipes.v1']!)).toEqual([recipe])
      expect(JSON.parse(after[beansKey]!)).toEqual(scenario.retain ? [...scenario.beans, localBean] : scenario.beans)
      expect(JSON.parse(after[deletedKey]!)).toEqual(scenario.deleted)
    }
    const reopened = await context.newPage()
    await reopened.goto('/#/settings')
    await expect(reopened.getByRole('heading', { name: 'Настройки', exact: true })).toBeVisible()
    expect(await storageSnapshot(reopened)).toEqual(after)
    await reopened.close()
  })
}
