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
    await expect(page).toHaveURL(/#\/$/)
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
  test('backup bean identity: ' + scenario.title, async ({ page, context }) => {
    await context.addInitScript(({ key, row }) => {
      if (location.origin !== 'http://127.0.0.1:4173' || localStorage.getItem('__bean_overlap_seeded')) return
      localStorage.setItem('__bean_overlap_seeded', 'yes')
      localStorage.setItem(key, JSON.stringify([row]))
    }, { key: beansKey, row: localBean })
    await page.goto('/#/settings')
    await expect(page.getByRole('heading', { name: 'Настройки' })).toBeVisible()
    const before = await storageSnapshot(page)
    expect(JSON.parse(before[beansKey]!)).toEqual([localBean])
    await upload(page, { app: 'brewmate', version: 1, recipes: [recipe], beans: scenario.beans, deleted: scenario.deleted })
    await expect(page.getByText(/Импортировано: рецептов 1|записи о зерне с одинаковым ID/)).toBeVisible()
    const after = await storageSnapshot(page)
    if (scenario.refuse) {
      await expect(page.getByText(/записи о зерне с одинаковым ID/)).toBeVisible()
      await expect(page.getByText(/Импортировано:/)).toHaveCount(0)
      expect(after).toEqual(before)
    } else {
      await expect(page.getByText(/Импортировано: рецептов 1/)).toBeVisible()
      expect(JSON.parse(after['brewmate.recipes.v1']!)).toEqual([recipe])
      expect(JSON.parse(after[beansKey]!)).toEqual(scenario.retain ? [...scenario.beans, localBean] : scenario.beans)
      expect(JSON.parse(after[deletedKey]!)).toEqual(scenario.deleted)
    }
    const reopened = await context.newPage()
    await reopened.goto('/#/settings')
    await expect(reopened.getByRole('heading', { name: 'Настройки' })).toBeVisible()
    expect(await storageSnapshot(reopened)).toEqual(after)
    await reopened.close()
  })
}

for (const collision of [true, false]) {
  test('backup after sibling UI bean create: ' + (collision ? 'conflicting ID' : 'independent recipe'), async ({ context, page }) => {
    await page.goto('/#/settings')
    await expect(page.getByRole('heading', { name: 'Настройки' })).toBeVisible()
    expect(JSON.parse((await storageSnapshot(page))[beansKey]!)).toEqual([])
    const sibling = await context.newPage()
    await sibling.goto('/#/beans')
    await sibling.getByRole('button', { name: 'Добавить зерно' }).click()
    const name = 'Created in sibling tab'
    await sibling.getByPlaceholder('Эфиопия Иргачефф').fill(name)
    await expect.poll(async () => JSON.parse((await storageSnapshot(sibling))[beansKey]!)[0]?.name).toBe(name)
    const before = await storageSnapshot(page)
    const persisted = JSON.parse(before[beansKey]!)
    expect(persisted).toHaveLength(1)
    expect(persisted[0]).toMatchObject({ name, id: expect.any(String), createdAt: expect.any(Number), updatedAt: expect.any(Number) })
    const imported = { ...persisted[0], createdAt: persisted[0].createdAt + 5000, updatedAt: persisted[0].updatedAt + 6000, name: 'Independent conflicting bean' }
    await upload(page, { app: 'brewmate', version: 1, recipes: [recipe], beans: collision ? [imported] : [], deleted: {} })
    await expect(page.getByText(/Импортировано: рецептов 1|записи о зерне с одинаковым ID/)).toBeVisible()
    const after = await storageSnapshot(page)
    console.log('Actual sibling outcome', JSON.stringify({ collision, beansBefore: persisted, beansAfter: JSON.parse(after[beansKey]!), recipeImported: !!after['brewmate.recipes.v1']?.includes(recipe.id) }))
    if (collision) {
      expect(after).toEqual(before)
      await expect(page.getByText(/записи о зерне с одинаковым ID/)).toBeVisible()
    } else {
      await expect(page.getByText(/Импортировано: рецептов 1/)).toBeVisible()
      expect(JSON.parse(after[beansKey]!)).toEqual(persisted)
      expect(JSON.parse(after['brewmate.recipes.v1']!)).toContainEqual(recipe)
    }
    const reopened = await context.newPage()
    await reopened.goto('/#/settings')
    await expect(reopened.getByRole('heading', { name: 'Настройки' })).toBeVisible()
    expect(await storageSnapshot(reopened)).toEqual(after)
  })
}

for (const [label, stored] of [
  ['malformed JSON', '{invalid'],
  ['duplicate ID rows', JSON.stringify([localBean, { ...localBean, name: 'Another saved row' }])],
] as const) {
  test('refuse backup when persisted Bean list contains ' + label, async ({ page }) => {
    await page.goto('/#/settings')
    await expect(page.getByRole('heading', { name: 'Настройки' })).toBeVisible()
    await page.evaluate(({ key, stored }) => localStorage.setItem(key, stored), { key: beansKey, stored })
    const before = await storageSnapshot(page)
    expect(before[beansKey]).toBe(stored)
    await upload(page, { app: 'brewmate', version: 1, recipes: [recipe], deleted: {} })
    await expect(page.getByText(/Не удалось безопасно прочитать исходные записи о зерне/)).toBeVisible()
    expect(await storageSnapshot(page)).toEqual(before)
    await expect(page.getByText(/Импортировано:/)).toHaveCount(0)
  })
}

test('backup import cannot discard this tab’s unsaved Bean edit', async ({ context, page }) => {
  await context.addInitScript(({ key, row }) => {
    if (location.origin !== 'http://127.0.0.1:4173' || localStorage.getItem('__bean_unsaved_seeded')) return
    localStorage.setItem('__bean_unsaved_seeded', 'yes')
    localStorage.setItem(key, JSON.stringify([row]))
  }, { key: beansKey, row: localBean })
  await page.goto('/#/beans/' + localBean.id)
  const field = page.getByPlaceholder('Эфиопия Иргачефф')
  await expect(field).toHaveValue(localBean.name)
  await page.evaluate(key => {
    const original = Storage.prototype.setItem
    Object.defineProperty(window, '__restoreBeanWrite232', { value: () => { Storage.prototype.setItem = original } })
    Storage.prototype.setItem = function (k, v) {
      if (k === key) throw new DOMException('Synthetic Bean write quota', 'QuotaExceededError')
      return original.call(this, k, v)
    }
  }, beansKey)
  const unsaved = 'Preserve my unsaved edit'
  await field.fill(unsaved)
  await expect(field).toHaveValue(unsaved)
  expect(JSON.parse((await storageSnapshot(page))[beansKey]!)).toEqual([localBean])
  await page.getByRole('navigation', { name: 'Основная навигация' }).getByRole('button', { name: /Зерно/ }).click()
  await expect(page.getByText(unsaved, { exact: true })).toBeVisible()
  await page.evaluate(() => {
    (window as unknown as { __restoreBeanWrite232: () => void }).__restoreBeanWrite232()
    location.hash = '/settings'
  })
  await expect(page.getByRole('heading', { name: 'Настройки' })).toBeVisible()
  const before = await storageSnapshot(page)
  await upload(page, { app: 'brewmate', version: 1, recipes: [recipe], deleted: {} })
  await expect(page.getByText(/Импортировано: рецептов 1|Перед импортом сохраните изменения о зерне/)).toBeVisible()
  const after = await storageSnapshot(page)
  console.log('Unsaved Bean import outcome', JSON.stringify({ importedRecipe: !!after['brewmate.recipes.v1']?.includes(recipe.id), beanUnchanged: before[beansKey] === after[beansKey] }))
  expect(after).toEqual(before)
  await expect(page.getByText(/Перед импортом сохраните изменения о зерне/)).toBeVisible()
  await page.getByRole('navigation', { name: 'Основная навигация' }).getByRole('button', { name: /Зерно/ }).click()
  await expect(page.getByText(unsaved, { exact: true })).toBeVisible()
})

for (const edit of [false, true]) {
  test('backup after sibling completed Bean deletion: ' + (edit ? 'possible unsaved draft' : 'stale backup and clean reload'), async ({ page, context }) => {
    await context.addInitScript(({ key, row }) => {
      if (location.origin !== 'http://127.0.0.1:4173' || localStorage.getItem('__bean_deleted_seed')) return
      localStorage.setItem('__bean_deleted_seed', 'yes')
      localStorage.setItem(key, JSON.stringify([row]))
    }, { key: beansKey, row: localBean })

    await page.goto('/#/settings')
    await expect(page.getByRole('heading', { name: 'Настройки' })).toBeVisible()
    const sourceDownload = page.waitForEvent('download')
    await page.getByRole('button', { name: /Скачать копию$/ }).click()
    const backup = JSON.parse(await readFile((await (await sourceDownload).path())!, 'utf8'))
    expect(backup).toMatchObject({ version: 1, beans: [localBean], deleted: {} })
    // An independent recipe keeps the backup admissible even after the stale Bean is filtered out.
    backup.recipes = [recipe]

    const sibling = await context.newPage()
    await sibling.goto('/#/beans')
    if (edit) {
      await page.evaluate(() => { location.hash = '/beans/' + 'backup-bean-overlap' })
      const field = page.getByPlaceholder('Эфиопия Иргачефф')
      await expect(field).toHaveValue(localBean.name)
      await page.evaluate(key => {
        const original = Storage.prototype.setItem
        Object.defineProperty(window, '__restore232', { value: () => { Storage.prototype.setItem = original } })
        Storage.prototype.setItem = function (k, v) {
          if (k === key) throw new DOMException('Synthetic Bean write quota', 'QuotaExceededError')
          return original.call(this, k, v)
        }
      }, beansKey)
      await field.fill('Do not discard this draft')
      await expect(field).toHaveValue('Do not discard this draft')
      expect(JSON.parse((await storageSnapshot(page))[beansKey]!)).toEqual([localBean])
      await page.evaluate(() => {
        (window as unknown as { __restore232: () => void }).__restore232()
        location.hash = '/settings'
      })
      await expect(page.getByRole('heading', { name: 'Настройки' })).toBeVisible()
    }
    await sibling.getByRole('button', { name: 'Удалить: ' + localBean.name, exact: true }).click()
    await expect.poll(async () => JSON.parse((await storageSnapshot(sibling))[beansKey]!)).toEqual([])
    await expect.poll(async () => JSON.parse((await storageSnapshot(sibling))[deletedKey] ?? '{}')[localBean.id]).toBeGreaterThan(localBean.updatedAt)
    const before = await storageSnapshot(page)
    const tombstone = JSON.parse(before[deletedKey]!)[localBean.id]
    await upload(page, backup)
    await expect(page.getByText(/Импортировано: рецептов 1|Перед импортом сохраните изменения о зерне/)).toBeVisible()
    const after = await storageSnapshot(page)
    console.log('Sibling deletion + stale backup:', JSON.stringify({ edit, beforeBean: JSON.parse(before[beansKey]!), afterBean: JSON.parse(after[beansKey]!), markerBefore: tombstone, markerAfter: JSON.parse(after[deletedKey] ?? '{}')[localBean.id], recipeImported: !!after['brewmate.recipes.v1']?.includes(recipe.id) }))
    expect(after).toEqual(before)
    await expect(page.getByText(/Перед импортом сохраните изменения о зерне/)).toBeVisible()
    if (edit) {
      await page.getByRole('navigation', { name: 'Основная навигация' }).getByRole('button', { name: /Зерно/ }).click()
      await expect(page.getByText('Do not discard this draft', { exact: true })).toBeVisible()
      expect(await storageSnapshot(page)).toEqual(before)
    } else {
      await page.reload()
      await expect(page.getByRole('heading', { name: 'Настройки' })).toBeVisible()
      await upload(page, backup)
      await expect(page.getByText(/Импортировано: рецептов 1/)).toBeVisible()
      const retried = await storageSnapshot(page)
      expect(JSON.parse(retried[beansKey]!)).toEqual([])
      expect(JSON.parse(retried[deletedKey]!)[localBean.id]).toBe(tombstone)
      expect(JSON.parse(retried['brewmate.recipes.v1']!)).toContainEqual(recipe)
      const reopened = await context.newPage()
      await reopened.goto('/#/settings')
      await expect(reopened.getByRole('heading', { name: 'Настройки' })).toBeVisible()
      expect(await storageSnapshot(reopened)).toEqual(retried)
    }
  })
}

for (const boundary of ['after-read', 'during-recipe-write']) {
  test('genuine sibling commit during paused import: ' + boundary, async ({ page, context }) => {
    await context.addInitScript(({ key, row }) => {
      if (location.origin !== 'http://127.0.0.1:4173' || localStorage.getItem('__bean_race_seed')) return
      localStorage.setItem('__bean_race_seed', 'yes')
      localStorage.setItem(key, JSON.stringify([row]))
    }, { key: beansKey, row: localBean })
    await page.goto('/#/settings')
    await expect(page.getByRole('heading', { name: 'Настройки' })).toBeVisible()
    const sibling = await context.newPage()
    await sibling.goto('/#/beans/' + localBean.id)
    const field = sibling.getByPlaceholder('Эфиопия Иргачефф')
    await expect(field).toHaveValue(localBean.name)

    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'), page.getByRole('button', { name: /Загрузить из файла/ }).click(),
    ])
    await page.evaluate(({ key, boundary }) => {
      const writes: string[] = []
      Object.defineProperty(window, '__qaImportWrites', { value: writes })
      const read = Storage.prototype.getItem
      const write = Storage.prototype.setItem
      let fired = false
      const hold = (value: string | null) => {
        if (fired) return
        fired = true
        alert(JSON.stringify({ boundary, value }))
      }
      if (boundary === 'after-read') Storage.prototype.getItem = function (k) {
        const value = read.call(this, k)
        if (k === key && this === localStorage) hold(value)
        return value
      }
      Storage.prototype.setItem = function (k, v) {
        if (this === localStorage) {
          writes.push(k)
          if (boundary === 'during-recipe-write' && k === 'brewmate.recipes.v1') hold(read.call(this, key))
        }
        return write.call(this, k, v)
      }
    }, { key: beansKey, boundary })
    const newer = 'Sibling persisted during ' + boundary
    let captured: string | undefined
    let siblingSnapshot: Record<string,string|null> | undefined
    const dialogRun = page.waitForEvent('dialog', { timeout: 8000 }).then(async dialog => {
      try {
        const message = JSON.parse(dialog.message())
        expect(message.boundary).toBe(boundary)
        expect(JSON.parse(message.value)).toEqual([localBean])
        captured = message.value
        await field.fill(newer, { timeout: 3500 })
        await expect.poll(async () => JSON.parse((await storageSnapshot(sibling))[beansKey]!)[0]?.name, { timeout: 3500 }).toBe(newer)
        siblingSnapshot = await storageSnapshot(sibling)
        expect(JSON.parse(siblingSnapshot[beansKey]!)[0].updatedAt).toBeGreaterThan(localBean.updatedAt)
      } finally { await dialog.dismiss() }
    })
    await Promise.all([dialogRun, chooser.setFiles({name:'race-backup.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({
      app:'brewmate', version:1, recipes:[recipe], beans:[], deleted:{},
    }))})])
    await expect(page.getByText(/Импортировано: рецептов 1|Данные о зерне изменились/)).toBeVisible()
    await expect(page.getByText(/Импортировано: рецептов 1/)).toBeVisible()
    const writes = await page.evaluate(() => (window as unknown as { __qaImportWrites: string[] }).__qaImportWrites)
    const persisted = await storageSnapshot(page)
    await page.close()
    const reopened = await context.newPage()
    await reopened.goto('/#/settings')
    await expect(reopened.getByRole('heading', { name: 'Настройки' })).toBeVisible()
    const afterReopen = await storageSnapshot(reopened)
    console.log('Interleave confirmed', JSON.stringify({ boundary, captured, sibling: siblingSnapshot?.[beansKey], persisted: persisted[beansKey], reopened: afterReopen[beansKey], recipeApplied: !!persisted['brewmate.recipes.v1']?.includes(recipe.id) }))
    expect(afterReopen[beansKey]).toBe(siblingSnapshot?.[beansKey])
    expect(writes).toEqual(['brewmate.recipes.v1'])
    expect(JSON.parse(afterReopen['brewmate.recipes.v1']!)).toContainEqual(recipe)
  })
}

test('full backup never promotes a failed local recipe deletion marker', async ({ page, context }) => {
  const history = { historical: 50 }
  await seedProtected(context, JSON.stringify([healthyLog]), JSON.stringify(history), [recipe])
  await injectWriteFailure(context)
  await page.goto('/#/brew/' + recipe.id + '/edit')
  await expect(page.getByPlaceholder('V60 15 г')).toHaveValue(recipe.title)
  await failWrites(page, deletedKey)
  await page.getByRole('button', { name: 'Удалить рецепт' }).click()
  await expect(page).toHaveURL(/#\/$/)
  await expect(warning(page)).toContainText('Не удалось сохранить данные')
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))).toEqual([])
  expect(JSON.parse((await readDeleted(page))!)).toEqual(history)
  await allowWrites(page)
  await page.evaluate(() => { location.hash = '/settings' })
  await expect(page.getByRole('heading', { name: 'Настройки' })).toBeVisible()
  const before = await storageSnapshot(page)
  await upload(page, { app:'brewmate',version:1,recipes:[{ ...recipe, id:'new-pending-control' }],
    logs:[{...healthyLog,id:'new-journal-control'}], deleted: {} })
  await expect(page.getByText(/Импортировано: рецептов 1|Состояние удалений изменилось/)).toBeVisible()
  console.log('PENDING_FULL_IMPORT', JSON.stringify({before: before[deletedKey], after:(await storageSnapshot(page))[deletedKey]}))
  expect(await storageSnapshot(page)).toEqual(before)
  await expect(page.getByText(/Состояние удалений изменилось/)).toBeVisible()
})

test('full backup refuses an unreadable deletion map before any write', async ({ page }) => {
  await page.goto('/#/settings')
  await expect(page.getByRole('heading', { name: 'Настройки' })).toBeVisible()
  await page.evaluate(key => localStorage.setItem(key, '{"opaque":null}'), deletedKey)
  const before = await storageSnapshot(page)
  await upload(page, { app:'brewmate',version:1,recipes:[recipe],logs:[{...healthyLog,id:'new-journal-control'}],deleted:{} })
  const outcome = page.getByText(/Импортировано: рецептов 1|❌ Импорт:/)
  await expect(outcome).toBeVisible()
  console.log('UNREADABLE_FULL_IMPORT', JSON.stringify({before:before[deletedKey],after:(await storageSnapshot(page))[deletedKey]}))
  expect(await storageSnapshot(page)).toEqual(before)
  await expect(outcome).toContainText('❌ Импорт:')
})
