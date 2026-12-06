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

async function seedProtected(context: BrowserContext, raw = rawJournal, deleted = rawDeleted, recipes: (Omit<typeof recipe, 'steps'> & { steps: { duration: number; pourTo: number; note?: string }[] })[] = []) {
  await context.addInitScript(({ key, raw, deletedKey, deleted, recipes }) => {
    // Shared origin marker: never reseed on reload or in a second tab.
    // Otherwise an overwrite bug could be hidden by the test fixture.
    if (location.origin !== 'http://127.0.0.1:4173' ||
        localStorage.getItem('__recovery_e2e_seeded') === 'yes') return
    localStorage.setItem(key, raw)
    localStorage.setItem(deletedKey, deleted)
    if (recipes.length) localStorage.setItem('brewmate.recipes.v1', JSON.stringify(recipes))
    localStorage.setItem('__recovery_e2e_seeded', 'yes')
    localStorage.setItem('brewmate.sync.v1', JSON.stringify({
      url: 'https://journal-recovery.invalid', anonKey: 'synthetic-key', code: 'BM-TEST-TEST-TEST',
    }))
  }, { key: logsKey, raw, deletedKey, deleted, recipes })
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

const entry = '/#/journal/' + log.id
const notes = (page: Page) => page.getByPlaceholder('Кисло — помол мельче; горчит — вода холоднее…')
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
  await page.getByRole('button', { name: 'Удалить запись' }).click()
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
  // The missing failure message alone is not acknowledgement: the lock may
  // still be queued. Require both the persisted result and the completed UI.
  await expect.poll(async () => JSON.parse((await readJournal(page))!)[0]).toMatchObject({ notes: '', rating: 4 })
  await expect(page.getByText('Сохранение заметки…', { exact: true })).toHaveCount(0)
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
  await page.getByRole('button', { name: 'Удалить запись' }).click()
  await expect(page).toHaveURL(/#\/journal\/opaque-recovery-e2e$/)
  await expect(page.getByText('Удаление не выполнено. Запись оставлена в журнале.')).toBeVisible()
  expect(await readJournal(page)).toBe(before)
  expect(JSON.parse((await readDeleted(page))!)).toEqual(markers)

  await failWrites(page, logsKey)
  await page.getByRole('button', { name: 'Удалить запись' }).click()
  await expect(page).toHaveURL(/#\/journal\/opaque-recovery-e2e$/)
  await expect(page.getByText(/Метка удаления сохранена, но запись ещё осталась/)).toBeVisible()
  expect(await readJournal(page)).toBe(before)
  const partial = JSON.parse((await readDeleted(page))!)
  expect(partial[log.id]).toBeGreaterThanOrEqual(log.updatedAt)
  expect(partial.historical).toBe(50)

  await page.reload()
  await expect(page.getByText(/Метка удаления сохранена, но запись ещё осталась/)).toBeVisible()
  await allowWrites(page)
  await page.getByRole('button', { name: 'Удалить запись' }).click()
  await expect(page).toHaveURL(/#\/journal$/)
  expect(JSON.parse((await readJournal(page))!)).toEqual([])
  expect(JSON.parse((await readDeleted(page))!).historical).toBe(50)
})

test('healthy journal deletion commits both keys before navigating', async ({ context, page }) => {
  await seedProtected(context, JSON.stringify([healthyLog]))
  await page.goto(entry)
  await expect(notes(page)).toHaveValue('saved note')
  await page.getByRole('button', { name: 'Удалить запись' }).click()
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
    await expect(page.getByText(/Удаление не подтверждено/)).toBeVisible()
    await expect(page).toHaveURL(/\/edit$/)
    await expect(warning(page)).toContainText('Не удалось сохранить данные')
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))).toEqual([recipe])
    expect(JSON.parse((await readDeleted(page))!)).toEqual(historical)

    // Stay in the same document: reloading here would erase the pending intent
    // before the operation under test.
    await allowWrites(page)
    await page.getByRole('button', { name: /Журнал/ }).click()
    await page.getByText(log.title, { exact: true }).click()
    await expect(notes(page)).toHaveValue('saved note')
    if (partial) await failWrites(page, logsKey)
    await page.getByRole('button', { name: 'Удалить запись' }).click()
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
    await page.getByRole('button', { name: /Заваривание/ }).click()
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
    await page.getByRole('button', { name: /Синхронизировать/ }).click()
    await expect(page.getByText(/Готово: данные синхронизированы с сервером/)).toBeVisible()
    expect(writes).toHaveLength(1)
    expect(writes[0]).toMatchObject({ recipes: [], logs: [], deleted: committed })
    expect(JSON.parse((await readDeleted(page))!)).toEqual(committed)
    expect(JSON.parse((await readJournal(page))!)).toEqual([])
    await page.reload()
    await page.getByRole('button', { name: /Заваривание/ }).click()
    await expect(page.getByText(recipe.title, { exact: true })).toHaveCount(0)
  })
}

for (const operation of ['sync', 'import'] as const) {
  test('unconfirmed recipe deletion blocks ' + operation + ' until confirmed (A-03)', async ({ context, page }) => {
    const historical = { historical: 50 }
    await seedProtected(context, JSON.stringify([healthyLog]), JSON.stringify(historical), [recipe])
    await injectWriteFailure(context)
    await page.goto('/#/brew/' + recipe.id + '/edit')
    await expect(page.getByPlaceholder('V60 15 г')).toHaveValue(recipe.title)
    await failWrites(page, deletedKey)
    await page.getByRole('button', { name: 'Удалить рецепт' }).click()
    await expect(page.getByText(/Удаление не подтверждено/)).toBeVisible()
    await expect(page).toHaveURL(/\/edit$/)
    await expect(warning(page)).toContainText('Не удалось сохранить данные')
    const readRecipes = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))
    expect(await readRecipes()).toEqual([recipe])
    expect(JSON.parse((await readDeleted(page))!)).toEqual(historical)
    await allowWrites(page)
    const calls: string[] = []
    const remote = { recipes: [recipe], logs: [healthyLog], deleted: historical }
    await context.route('https://journal-recovery.invalid/**', async route => {
      const method = route.request().method()
      calls.push(method)
      const headers = {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET,PATCH,OPTIONS',
        'access-control-allow-headers': route.request().headers()['access-control-request-headers'] ?? '*',
      }
      if (method === 'OPTIONS') return route.fulfill({ status: 204, headers })
      if (method === 'GET') return route.fulfill({
        json: [{ data: remote, updated_at: '2026-01-01T00:00:00.000Z' }], headers,
      })
      if (method === 'PATCH') return route.fulfill({ json: [{ id: 'BM-TEST-TEST-TEST' }], headers })
      return route.abort()
    })
    await page.getByRole('button', { name: /Заваривание/ }).click()
    await page.getByRole('button', { name: 'Настройки' }).click()
    const before = await storageSnapshot(page)
    const invoke = async () => {
      if (operation === 'sync') await page.getByRole('button', { name: /Синхронизировать/ }).click()
      else await upload(page, remote)
    }
    await invoke()
    await expect(page.getByText(/неподтверждённые или изменившиеся метки удаления|Готово: данные синхронизированы|Импортировано: рецептов/)).toBeVisible()
    expect(await readRecipes()).toEqual([recipe])
    expect(await storageSnapshot(page)).toEqual(before)
    expect(calls).toEqual([])
    await expect(page.getByText(/неподтверждённые или изменившиеся метки удаления/)).toBeVisible()
    // Resolve the original intent using the already supported journal deletion
    // retry path. Never make a rejected marker confirmed just by importing.
    await page.getByRole('button', { name: /Журнал/ }).click()
    await page.getByText(log.title, { exact: true }).click()
    await page.getByRole('button', { name: 'Удалить запись' }).click()
    await expect(page).toHaveURL(/#\/journal$/)
    const committed = JSON.parse((await readDeleted(page))!)
    expect(committed[recipe.id]).toBeGreaterThanOrEqual(recipe.updatedAt)
    expect(committed[log.id]).toBeGreaterThanOrEqual(log.updatedAt)
    await page.getByRole('button', { name: /Заваривание/ }).click()
    await page.getByRole('button', { name: 'Настройки' }).click()
    await invoke()
    await expect(page.getByText(operation === 'sync' ? /Готово: данные синхронизированы/ : /Импортировано: рецептов/)).toBeVisible()
    expect(await readRecipes()).toEqual([])
    expect(JSON.parse((await readDeleted(page))!)).toEqual(committed)
    if (operation === 'sync') expect(calls).toContain('PATCH')
  })
}

test('R2-02: recipe deletion waiting for a lock is not persisted before reload', async ({ context, page }) => {
  const historical = { historical: 50 }
  await seedProtected(context, JSON.stringify([healthyLog]), JSON.stringify(historical), [recipe])
  await page.goto('/#/brew/' + recipe.id + '/edit')
  await expect(page.getByPlaceholder('V60 15 г')).toHaveValue(recipe.title)
  const barrier = await context.newPage()
  await barrier.goto('/#/journal')
  const lockName = 'brewmate:journal-mutation:v1'
  await barrier.evaluate(name => new Promise<void>((resolve, reject) => {
    void navigator.locks.request(name, async () => {
      resolve()
      await new Promise<void>(done => window.addEventListener('release-recipe-delete', () => done(), { once: true }))
    }).catch(reject)
  }), lockName)
  const readRecipes = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))
  try {
    await page.getByRole('button', { name: 'Удалить рецепт' }).click()
    await expect.poll(() => barrier.evaluate(async name =>
      (await navigator.locks.query()).pending?.filter(lock => lock.name === name).length ?? 0, lockName)).toBe(1)
    expect.soft(await readRecipes()).toEqual([recipe])
    expect(JSON.parse((await readDeleted(page))!)).toEqual(historical)
    await page.reload()
  } finally {
    await barrier.evaluate(() => window.dispatchEvent(new Event('release-recipe-delete')))
  }
  await barrier.evaluate(name => navigator.locks.request(name, () => undefined), lockName)
  await expect.poll(readRecipes).toEqual([recipe])
  expect(JSON.parse((await readDeleted(page))!)).toEqual(historical)
  await barrier.close()
  // The stale cloud still has the recipe. A cancelled operation must leave
  // both sides live, not publish or reconstruct a deletion on synchronization.
  const writes: unknown[] = []
  await context.route('https://journal-recovery.invalid/**', async route => {
    const method = route.request().method()
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET,PATCH,OPTIONS',
      'access-control-allow-headers': route.request().headers()['access-control-request-headers'] ?? '*',
    }
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers })
    if (method === 'GET') return route.fulfill({ json: [{ data: { recipes: [recipe], logs: [healthyLog], deleted: historical }, updated_at: '2026-01-01T00:00:00.000Z' }], headers })
    if (method === 'PATCH') {
      writes.push(route.request().postDataJSON().data)
      return route.fulfill({ json: [{ id: 'BM-TEST-TEST-TEST' }], headers })
    }
    return route.abort()
  })
  await page.goto('/#/settings')
  await page.getByRole('button', { name: /Синхронизировать/ }).click()
  await expect(page.getByText(/Готово: данные синхронизированы/)).toBeVisible()
  expect(writes).toHaveLength(1)
  expect(writes[0]).toMatchObject({ recipes: [recipe], logs: [healthyLog], deleted: historical })
  expect(await readRecipes()).toEqual([recipe])
  expect(JSON.parse((await readDeleted(page))!)).toEqual(historical)
})

test('R2-02: marker-only recipe deletion survives reload, retry and stale remote sync', async ({ context, page, browser }, testInfo) => {
  const historical = { historical: 50 }
  await seedProtected(context, JSON.stringify([healthyLog]), JSON.stringify(historical), [recipe])
  await injectWriteFailure(context)
  await page.goto('/#/brew/' + recipe.id + '/edit')
  await failWrites(page, 'brewmate.recipes.v1')
  await page.getByRole('button', { name: 'Удалить рецепт' }).click()
  await expect(page.getByText(/Метка удаления сохранена, но рецепт ещё остался/).first()).toBeVisible()
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))).toEqual([recipe])
  const confirmed = JSON.parse((await readDeleted(page))!)
  expect(confirmed[recipe.id]).toBeGreaterThanOrEqual(recipe.updatedAt)
  expect(confirmed.historical).toBe(50)
  await page.reload()
  await expect(page.getByRole('alert').filter({ hasText: /Метка удаления сохранена/ })).toBeVisible()
  await allowWrites(page)
  // Export the recoverable intermediate state before retrying the entity write.
  await page.goto('/#/settings')
  const [backupFile] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Скачать копию$/ }).click()])
  const backupPath = testInfo.outputPath('marker-only-recipe.json')
  await backupFile.saveAs(backupPath)
  const backup = JSON.parse(await readFile(backupPath, 'utf8'))
  expect(backup).toMatchObject({ recipes: [recipe], logs: [healthyLog], deleted: confirmed })
  const restored = await browser.newContext({ baseURL: 'http://127.0.0.1:4173', serviceWorkers: 'block' })
  try {
    const clean = await restored.newPage()
    await clean.goto('/#/settings')
    await upload(clean, backup)
    await expect(clean.getByText(/Импортировано:/)).toBeVisible()
    expect(await clean.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))).toEqual([])
    expect(JSON.parse((await readDeleted(clean))!)).toEqual(confirmed)
    expect(JSON.parse((await readJournal(clean))!)).toEqual([healthyLog])
  } finally { await restored.close() }
  await page.goto('/#/brew/' + recipe.id + '/edit')
  await page.getByRole('button', { name: 'Удалить рецепт' }).click()
  await expect(page).toHaveURL(/#\/$/)
  expect(JSON.parse((await readDeleted(page))!)).toEqual(confirmed)
  const writes: unknown[] = []
  await context.route('https://journal-recovery.invalid/**', async route => {
    const method = route.request().method()
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET,PATCH,OPTIONS',
      'access-control-allow-headers': route.request().headers()['access-control-request-headers'] ?? '*',
    }
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers })
    if (method === 'GET') return route.fulfill({ json: [{ data: { recipes: [recipe], logs: [healthyLog], deleted: historical }, updated_at: '2026-01-01T00:00:00.000Z' }], headers })
    if (method === 'PATCH') {
      writes.push(route.request().postDataJSON().data)
      return route.fulfill({ json: [{ id: 'BM-TEST-TEST-TEST' }], headers })
    }
    return route.abort()
  })
  await page.getByRole('button', { name: 'Настройки' }).click()
  await page.getByRole('button', { name: /Синхронизировать/ }).click()
  await expect(page.getByText(/Готово: данные синхронизированы/)).toBeVisible()
  expect(writes).toHaveLength(1)
  expect(writes[0]).toMatchObject({ recipes: [], deleted: expect.objectContaining({ [recipe.id]: expect.any(Number), historical: 50 }) })
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))).toEqual([])
  expect(JSON.parse((await readJournal(page))!)).toEqual([healthyLog])
})

test('R2-02: no Web Locks means no recipe removal or tombstone and backup remains available', async ({ context, page }, testInfo) => {
  const historical = { historical: 50 }
  await seedProtected(context, JSON.stringify([healthyLog]), JSON.stringify(historical), [recipe])
  await context.addInitScript(() => Object.defineProperty(navigator, 'locks', { value: undefined }))
  await page.goto('/#/brew/' + recipe.id + '/edit')
  await page.getByRole('button', { name: 'Удалить рецепт' }).click()
  await expect(page.getByText(/Браузер не поддерживает безопасную совместную запись/)).toBeVisible()
  await expect(page).toHaveURL(/\/edit$/)
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))).toEqual([recipe])
  expect(JSON.parse((await readDeleted(page))!)).toEqual(historical)
  await page.goto('/#/settings')
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: /Скачать копию$/ }).click(),
  ])
  const path = testInfo.outputPath('no-lock-backup.json')
  await download.saveAs(path)
  expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ recipes: [recipe], deleted: historical })
})


// Judge v3: actual current-build pages, one shared localStorage, no reseed.
const r3Recipe = { ...recipe, steps: [{ duration: 45, pourTo: 60, note: 'bloom' }] }
const r3Other = { ...r3Recipe, id: 'r3-other', title: 'R3 other recipe' }
const r3Read = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))
const r3Card = (page: Page, title: string) => page.locator('.card').filter({ hasText: title })
const r3Edit = (page: Page, id: string) => page.goto('/#/brew/' + id + '/edit')
const r3Save = (page: Page) => page.getByRole('button', { name: 'Сохранить', exact: true }).click()
const r3Remove = (page: Page) => page.getByRole('button', { name: 'Удалить рецепт' }).click()
const r3Seed = (context: BrowserContext, recipes = [r3Recipe]) =>
  seedProtected(context, JSON.stringify([healthyLog]), '{}', recipes)

test('R3-T01: marker-only deletion cannot be undone by ordinary favorite', async ({ context, page }) => {
  await r3Seed(context)
  await injectWriteFailure(context)
  await page.goto('/#/')
  await r3Edit(page, r3Recipe.id)
  await failWrites(page, 'brewmate.recipes.v1')
  await r3Remove(page)
  await expect(page.getByText(/Метка удаления сохранена, но рецепт ещё остался/).first()).toBeVisible()
  const marker = JSON.parse((await readDeleted(page))!)[r3Recipe.id]
  expect(marker).toBeGreaterThanOrEqual(r3Recipe.updatedAt)
  expect(await r3Read(page)).toEqual([r3Recipe])
  await allowWrites(page)
  if (await warning(page).isVisible()) await warning(page).getByRole('button', { name: 'Закрыть' }).click()
  await page.getByRole('button', { name: '← Назад' }).click()
  await expect(page).toHaveURL(/#\/$/)
  const favorite = r3Card(page, r3Recipe.title).getByRole('button', { name: 'В избранное' })
  // A filtered/disabled deleted item is also a valid safe UI.
  if (await favorite.isVisible() && await favorite.isEnabled()) {
    await favorite.click()
    await expect(page.getByRole('alert').filter({ hasText: /Рецепт.*удалён/ }).or(r3Card(page, r3Recipe.title).getByRole('button', { name: 'Убрать из избранного' })).first()).toBeVisible()
  }
  await page.reload()
  const stored = await r3Read(page) as (typeof r3Recipe)[]
  expect.soft(stored.filter(r => r.id === r3Recipe.id && r.updatedAt > marker)).toEqual([])
  expect(JSON.parse((await readDeleted(page))!)[r3Recipe.id]).toBe(marker)
  await r3SyncDeleted(context, page)
})

test('R3-T02: a stale current-build tab cannot favorite a deleted recipe', async ({ context, page }) => {
  await r3Seed(context)
  await page.goto('/#/')
  const stale = await context.newPage()
  await stale.goto('/#/')
  await expect(r3Card(stale, r3Recipe.title)).toBeVisible()
  await r3Edit(page, r3Recipe.id)
  await r3Remove(page)
  await expect(page).toHaveURL(/#\/$/)
  expect(await r3Read(page)).toEqual([])
  const favorite = r3Card(stale, r3Recipe.title).getByRole('button', { name: 'В избранное' })
  if (await favorite.isVisible() && await favorite.isEnabled()) {
    await favorite.click()
    await expect(stale.getByRole('alert').filter({ hasText: /Рецепт.*удалён/ }).or(r3Card(stale, r3Recipe.title).getByRole('button', { name: 'Убрать из избранного' })).first()).toBeVisible()
  }
  await stale.reload()
  expect.soft(await r3Read(stale)).toEqual([])
  await expect.soft(r3Card(stale, r3Recipe.title)).toHaveCount(0)
  await r3SyncDeleted(context, stale)
})

test('R3-T03: a stale editor cannot recreate a deleted recipe', async ({ context, page }) => {
  await r3Seed(context)
  const stale = await context.newPage()
  await r3Edit(page, r3Recipe.id)
  await r3Edit(stale, r3Recipe.id)
  await stale.getByPlaceholder('V60 15 г').fill('R3 stale edit')
  await r3Remove(page)
  await expect(page).toHaveURL(/#\/$/)
  await r3Save(stale)
  await expect(stale.getByText(/Рецепт.*(удалён|удален|не найден|изменился)/i).first()).toBeVisible()
  expect(await r3Read(page)).toEqual([])
})

test('R3-T04: two stale creators both survive reload and backup', async ({ context, page }, testInfo) => {
  await r3Seed(context)
  const second = await context.newPage()
  await page.goto('/#/')
  await second.goto('/#/')
  await page.getByRole('button', { name: 'Новый рецепт' }).click()
  await second.getByRole('button', { name: 'Новый рецепт' }).click()
  await page.getByPlaceholder('V60 15 г').fill('R3 create A')
  await second.getByPlaceholder('V60 15 г').fill('R3 create B')
  await r3Save(page)
  await expect(page).toHaveURL(/#\/$/)
  await r3Save(second)
  await expect(second).toHaveURL(/#\/$/)
  await second.reload()
  await expect(r3Card(second, 'R3 create A')).toBeVisible()
  await expect(r3Card(second, 'R3 create B')).toBeVisible()
  await second.getByRole('button', { name: 'Настройки' }).click()
  const [file] = await Promise.all([second.waitForEvent('download'), second.getByRole('button', { name: /Скачать копию$/ }).click()])
  const path = testInfo.outputPath('r3-concurrent-create.json')
  await file.saveAs(path)
  const exported = JSON.parse(await readFile(path, 'utf8'))
  expect(exported.recipes.map((r: typeof recipe) => r.title).sort()).toEqual([r3Recipe.title, 'R3 create A', 'R3 create B'].sort())
})

test('R3-T05: edits of different recipes preserve both changes', async ({ context, page }) => {
  await r3Seed(context, [r3Recipe, r3Other])
  const second = await context.newPage()
  await r3Edit(page, r3Recipe.id)
  await r3Edit(second, r3Other.id)
  await page.getByPlaceholder('V60 15 г').fill('R3 edited A')
  await second.getByPlaceholder('V60 15 г').fill('R3 edited B')
  await r3Save(page)
  await expect(page).toHaveURL(/#\/$/)
  await r3Save(second)
  await expect(second).toHaveURL(/#\/$/)
  await second.reload()
  expect((await r3Read(second)).map((r: typeof recipe) => r.title).sort()).toEqual(['R3 edited A', 'R3 edited B'])
})

test('R3-T05: same recipe editor conflict is explicit, never silent overwrite', async ({ context, page }) => {
  await r3Seed(context)
  const second = await context.newPage()
  await r3Edit(page, r3Recipe.id)
  await r3Edit(second, r3Recipe.id)
  await page.getByPlaceholder('V60 15 г').fill('R3 first edit')
  await second.getByPlaceholder('V60 15 г').fill('R3 conflicting edit')
  await r3Save(page)
  await expect(page).toHaveURL(/#\/$/)
  await r3Save(second)
  await expect(second.getByText(/Рецепт.*(изменился|конфликт)/i).first()).toBeVisible()
  expect(await r3Read(page)).toMatchObject([{ id: r3Recipe.id, title: 'R3 first edit' }])
})

test('R3-T07: failed recipe save remains a draft, retry commits only on success', async ({ context, page }) => {
  await r3Seed(context)
  await injectWriteFailure(context)
  await r3Edit(page, r3Recipe.id)
  await page.getByPlaceholder('V60 15 г').fill('R3 retry edit')
  await failWrites(page, 'brewmate.recipes.v1')
  await r3Save(page)
  await expect(warning(page)).toBeVisible()
  await expect(page.getByPlaceholder('V60 15 г')).toHaveValue('R3 retry edit')
  expect(await r3Read(page)).toEqual([r3Recipe])
  await allowWrites(page)
  await r3Save(page)
  await expect(page).toHaveURL(/#\/$/)
  await page.reload()
  expect(await r3Read(page)).toMatchObject([{ id: r3Recipe.id, title: 'R3 retry edit' }])
})


test('R3-T06: stale CoffeeJSON import preserves new recipes and confirmed deletion', async ({ context, page }) => {
  await r3Seed(context, [r3Recipe, r3Other])
  const stale = await context.newPage()
  await page.goto('/#/')
  await stale.goto('/#/settings')
  await r3Edit(page, r3Recipe.id)
  await r3Remove(page)
  await expect(page).toHaveURL(/#\/$/)
  await page.getByRole('button', { name: 'Новый рецепт' }).click()
  await page.getByPlaceholder('V60 15 г').fill('R3 concurrent new')
  await r3Save(page)
  await expect(page).toHaveURL(/#\/$/)
  const [chooser] = await Promise.all([
    stale.waitForEvent('filechooser'),
    stale.getByRole('button', { name: /Рецепты из CoffeeJSON/ }).click(),
  ])
  await chooser.setFiles({
    name: 'r3-coffeejson.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ coffeejson: '1.0', recipes: [{
      title: 'R3 imported recipe', method: 'pour_over', brewer: { id: 'hario-v60' },
      coffee: { value: 15, unit: 'gram' }, water: { value: 250, unit: 'gram' },
      steps: [{ kind: 'bloom', at_s: 0, to_water: { value: 45, unit: 'gram' } }], finish_s: 150,
    }] })),
  })
  await expect(stale.getByText(/Импортировано рецептов: 1/)).toBeVisible()
  expect((await r3Read(stale)).map((r: typeof recipe) => r.title).sort()).toEqual([r3Other.title, 'R3 concurrent new', 'R3 imported recipe'].sort())
})

test('R3-T06: stale backup export reads current recipes, ordinary restore merges', async ({ context, page }, testInfo) => {
  await r3Seed(context, [r3Recipe, r3Other])
  const stale = await context.newPage()
  await page.goto('/#/')
  await stale.goto('/#/settings')
  await r3Edit(page, r3Recipe.id)
  await r3Remove(page)
  await expect(page).toHaveURL(/#\/$/)
  await r3Edit(page, r3Other.id)
  await page.getByPlaceholder('V60 15 г').fill('R3 preserved edit')
  await r3Save(page)
  await expect(page).toHaveURL(/#\/$/)
  const [file] = await Promise.all([stale.waitForEvent('download'), stale.getByRole('button', { name: /Скачать копию$/ }).click()])
  const path = testInfo.outputPath('r3-stale-export.json')
  await file.saveAs(path)
  const exported = JSON.parse(await readFile(path, 'utf8'))
  expect.soft(exported.recipes).toMatchObject([{ id: r3Other.id, title: 'R3 preserved edit' }])
  expect.soft(exported.recipes).toHaveLength(1)
  await upload(stale, { app: 'brewmate', version: 1, recipes: [r3Recipe, r3Other, { ...r3Recipe, id: 'r3-backup-added', title: 'R3 backup added' }] })
  await expect(stale.getByText(/Импортировано:/)).toBeVisible()
  expect((await r3Read(stale)).map((r: typeof recipe) => r.title).sort()).toEqual(['R3 backup added', 'R3 preserved edit'])
})

test('R3-T07: offline with no Web Locks cannot acknowledge recipe creation', async ({ context, page }) => {
  await r3Seed(context)
  await context.addInitScript(() => Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined }))
  await page.goto('/#/')
  await context.setOffline(true)
  await page.getByRole('button', { name: 'Новый рецепт' }).click()
  await page.getByPlaceholder('V60 15 г').fill('R3 unavailable lock')
  await r3Save(page)
  await expect(page.getByPlaceholder('V60 15 г')).toHaveValue('R3 unavailable lock')
  expect(await r3Read(page)).toEqual([r3Recipe])
})

async function r3SyncDeleted(context: BrowserContext, page: Page) {
  const writes: unknown[] = []
  await context.route('https://journal-recovery.invalid/**', async route => {
    const method = route.request().method()
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET,PATCH,OPTIONS',
      'access-control-allow-headers': route.request().headers()['access-control-request-headers'] ?? '*',
    }
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers })
    if (method === 'GET') return route.fulfill({ json: [{ data: { recipes: [r3Recipe], logs: [healthyLog], deleted: {} }, updated_at: '2026-01-01T00:00:00.000Z' }], headers })
    if (method === 'PATCH') {
      writes.push(route.request().postDataJSON().data)
      return route.fulfill({ json: [{ id: 'BM-TEST-TEST-TEST' }], headers })
    }
    return route.abort()
  })
  await page.goto('/#/settings')
  await page.getByRole('button', { name: /Синхронизировать/ }).click()
  await expect(page.getByText(/Готово: данные синхронизированы/)).toBeVisible()
  expect(writes).toHaveLength(1)
  expect(writes[0]).toMatchObject({ recipes: [], deleted: expect.objectContaining({ [r3Recipe.id]: expect.any(Number) }) })
  expect(await r3Read(page)).toEqual([])
}

test('R3-T07: failed recipe read leaves bytes and draft intact; offline retry succeeds', async ({ context, page }) => {
  await r3Seed(context)
  await context.addInitScript(() => {
    const original = Storage.prototype.getItem
    Storage.prototype.getItem = function (key) {
      if (this === localStorage && key === 'brewmate.recipes.v1' && sessionStorage.getItem('__r3_fail_read') === 'yes') {
        throw new DOMException('synthetic read failure', 'SecurityError')
      }
      return original.call(this, key)
    }
  })
  await r3Edit(page, r3Recipe.id)
  await page.getByPlaceholder('V60 15 г').fill('R3 read retry')
  await page.evaluate(() => sessionStorage.setItem('__r3_fail_read', 'yes'))
  await r3Save(page)
  await expect(page.getByPlaceholder('V60 15 г')).toHaveValue('R3 read retry')
  await expect(page.getByText(/(не удалось|ошибка|хранилищ)/i).first()).toBeVisible()
  await page.evaluate(() => sessionStorage.removeItem('__r3_fail_read'))
  expect(await r3Read(page)).toEqual([r3Recipe])
  await context.setOffline(true)
  await r3Save(page)
  await expect(page).toHaveURL(/#\/$/)
  expect(await r3Read(page)).toMatchObject([{ id: r3Recipe.id, title: 'R3 read retry' }])
})

for (const cancel of [true, false]) {
  test('R3-T07: queued recipe edit ' + (cancel ? 'cancels on route departure' : 'times out without acknowledgement'), async ({ context, page }) => {
    test.setTimeout(30000)
    await r3Seed(context)
    await r3Edit(page, r3Recipe.id)
    await page.getByPlaceholder('V60 15 г').fill('R3 queued edit')
    const barrier = await context.newPage()
    await barrier.goto('/#/journal')
    const lockName = 'brewmate:journal-mutation:v1'
    await barrier.evaluate(name => new Promise<void>((resolve, reject) => {
      void navigator.locks.request(name, async () => {
        resolve()
        await new Promise<void>(done => window.addEventListener('release-r3', () => done(), { once: true }))
      }).catch(reject)
    }), lockName)
    try {
      await r3Save(page)
      await expect.poll(() => barrier.evaluate(async name =>
        (await navigator.locks.query()).pending?.filter(lock => lock.name === name).length ?? 0, lockName)).toBe(1)
      expect(await r3Read(barrier)).toEqual([r3Recipe])
      if (cancel) await page.goto('/#/journal')
      else {
        await expect(page.getByText(/занят другой вкладкой/)).toBeVisible({ timeout: 13000 })
        await expect(page.getByPlaceholder('V60 15 г')).toHaveValue('R3 queued edit')
      }
    } finally {
      await barrier.evaluate(() => window.dispatchEvent(new Event('release-r3')))
    }
    await barrier.evaluate(name => navigator.locks.request(name, () => undefined), lockName)
    expect(await r3Read(barrier)).toEqual([r3Recipe])
    await barrier.close()
    if (!cancel) {
      await r3Save(page)
      await expect(page).toHaveURL(/#\/$/)
      expect(await r3Read(page)).toMatchObject([{ title: 'R3 queued edit' }])
    }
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
    const sync = page.getByRole('button', { name: /Синхронизировать/ })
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

