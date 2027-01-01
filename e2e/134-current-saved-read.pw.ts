import { installSimulatedR2 } from '../qa/fixtures/simulated-r2'
import { expect, test } from '@playwright/test'
import type { BrewLog } from '../src/types'

test.setTimeout(12_000)
const journal = 'brewmate.logs.v1', measurements = 'brewmate.extraction-records.v1'
const fixture = { title: '', id: '', method: 'v60', doseG: 15, waterG: 250, finalG: 250,
  tempC: 93, steps: [], startedAt: 1, durationS: 150, createdAt: 2 } satisfies BrewLog
const a = { ...fixture, title: 'V60 A', id: 'A' }
const b = { ...fixture, title: 'V60 B', id: 'B', startedAt: 12, createdAt: 13 }
function record(cup: BrewLog, tds: number, full = false) {
  return { version: 1, id: 'measure-' + cup.id, logId: cup.id,
    cupAnchor: { createdAt: cup.createdAt, startedAt: cup.startedAt },
    measurement: { version: 1, selectedReadingIndex: 0,
      readings: [{ source: 'manual', instrument: 'other-refractometer', tdsPercent: tds, recordedAtMs: 99 }],
      ...(full ? { actualDryDose: { source: 'user_reported', grams: 15, recordedAtMs: 99 },
        beverageMass: { source: 'user_reported', grams: 225, recordedAtMs: 99 } } : {}) },
  }
}
async function seed(page: import('@playwright/test').Page, saved: string) {
  await page.addInitScript(({ journal, measurements, a, b, saved }) => {
    if (localStorage.getItem('qa134-seeded')) return
    localStorage.setItem(journal, JSON.stringify([a, b]))
    localStorage.setItem(measurements, saved)
    localStorage.setItem('qa134-seeded', 'true')
  }, { journal, measurements, a, b, saved })
}
for (const mode of ['valid', 'recreated', 'opaque'] as const) {
  test('current journal read-only comparison: ' + mode, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const saved = mode === 'opaque' ? '{"version":2,"future":[7]}' : JSON.stringify([
      record(a, 1.2, true), record(mode === 'recreated' ? { ...b, createdAt: 777 } : b, 1.4),
    ])
    await seed(page, saved)
    await page.goto('/#/journal')
    const consent = page.getByRole('button', { name: 'Понятно', exact: true })
    if (await consent.isVisible()) await consent.click()
    await page.reload()
    const before = await page.evaluate(key => localStorage.getItem(key), journal)
    await page.getByRole('button', { name: 'Сравнить чашки', exact: true }).click()
    await page.getByRole('combobox', { name: 'Первая чашка', exact: true }).selectOption('A')
    await page.getByRole('combobox', { name: 'Вторая чашка', exact: true }).selectOption('B')
    const table = page.getByRole('table', { name: 'Сохранённые измерения чашек' })
    await expect(table.getByRole('row', { name: /TDS напитка/ }).getByRole('cell')).toHaveText(
      mode === 'valid' ? ['1,2%', '1,4%'] : mode === 'recreated' ? ['1,2%', '—'] : ['—', '—'])
    await expect(table.getByRole('row', { name: /Расчётный EY/ }).getByRole('cell')).toHaveText(
      mode === 'opaque' ? ['—', '—'] : ['18%', '—'])
    expect(await page.evaluate(key => localStorage.getItem(key), journal)).toBe(before)
    expect(await page.evaluate(key => localStorage.getItem(key), measurements)).toBe(saved)
  })
}

async function openMeasurements(page: import('@playwright/test').Page) {
  const summary = page.locator('summary').filter({ hasText: /^Измерения TDS и EY$/ })
  if (!await summary.evaluate(el => el.parentElement?.hasAttribute('open'))) await summary.click()
}

test('download, restore in a fresh profile, retry, and reject a cup identity collision', async ({ browser, page, baseURL }) => {
  const ordinary = [record(a, 1.2, true), record(b, 1.4)]
  const saved = JSON.stringify(ordinary)
  const { readFile } = await import('node:fs/promises')
  await seed(page, saved)
  await page.goto('/#/settings')
  const consent = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await consent.isVisible()) await consent.click()
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: /Скачать копию/ }).click(),
  ])
  const bytes = await readFile((await file.path())!)
  expect(JSON.parse(bytes.toString())).toMatchObject({ app: 'brewmate-measurements-backup', data: { extractionRecords: ordinary } })
  expect(await page.evaluate(key => localStorage.getItem(key), measurements)).toBe(saved)
  if (process.env.BREWMATE_OLD_CHECKOUT) {
    const legacy = await browser.newContext({ baseURL: 'http://127.0.0.1:4174' })
    try {
      const older = await legacy.newPage()
      await older.goto('/#/settings')
      const consent = older.getByRole('button', { name: 'Понятно', exact: true })
      if (await consent.isVisible()) await consent.click()
      const current = () => older.evaluate(({ journal, measurements }) => [
        localStorage.getItem(journal), localStorage.getItem(measurements), localStorage.getItem('brewmate.recipes.v1'),
      ], { journal, measurements })
      const before = await current()
      const [chooser] = await Promise.all([
        older.waitForEvent('filechooser'),
        older.getByRole('button', { name: /Загрузить из файла/ }).click(),
      ])
      await chooser.setFiles({ name: 'test-backup.json', mimeType: 'application/json', buffer: bytes })
      await expect(older.getByText(/в файле нет данных BrewMate/)).toBeVisible()
      expect(await current()).toEqual(before)
    } finally { await legacy.close() }
  }
  const fresh = await browser.newContext({ baseURL })
  try {
    const target = await fresh.newPage()
    await target.goto('/#/settings')
    const notice = target.getByRole('button', { name: 'Понятно', exact: true })
    if (await notice.isVisible()) await notice.click()
    const upload = async (buffer: Buffer) => {
      const [chooser] = await Promise.all([
        target.waitForEvent('filechooser'),
        target.getByRole('button', { name: /Загрузить из файла/ }).click(),
      ])
      await chooser.setFiles({ name: 'test-backup.json', mimeType: 'application/json', buffer })
    }
    const snap = () => target.evaluate(({ journal, measurements }) => [
      localStorage.getItem(journal), localStorage.getItem(measurements),
    ], { journal, measurements })
    await target.evaluate(key => {
      const set = Storage.prototype.setItem
      Storage.prototype.setItem = function (k, value) {
        if (k === key) throw new DOMException('QA quota rejection', 'QuotaExceededError')
        return set.call(this, k, value)
      }
    }, measurements)
    await upload(bytes)
    await expect(target.getByText(/Импорт не применён в интерфейсе/)).toBeVisible()
    expect((await snap())[1]).toBeNull()
    await target.reload()
    await upload(bytes)
    await expect(target.getByText(/В файле:.*замеров напитка 2/)).toBeVisible()
    const confirmed = await snap()
    expect(JSON.parse(confirmed[1]!)).toEqual(ordinary)
    await upload(bytes)
    await expect(target.getByText(/В файле:.*замеров напитка 2/)).toBeVisible()
    expect(await snap()).toEqual(confirmed)
    const collision = JSON.parse(bytes.toString())
    collision.data.logs = [{ ...a, createdAt: 999, updatedAt: 1000 }, b]
    delete collision.data.extractionRecords
    await upload(Buffer.from(JSON.stringify(collision)))
    await expect(target.getByText(/измерение не подтверждено действующей чашкой/)).toBeVisible()
    expect(await snap()).toEqual(confirmed)
    await target.goto('/#/journal')
    await target.getByRole('button', { name: 'Сравнить чашки', exact: true }).click()
    await target.getByRole('combobox', { name: 'Первая чашка', exact: true }).selectOption('A')
    await target.getByRole('combobox', { name: 'Вторая чашка', exact: true }).selectOption('B')
    const table = target.getByRole('table', { name: 'Сохранённые измерения чашек' })
    await expect(table.getByRole('row', { name: /TDS напитка/ }).getByRole('cell')).toHaveText(['1,2%', '1,4%'])
  } finally { await fresh.close() }
})

test('deleting a measured cup does not block unrelated import or resurrect the old cup', async ({ page }) => {
  const saved = JSON.stringify([record(a, 1.2, true), record(b, 1.4)])
  await seed(page, saved)
  await page.goto('/#/journal/A')
  const consent = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await consent.isVisible()) await consent.click()
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: 'Удалить запись', exact: true }).click()
  await expect(page).toHaveURL(/#\/journal$/)
  await page.goto('/#/settings')
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: /Загрузить из файла/ }).click(),
  ])
  const recipe = { ...a, id: 'unrelated-recipe', title: 'Несвязанный рецепт' }
  const oldCopy = { app: 'brewmate', version: 1, recipes: [recipe], logs: [a] }
  await chooser.setFiles({ name: 'old-backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(oldCopy)) })
  await expect(page.getByText(/В файле: рецептов 1/)).toBeVisible()
  await page.reload()
  const disk = await page.evaluate(({ journal, measurements }) => ({
    journal: JSON.parse(localStorage.getItem(journal) ?? '[]'),
    measurements: localStorage.getItem(measurements),
    recipes: JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'),
    deleted: JSON.parse(localStorage.getItem('brewmate.deleted.v1') ?? '{}'),
  }), { journal, measurements })
  expect(disk.journal.map((l: BrewLog) => l.id)).toEqual([b.id])
  expect(disk.recipes).toEqual(expect.arrayContaining([expect.objectContaining({ id: recipe.id })]))
  expect(disk.deleted[a.id]).toBeGreaterThan(a.createdAt)
  expect(disk.measurements).toBe(saved)
  const { readFile } = await import('node:fs/promises')
  const [backup] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: /Скачать копию/ }).click(),
  ])
  const bytes = await readFile((await backup.path())!)
  const parsed = JSON.parse(bytes.toString())
  expect(parsed.data.extractionRecords).toEqual([record(b, 1.4)])
  expect(parsed.data.archivedExtractionRecordsRecovery).toBe(saved)
  const [reimport] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: /Загрузить из файла/ }).click(),
  ])
  await reimport.setFiles({ name: 'new-backup.json', mimeType: 'application/json', buffer: bytes })
  await expect(page.getByText(/В файле:.*замеров напитка 1/)).toBeVisible()
  expect(await page.evaluate(key => localStorage.getItem(key), measurements)).toBe(saved)
})

test('two actual manual measurements save offline, survive reload and compare by cup', async ({ context, page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await seed(page, '[]')
  expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
  await page.goto('/#/journal/A')
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
  const notice = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await notice.isVisible()) await notice.click()
  await context.setOffline(true)

  await openMeasurements(page)
  const panel = page.getByRole('region', { name: 'Экстракция', exact: true })
  const store = () => page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]'), measurements)
  const originalJournal = await page.evaluate(key => localStorage.getItem(key), journal)
  const submit = panel.getByRole('button', { name: 'Сохранить замер', exact: true })
  const ey = panel.getByText(/^Рассчитать EY/); await ey.click()
  const dose = panel.getByLabel('Фактическая доза, г (необязательно)', { exact: true })
  await expect(dose).toHaveValue('')
  await expect(dose).toHaveAttribute('placeholder','По плану: 15 г')
  await expect(dose).toHaveAccessibleDescription(/Доза по плану, не измеренная/)
  await panel.getByLabel('TDS напитка, %', { exact: true }).fill('1,20')
  await page.getByText('Измерения TDS и EY', { exact: true }).click()
  await expect(panel).toBeHidden()
  await openMeasurements(page)
  await expect(panel.getByLabel('TDS напитка, %', { exact: true })).toHaveValue('1,20')
  await panel.getByLabel('Масса напитка без тары, г (необязательно)', { exact: true }).fill('225')
  await panel.getByRole('checkbox', { name: 'Я использовал 15 г кофе' }).check()
  await page.evaluate(key => {
    const set = Storage.prototype.setItem
    let blocked = true
    Storage.prototype.setItem = function (k, value) {
      if (k === key && blocked) {
        blocked = false
        throw new DOMException('QA quota rejection', 'QuotaExceededError')
      }
      return set.call(this, k, value)
    }
  }, measurements)
  await submit.click()
  await expect(panel.getByRole('alert')).toHaveText(/Замер не подтверждён/)
  await expect(panel.getByLabel('TDS напитка, %', { exact: true })).toHaveValue('1,20')
  expect(await store()).toEqual([])
  await submit.click()
  await expect(panel.getByText('Замер сохранён на устройстве.', { exact: true })).toBeVisible()
  expect((await store()).length).toBe(1)
  await page.evaluate(() => { location.hash = '#/journal/B' })
  await expect(page.getByRole('heading', { name: b.title, exact: true })).toBeVisible()
  await openMeasurements(page)
  await panel.getByLabel('TDS напитка, %', { exact: true }).fill('1,40')
  await ey.click()
  await expect(dose).toHaveValue('')
  await expect(dose).toHaveAttribute('placeholder','По плану: 15 г')
  await panel.getByLabel('Масса напитка без тары, г (необязательно)', { exact: true }).fill('225')
  await expect(panel.getByRole('checkbox', { name: 'Я использовал 15 г кофе' })).not.toBeChecked()
  await submit.click()
  await expect(panel.getByText(/TDS 1,4% \(Другой рефрактометр, вручную\); EY не рассчитано/)).toBeVisible()
  const records = await store()
  expect(records).toHaveLength(2)
  expect(records[0]).toMatchObject({ logId: a.id, cupAnchor: { createdAt: a.createdAt, startedAt: a.startedAt } })
  expect(records[1]).toMatchObject({ logId: b.id, cupAnchor: { createdAt: b.createdAt, startedAt: b.startedAt } })
  expect(records[0].measurement.actualDryDose).toMatchObject({ grams: 15, source: 'user_reported' })
  expect(records[1].measurement).not.toHaveProperty('actualDryDose')
  expect(records[1].measurement.beverageMass).toMatchObject({ grams: 225, source: 'user_reported' })
  expect(await page.evaluate(key => localStorage.getItem(key), journal)).toBe(originalJournal)
  const loaded = await page.reload()
  expect(loaded?.fromServiceWorker()).toBe(true)
  await openMeasurements(page)
  await expect(panel.getByText(/TDS 1,4% \(Другой рефрактометр, вручную\); EY не рассчитано/)).toBeVisible()
  await page.evaluate(() => { location.hash = '#/journal' })
  await page.getByRole('button', { name: 'Сравнить чашки', exact: true }).click()
  await page.getByRole('combobox', { name: 'Первая чашка', exact: true }).selectOption('A')
  await page.getByRole('combobox', { name: 'Вторая чашка', exact: true }).selectOption('B')
  const table = page.getByRole('table', { name: 'Сохранённые измерения чашек' })
  await expect(table.getByRole('row', { name: /TDS напитка/ }).getByRole('cell')).toHaveText(['1,2%', '1,4%'])
  await expect(table.getByRole('row', { name: /Источник замера/ }).getByRole('cell')).toHaveText(['Другой рефрактометр, вручную', 'Другой рефрактометр, вручную'])
  await expect(table.getByRole('row', { name: /Расчётный EY/ }).getByRole('cell')).toHaveText(['18%', '—'])
  expect(await store()).toEqual(records)
})

test('old cup form cannot save after another tab deletes the cup', async ({ page, context }) => {
  await seed(page, '[]')
  await page.goto('/#/journal/A')
  const notice = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await notice.isVisible()) await notice.click()
  await openMeasurements(page)
  const panel = page.getByRole('region', { name: 'Экстракция', exact: true })
  await panel.getByLabel('TDS напитка, %', { exact: true }).fill('1,20')
  const second = await context.newPage()
  await second.goto('/#/journal/A')
  const otherNotice = second.getByRole('button', { name: 'Понятно', exact: true })
  if (await otherNotice.isVisible()) await otherNotice.click()
  second.once('dialog', dialog => dialog.accept())
  await second.getByRole('button', { name: 'Удалить запись', exact: true }).click()
  await expect(second).toHaveURL(/#\/journal$/)
  await panel.getByRole('button', { name: 'Сохранить замер', exact: true }).click()
  await expect(panel.getByRole('alert')).toHaveText(/Чашка изменилась или удалена/)
  expect(await page.evaluate(key => localStorage.getItem(key), measurements)).toBe('[]')
})

for (const deleteFirst of [true, false]) {
  test('simultaneous measurement and deletion: ' + (deleteFirst ? 'delete first' : 'save first'), async ({ page, context }) => {
    const lock = 'brewmate:journal-mutation:v1'
    await seed(page, '[]')
    await page.goto('/#/journal/A')
    const blocker = await context.newPage()
    await blocker.goto('/#/journal/B')
    const deleting = await context.newPage()
    await deleting.goto('/#/journal/A')
    for (const tab of [page, deleting]) {
      const consent = tab.getByRole('button', { name: 'Понятно', exact: true })
      if (await consent.isVisible()) await consent.click()
    }
    await openMeasurements(page)
    const panel = page.getByRole('region', { name: 'Экстракция', exact: true })
    await panel.getByLabel('TDS напитка, %', { exact: true }).fill('1,2')
    const submit = panel.getByRole('button', { name: 'Сохранить замер', exact: true })
    const remove = deleting.getByRole('button', { name: 'Удалить запись', exact: true })
    await blocker.evaluate(lockName => {
      void navigator.locks.request(lockName, async () => {
        await new Promise<void>(resolve => window.addEventListener('qa-release-lock', () => resolve(), { once: true }))
      })
    }, lock)
    const lockState = () => blocker.evaluate(name => navigator.locks.query().then(s => ({
      held: s.held?.filter(l => l.name === name).length ?? 0,
      pending: s.pending?.filter(l => l.name === name).length ?? 0,
    })), lock)
    const disk = () => page.evaluate(({ journal, measurements }) => ({
      logs: JSON.parse(localStorage.getItem(journal) ?? '[]') as BrewLog[],
      observations: JSON.parse(localStorage.getItem(measurements) ?? '[]'),
      deleted: JSON.parse(localStorage.getItem('brewmate.deleted.v1') ?? '{}'),
    }), { journal, measurements })
    try {
      await expect.poll(lockState).toEqual({ held: 1, pending: 0 })
      const before = await disk()
      deleting.once('dialog', dialog => dialog.accept())
      await (deleteFirst ? remove : submit).click()
      await expect.poll(lockState, { timeout: 3000 }).toEqual({ held: 1, pending: 1 })
      await (deleteFirst ? submit : remove).click()
      await expect.poll(lockState, { timeout: 3000 }).toEqual({ held: 1, pending: 2 })
      expect(await disk()).toEqual(before)
      await blocker.evaluate(() => window.dispatchEvent(new Event('qa-release-lock')))
      await expect(deleting).toHaveURL(/#\/journal$/)
      if (deleteFirst) await expect(panel.getByRole('alert')).toHaveText(/Чашка изменилась или удалена/)
      else await expect(panel.getByRole('status').getByText('Замер сохранён на устройстве.', { exact: true })).toBeVisible()
      const after = await disk()
      expect(after.logs).toEqual(before.logs.filter(l => l.id !== a.id))
      expect(after.deleted[a.id]).toBeGreaterThan(a.createdAt)
      expect(after.observations).toHaveLength(deleteFirst ? 0 : 1)
      if (!deleteFirst) expect(after.observations[0]).toMatchObject({ logId: a.id, cupAnchor: { createdAt: a.createdAt, startedAt: a.startedAt } })
      await page.reload()
      await expect(page.getByRole('region', { name: 'Экстракция', exact: true })).toHaveCount(0)
    } finally { await blocker.close() }
  })
}

test('without Web Locks, observation and deletion explain the refusal while history and backup remain usable', async ({ page }) => {
  const saved = JSON.stringify([record(a, 1.2, true), record(b, 1.4)])
  await seed(page, saved)
  await page.addInitScript(() => { Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined }) })
  await page.goto('/#/journal/A')
  const consent = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await consent.isVisible()) await consent.click()
  const snapshot = () => page.evaluate(({ journal, measurements }) => [
    localStorage.getItem(journal), localStorage.getItem(measurements), localStorage.getItem('brewmate.deleted.v1'),
  ], { journal, measurements })
  const before = await snapshot()
  await openMeasurements(page)
  const panel = page.getByRole('region', { name: 'Экстракция', exact: true })
  await expect(panel.getByText(/не поддерживает безопасное сохранение замеров/)).toBeVisible()
  await expect(panel.getByText(/TDS 1,2% \(Другой рефрактометр, вручную\); расчётный EY 18%/)).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Сохранить замер' })).toBeDisabled()
  await expect(page.getByText(/не поддерживает безопасное удаление чашки/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Удалить запись' })).toBeDisabled()
  await page.goto('/#/settings')
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: /Скачать копию/ }).click(),
  ])
  const { readFile } = await import('node:fs/promises')
  const backup = JSON.parse(await readFile((await download.path())!, 'utf8'))
  expect(backup.data.extractionRecords).toEqual(JSON.parse(saved))
  expect(await snapshot()).toEqual(before)
})

test('backup import refuses an unmeasured cup identity collision before changing the journal', async ({ page }) => {
  await seed(page, '[]')
  await page.goto('/#/settings')
  const consent = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await consent.isVisible()) await consent.click()
  const snapshot = () => page.evaluate(({ journal, measurements }) => [
    localStorage.getItem(journal), localStorage.getItem(measurements),
  ], { journal, measurements })
  const before = await snapshot()
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: /Загрузить из файла/ }).click(),
  ])
  const copy = { app: 'brewmate', version: 1, logs: [{ ...a, title: 'Отдельная чашка', startedAt: 773, createdAt: 774, updatedAt: 1000 }] }
  await chooser.setFiles({ name: 'unmeasured-collision.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(copy)) })
  await expect(page.getByText(/разные чашки с одинаковым ID/)).toBeVisible()
  expect(await snapshot()).toEqual(before)
  const [sameIdentity] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: /Загрузить из файла/ }).click(),
  ])
  const corrected = { ...copy, logs: [{ ...a, title: 'Уточнённая чашка', updatedAt: 1000 }] }
  await sameIdentity.setFiles({ name: 'same-cup-edit.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(corrected)) })
  await expect(page.getByText(/Импорт завершён/)).toBeVisible()
  const [raw] = await snapshot()
  expect(JSON.parse(raw!).find((cup: BrewLog) => cup.id === a.id).title).toBe('Уточнённая чашка')
})

test('backup import refuses to discard or overwrite an opaque cup field', async ({ page }) => {
  const opaque = { version: 3, details: { foo: ['kept', 7] } }
  await page.addInitScript(({ journal, measurements, a, b, opaque }) => {
    if (localStorage.getItem('qa134-opaque-seeded')) return
    localStorage.setItem(journal, JSON.stringify([{ ...a, futureCue: opaque }, b]))
    localStorage.setItem(measurements, '[]')
    localStorage.setItem('qa134-opaque-seeded', 'true')
  }, { journal, measurements, a, b, opaque })
  await page.goto('/#/settings')
  const consent = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await consent.isVisible()) await consent.click()
  const snapshot = () => page.evaluate(({ journal, measurements }) => [
    localStorage.getItem(journal), localStorage.getItem(measurements),
  ], { journal, measurements })
  const before = await snapshot()
  expect(JSON.parse(before[0]!)[0].futureCue).toEqual(opaque)
  const upload = async (cup: object) => {
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('button', { name: /Загрузить из файла/ }).click(),
    ])
    await chooser.setFiles({ name: 'opaque-cup.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ app: 'brewmate', version: 1, logs: [cup] })) })
  }
  await upload({ ...a, title: 'Правка без неизвестного поля', updatedAt: 1000 })
  await expect(page.getByText(/неизвестные поля чашки/)).toBeVisible()
  expect(await snapshot()).toEqual(before)
  await upload({ ...a, futureCue: { version: 3, different: true }, updatedAt: 1001 })
  await expect(page.getByText(/неизвестные поля чашки/)).toBeVisible()
  expect(await snapshot()).toEqual(before)
  await upload({ ...a, title: 'Обычная правка чашки', futureCue: opaque, updatedAt: 1002 })
  await expect(page.getByText(/Импорт завершён/)).toBeVisible()
  const after = await snapshot()
  expect(JSON.parse(after[0]!).find((cup: BrewLog) => cup.id === a.id)).toMatchObject({
    title: 'Обычная правка чашки', futureCue: opaque,
  })
  expect(after[1]).toBe(before[1])
})

test('nested cup extensions survive opening and cannot be omitted by a newer import', async ({ page }) => {
  const cue = { revision: 3, details: ['keep', 5] }
  const cup = { ...a, grind: { setting: '22 clicks', grinder: { id: 'custom', futureCue: cue } },
    steps: [{ duration: 30, pourTo: 45, futureCue: cue }] }
  await page.addInitScript(({ journal, cup }) => {
    if (localStorage.getItem('qa134-nested-seeded')) return
    localStorage.setItem(journal, JSON.stringify([cup]))
    localStorage.setItem('qa134-nested-seeded', 'true')
  }, { journal, cup })
  await page.goto('/#/settings')
  const consent = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await consent.isVisible()) await consent.click()
  await page.reload()
  const snapshot = () => page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]'), journal)
  expect(await snapshot()).toMatchObject([cup])
  const upload = async (value: object) => {
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('button', { name: /Загрузить из файла/ }).click(),
    ])
    await chooser.setFiles({ name: 'nested.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ app: 'brewmate', version: 1, logs: [value] })) })
  }
  await upload({ ...cup, updatedAt: 100, steps: [{ duration: 30, pourTo: 45 }] })
  await expect(page.getByText(/неизвестные поля чашки/)).toBeVisible()
  expect(await snapshot()).toEqual([cup])
  await upload({ ...cup, notes: 'kept', updatedAt: 101 })
  await expect(page.getByText(/Импорт завершён/)).toBeVisible()
  expect(await snapshot()).toMatchObject([{ ...cup, notes: 'kept' }])
})

test('a malformed curve with nested evidence remains in raw journal recovery', async ({ page }) => {
  const damaged = { ...a, curve: [{ t: null, g: 45, evidence: { version: 1, instrument: { futureCue: 77 } } }] }
  await page.addInitScript(({ journal, damaged }) => {
    if (localStorage.getItem('qa134-damaged-seeded')) return
    localStorage.setItem(journal, JSON.stringify([damaged]))
    localStorage.setItem('qa134-damaged-seeded', 'true')
  }, { journal, damaged })
  await page.goto('/#/settings')
  const consent = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await consent.isVisible()) await consent.click()
  await page.reload()
  const [backup] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: /Скачать копию/ }).click(),
  ])
  const { readFile } = await import('node:fs/promises')
  expect(backup.suggestedFilename()).toMatch(/^brewmate-journal-recovery-/)
  expect(await readFile((await backup.path())!, 'utf8')).toBe(JSON.stringify([damaged]))
  expect(await page.evaluate(key => localStorage.getItem(key), journal)).toBe(JSON.stringify([damaged]))
})

test('without Web Locks an ordinary journal still allows deletion if there are no measurements', async ({ page }) => {
  await seed(page, '[]')
  await page.addInitScript(() => { Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined }) })
  await page.goto('/#/journal/A', { waitUntil: 'domcontentloaded' })
  const consent = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await consent.isVisible()) await consent.click()
  const remove = page.getByRole('button', { name: 'Удалить запись', exact: true })
  await expect(remove).toBeEnabled({ timeout: 3500 })
  page.once('dialog', dialog => dialog.accept())
  await remove.click()
  await expect(page).toHaveURL(/#\/journal$/)
  const snapshot = await page.evaluate(({ journal, measurements }) => ({
    ids: JSON.parse(localStorage.getItem(journal)!).map((cup: BrewLog) => cup.id),
    measurements: localStorage.getItem(measurements),
    deleted: JSON.parse(localStorage.getItem('brewmate.deleted.v1')!),
  }), { journal, measurements })
  expect(snapshot.ids).toEqual(['B'])
  expect(snapshot.measurements).toBe('[]')
  expect(snapshot.deleted.A).toBeGreaterThan(a.createdAt)
})

// ЯВНАЯ СИМУЛЯЦИЯ: синтетический GATT-транспорт (DFT-R102/V230, снятый кадр single)
// подставляет navigator.bluetooth в странице. Это проверка сценария, а не физического
// подключения DiFluid R2 и не доказательство совместимости прибора.

test('simulated R2 Bluetooth: Bluefy attach to cup A, retry without duplicate, standard reconnect and cup B manual fallback', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 })
  await seed(page, '[]')
  await installSimulatedR2(page)
  await page.goto('/#/journal/A')
  const consent = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await consent.isVisible()) await consent.click()
  await openMeasurements(page)
  const panel = page.getByRole('region', { name: 'Экстракция', exact: true })
  const store = () => page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]'), measurements)
  const originalJournal = await page.evaluate(key => localStorage.getItem(key), journal)
  await panel.getByText('DiFluid R2 по Bluetooth', { exact: true }).click()
  const requested = () => page.evaluate(() => (window as unknown as { qaR2RequestedOptions: unknown[] }).qaR2RequestedOptions)
  const bluefy = panel.getByRole('button', { name: 'Подключить R2 через Bluefy', exact: true })
  expect(await requested()).toEqual([])
  await expect(bluefy).toBeVisible()
  expect((await bluefy.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  await bluefy.click()
  expect(await requested()).toEqual([{ filters: [{ namePrefix: 'DiFluid R2', services: [255] }] }])
  await expect(bluefy).toHaveCount(0)
  await expect(panel.getByText('Источник: DiFluid R2 · DFT-R102 · V230', { exact: true })).toBeVisible()
  await panel.getByRole('button', { name: 'Принять измерение с R2', exact: true }).click()
  await expect(panel.getByText('TDS напитка: 8,11%', { exact: true })).toBeVisible()
  await panel.getByText(/^Рассчитать EY/).click()
  await panel.getByLabel('Фактическая доза, г (необязательно)', { exact: true }).fill('25')
  await panel.getByLabel('Масса напитка без тары, г (необязательно)', { exact: true }).fill('100')
  await page.evaluate(key => {
    const set = Storage.prototype.setItem
    let lostAck = true
    Storage.prototype.setItem = function (k, value) {
      const result = set.call(this, k, value)
      if (k === key && lostAck) {
        lostAck = false
        // Запись прошла, но подтверждение потеряно — проверяем повтор по тому же ID.
        throw new DOMException('QA lost acknowledgement', 'QuotaExceededError')
      }
      return result
    }
  }, measurements)
  const attach = panel.getByRole('button', { name: 'Прикрепить замер к этой чашке', exact: true })
  await attach.click()
  await expect(panel.getByRole('alert')).toHaveText(/Замер не подтверждён в хранилище/)
  const afterLostAck = await store()
  expect(afterLostAck).toHaveLength(1)
  // Повтор того же показания после потерянного подтверждения не создаёт дубль.
  await attach.click()
  await expect(panel.getByText('Замер с R2 сохранён на устройстве.', { exact: true })).toBeVisible()
  const afterA = await store()
  expect(afterA).toEqual(afterLostAck)
  expect(afterA[0]).toMatchObject({ logId: a.id, cupAnchor: { createdAt: a.createdAt, startedAt: a.startedAt } })
  expect(afterA[0].measurement.readings[0]).toMatchObject({
    source: 'ble', instrument: 'difluid-r2', tdsPercent: 8.11,
    evidence: { mode: 'single', model: 'DFT-R102', firmware: 'V230' },
  })
  expect(afterA[0].measurement.actualDryDose).toMatchObject({ grams: 25, source: 'user_reported' })
  expect(afterA[0].measurement.beverageMass).toMatchObject({ grams: 100, source: 'user_reported' })
  await expect(panel.getByText('Замер 1: TDS 8,11% (DiFluid R2, Bluetooth); расчётный EY 32,44%', { exact: true })).toBeVisible()
  expect(await page.evaluate(key => localStorage.getItem(key), journal)).toBe(originalJournal)

  await page.reload()
  await openMeasurements(page)
  const reloaded = page.getByRole('region', { name: 'Экстракция', exact: true })
  await expect(reloaded.getByText('Замер 1: TDS 8,11% (DiFluid R2, Bluetooth); расчётный EY 32,44%', { exact: true })).toBeVisible()
  // Незакреплённое показание R2 из A не переносится в B после перехода.
  await reloaded.getByText('DiFluid R2 по Bluetooth', { exact: true }).click()
  await reloaded.getByRole('button', { name: 'Подключить R2', exact: true }).click()
  expect(await requested()).toEqual([{ filters: [{ namePrefix: 'DiFluid R2' }], optionalServices: [255] }])
  await expect(reloaded.getByText('Источник: DiFluid R2 · DFT-R102 · V230', { exact: true })).toBeVisible()
  await reloaded.getByRole('button', { name: 'Принять измерение с R2', exact: true }).click()
  await expect(reloaded.getByText('TDS напитка: 8,11%', { exact: true })).toBeVisible()

  // Незакреплённое показание защищено: прямой переход спрашивает подтверждение.
  const stored = () => page.evaluate(() => Object.fromEntries(Object.keys(localStorage)
    .filter(key => /^brewmate\.(logs|extraction-records|recipes|deleted|trial-source)\./.test(key))
    .sort().map(key => [key, localStorage.getItem(key)!])))
  const beforeLeave = await stored()
  expect(beforeLeave[journal]).toBe(originalJournal)
  expect(JSON.parse(beforeLeave[measurements])).toEqual(afterA)
  const question = 'confirm: Выйти без сохранения черновика замера?'
  const dialogs: string[] = [], handled: Promise<void>[] = []
  let accept = false
  // Слушатель остаётся до конца теста: чужой или лишний диалог отклоняется и попадает в список.
  page.on('dialog', dialog => {
    const seen = dialog.type() + ': ' + dialog.message()
    dialogs.push(seen)
    handled.push(accept && seen === question ? dialog.accept() : dialog.dismiss())
    accept = false
  })
  const leaveForB = async (answer: boolean) => {
    const count = dialogs.length
    accept = answer
    await page.evaluate(() => { location.hash = '#/journal/B' })
    await expect.poll(() => dialogs.length).toBe(count + 1)
    await handled[count]
    expect(dialogs[count]).toBe(question)
  }
  await leaveForB(false)
  await expect(page).toHaveURL(/#\/journal\/A$/)
  await expect(page.getByRole('heading', { name: a.title, exact: true })).toBeVisible()
  await expect(reloaded.getByText('TDS напитка: 8,11%', { exact: true })).toBeVisible()
  expect(await stored()).toEqual(beforeLeave)

  // Замер чашки A не появляется в B; ручной ввод без прибора по-прежнему работает.
  await leaveForB(true)
  await expect(page).toHaveURL(/#\/journal\/B$/)
  await expect(page.getByRole('heading', { name: b.title, exact: true })).toBeVisible()
  await openMeasurements(page)
  await expect(reloaded.getByRole('button', { name: 'Прикрепить замер к этой чашке' })).toHaveCount(0)
  await expect(reloaded.getByRole('list', { name: 'Сохранённые замеры' })).toHaveCount(0)
  await expect(reloaded.getByText('Источник: DiFluid R2 · DFT-R102 · V230', { exact: true })).toHaveCount(0)
  await expect(reloaded.getByText('TDS напитка: 8,11%', { exact: true })).toHaveCount(0)
  await expect(reloaded.getByLabel('TDS напитка, %', { exact: true })).toHaveValue('')
  expect(await stored()).toEqual(beforeLeave)
  await reloaded.getByLabel('TDS напитка, %', { exact: true }).fill('1,4')
  await reloaded.getByText(/^Рассчитать EY/).click()
  await reloaded.getByLabel('Масса напитка без тары, г (необязательно)', { exact: true }).fill('225')
  await reloaded.getByRole('checkbox', { name: 'Я использовал 15 г кофе' }).check()
  await reloaded.getByRole('button', { name: 'Сохранить замер', exact: true }).click()
  await expect(reloaded.getByText('Замер 1: TDS 1,4% (Другой рефрактометр, вручную); расчётный EY 21%', { exact: true })).toBeVisible()
  const afterB = await store()
  expect(afterB).toHaveLength(2)
  expect(afterB[0]).toEqual(afterA[0])
  // Старая запись A осталась байт в байт, остальные ключи не менялись.
  const afterSave = await stored()
  expect(afterSave[measurements].startsWith(beforeLeave[measurements].slice(0, -1) + ',')).toBe(true)
  expect({ ...afterSave, [measurements]: beforeLeave[measurements] }).toEqual(beforeLeave)
  expect(afterB[1]).toMatchObject({ logId: b.id, cupAnchor: { createdAt: b.createdAt, startedAt: b.startedAt } })
  expect(afterB[1].measurement.readings[0]).toMatchObject({ source: 'manual', instrument: 'other-refractometer', tdsPercent: 1.4 })

  await page.evaluate(() => { location.hash = '#/journal' })
  await page.getByRole('button', { name: 'Сравнить чашки', exact: true }).click()
  await page.getByRole('combobox', { name: 'Первая чашка', exact: true }).selectOption('A')
  await page.getByRole('combobox', { name: 'Вторая чашка', exact: true }).selectOption('B')
  const table = page.getByRole('table', { name: 'Сохранённые измерения чашек' })
  await expect(table.getByRole('row', { name: /TDS напитка/ }).getByRole('cell')).toHaveText(['8,11%', '1,4%'])
  await expect(table.getByRole('row', { name: /Источник замера/ }).getByRole('cell')).toHaveText(['DiFluid R2, Bluetooth', 'Другой рефрактометр, вручную'])
  await expect(table.getByRole('row', { name: /Расчётный EY/ }).getByRole('cell')).toHaveText(['32,44%', '21%'])
  expect(await store()).toEqual(afterB)
  expect(dialogs).toEqual([question, question])
})

test('simulated R2 measurement survives backup export and restore in a fresh profile with its source', async ({ page, browser, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await seed(page, '[]')
  await installSimulatedR2(page)
  await page.goto('/#/journal/A')
  const consent = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await consent.isVisible()) await consent.click()
  await openMeasurements(page)
  const panel = page.getByRole('region', { name: 'Экстракция', exact: true })
  await panel.getByText('DiFluid R2 по Bluetooth', { exact: true }).click()
  await panel.getByRole('button', { name: 'Подключить R2', exact: true }).click()
  await expect(panel.getByText('Источник: DiFluid R2 · DFT-R102 · V230', { exact: true })).toBeVisible()
  await panel.getByRole('button', { name: 'Принять измерение с R2', exact: true }).click()
  await expect(panel.getByText('TDS напитка: 8,11%', { exact: true })).toBeVisible()
  await panel.getByText(/^Рассчитать EY/).click()
  await panel.getByLabel('Фактическая доза, г (необязательно)', { exact: true }).fill('25')
  await panel.getByLabel('Масса напитка без тары, г (необязательно)', { exact: true }).fill('100')
  await panel.getByRole('button', { name: 'Прикрепить замер к этой чашке', exact: true }).click()
  await expect(panel.getByText('Замер с R2 сохранён на устройстве.', { exact: true })).toBeVisible()
  const stored = await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]'), measurements)
  expect(stored).toHaveLength(1)
  expect(stored[0].measurement.readings[0]).toMatchObject({
    source: 'ble', instrument: 'difluid-r2', tdsPercent: 8.11,
    evidence: { mode: 'single', model: 'DFT-R102', firmware: 'V230' },
  })
  await page.goto('/#/settings')
  const settingsConsent = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await settingsConsent.isVisible()) await settingsConsent.click()
  const { readFile } = await import('node:fs/promises')
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: /Скачать копию/ }).click(),
  ])
  const bytes = await readFile((await file.path())!)
  const parsed = JSON.parse(bytes.toString())
  expect(parsed).toMatchObject({ app: 'brewmate-measurements-backup', version: 1 })
  expect(parsed.data.extractionRecords).toEqual(stored)

  const fresh = await browser.newContext({ baseURL })
  try {
    const target = await fresh.newPage()
    await target.setViewportSize({ width: 390, height: 844 })
    await target.goto('/#/settings')
    const notice = target.getByRole('button', { name: 'Понятно', exact: true })
    if (await notice.isVisible()) await notice.click()
    const [chooser] = await Promise.all([
      target.waitForEvent('filechooser'),
      target.getByRole('button', { name: /Загрузить из файла/ }).click(),
    ])
    await chooser.setFiles({ name: 'r2-backup.json', mimeType: 'application/json', buffer: bytes })
    await expect(target.getByText(/В файле:.*замеров напитка 1/)).toBeVisible()
    expect(await target.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]'), measurements)).toEqual(stored)
    await target.goto('/#/journal/A')
    await openMeasurements(target)
    const cup = target.getByRole('region', { name: 'Экстракция', exact: true })
    await expect(cup.getByText('Замер 1: TDS 8,11% (DiFluid R2, Bluetooth); расчётный EY 32,44%', { exact: true })).toBeVisible()
    await target.reload()
    await openMeasurements(target)
    await expect(cup.getByText('Замер 1: TDS 8,11% (DiFluid R2, Bluetooth); расчётный EY 32,44%', { exact: true })).toBeVisible()
    await target.evaluate(() => { location.hash = '#/journal' })
    await target.getByRole('button', { name: 'Сравнить чашки', exact: true }).click()
    await target.getByRole('combobox', { name: 'Первая чашка', exact: true }).selectOption('A')
    await target.getByRole('combobox', { name: 'Вторая чашка', exact: true }).selectOption('B')
    const table = target.getByRole('table', { name: 'Сохранённые измерения чашек' })
    await expect(table.getByRole('row', { name: /TDS напитка/ }).getByRole('cell')).toHaveText(['8,11%', '—'])
    await expect(table.getByRole('row', { name: /Источник замера/ }).getByRole('cell')).toHaveText(['DiFluid R2, Bluetooth', '—'])
    await expect(table.getByRole('row', { name: /Расчётный EY/ }).getByRole('cell')).toHaveText(['32,44%', '—'])
  } finally { await fresh.close() }
})

test('tiny positive stored beverage readings and unequal delta never display zero', async ({page})=>{
  const saved=JSON.stringify([record(a,0.001),record(b,0.002)])
  await seed(page,saved)
  await page.goto('/#/journal/A')
  const notice=page.getByRole('button',{name:'Понятно',exact:true})
  if(await notice.isVisible())await notice.click()
  await openMeasurements(page)
  await expect(page.getByRole('region',{name:'Экстракция',exact:true})).toContainText('TDS <0,01%')
  await page.goto('/#/journal')
  await page.getByRole('button',{name:'Сравнить чашки',exact:true}).click()
  await page.getByRole('combobox',{name:'Первая чашка',exact:true}).selectOption('A')
  await page.getByRole('combobox',{name:'Вторая чашка',exact:true}).selectOption('B')
  const table=page.getByRole('table',{name:'Сохранённые измерения чашек'})
  await expect(table.getByRole('row',{name:/TDS напитка/}).getByRole('cell')).toHaveText(['<0,01%','<0,01%'])
  await expect(table.getByRole('row',{name:/Расчётный EY/}).getByRole('cell')).toHaveText(['—','—'])
  await expect(page.getByText('Вторая минус первая: TDS +<0,01 п. п.; EY не рассчитано',{exact:true})).toBeVisible()
  expect(await page.evaluate(key=>localStorage.getItem(key),measurements)).toBe(saved)
})

for (const width of [320,390]) {
  test(`measurement UX · manual R2, confirmed and typed masses · ${width}px`, async ({ page }, info) => {
    test.setTimeout(30_000)
    await page.setViewportSize({width,height:844})
    const existing = record(b,1.2,true)
    await seed(page, JSON.stringify([existing]))
    await page.goto('/#/journal/A')
    await openMeasurements(page)
    const panel = page.getByRole('region',{name:'Экстракция',exact:true})
    const read = () => page.evaluate(key=>JSON.parse(localStorage.getItem(key)??'[]'),measurements)
    const originalJournal = await page.evaluate(key=>localStorage.getItem(key),journal)
    await expect(panel.getByText(/EY — расчётная доля исходной сухой дозы, перешедшая в собранный напиток/)).toBeVisible()
    const dose=panel.getByLabel('Фактическая доза, г (необязательно)',{exact:true})
    const mass=panel.getByLabel('Масса напитка без тары, г (необязательно)',{exact:true})
    const tds=panel.getByLabel('TDS напитка, %',{exact:true})
    const submit=panel.getByRole('button',{name:'Сохранить замер',exact:true})
    await panel.getByText(/^Рассчитать EY/).click()
    await dose.scrollIntoViewIfNeeded()
    await page.screenshot({path:info.outputPath('manual-dose.png'),fullPage:true})
    await expect(panel.getByText(/^Рассчитать EY.*не подтверждена/)).toBeVisible()
    await expect(dose).toHaveValue('')
    await expect(dose).toHaveAttribute('placeholder','По плану: 15 г')
    await dose.click()
    await expect(dose).toHaveValue('')
    expect(await read()).toEqual([existing])
    await panel.getByLabel('Рефрактометр',{exact:true}).selectOption('difluid-r2')
    await tds.fill('1,4'); await mass.fill('225')
    await submit.click()
    await expect(panel.getByText(/TDS 1,4% \(DiFluid R2, вручную\); EY не рассчитано/)).toBeVisible()
    await expect(panel.getByText(/Для нового замера.*фактическую дозу/)).toBeVisible()
    const [first,only] = await read()
    expect(first).toEqual(existing)
    expect(only.measurement.readings[0]).toMatchObject({source:'manual',instrument:'difluid-r2',tdsPercent:1.4})
    expect(only.measurement).not.toHaveProperty('actualDryDose')
    expect(only.measurement.beverageMass.grams).toBe(225)
    await tds.fill('1,5'); await mass.fill('225')
    await panel.getByRole('checkbox',{name:'Я использовал 15 г кофе'}).check()
    await expect(dose).toHaveValue('15')
    await submit.click()
    await expect(panel.getByText(/расчётный EY 22,5%/)).toBeVisible()
    await expect(dose).toHaveValue('')
    await tds.fill('1,4');await dose.fill('14');await mass.fill('200')
    await submit.click()
    await expect(panel.getByText(/расчётный EY 20%/)).toBeVisible()
    const saved=await read()
    expect(saved).toHaveLength(4)
    expect(saved.slice(0,2)).toEqual([existing,only])
    expect(saved[2].measurement.actualDryDose.grams).toBe(15)
    expect(saved[3].measurement.actualDryDose.grams).toBe(14)
    expect(await page.evaluate(key=>localStorage.getItem(key),journal)).toBe(originalJournal)
    await page.goto('/#/journal')
    await page.getByRole('button',{name:'Сравнить чашки',exact:true}).click()
    await page.getByRole('combobox',{name:'Первая чашка',exact:true}).selectOption('A')
    await page.getByRole('combobox',{name:'Вторая чашка',exact:true}).selectOption('B')
    await page.getByRole('combobox',{name:'Замер первой чашки'}).selectOption(only.id)
    const table=page.getByRole('table',{name:'Сохранённые измерения чашек'})
    await expect(table.getByRole('row',{name:/Источник замера/}).getByRole('cell')).toHaveText(['DiFluid R2, вручную','Другой рефрактометр, вручную'])
    await expect(table.getByRole('row',{name:/Расчётный EY/}).getByRole('cell')).toHaveText(['—','18%'])
    await table.scrollIntoViewIfNeeded()
    await page.screenshot({path:info.outputPath('comparison.png'),fullPage:true})
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    expect(await read()).toEqual(saved)
  })
  test(`measurement UX · R2 TDS only remains possible · ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({width,height:844})
    await seed(page,'[]')
    await installSimulatedR2(page)
    await page.goto('/#/journal/A')
    await openMeasurements(page)
    const panel=page.getByRole('region',{name:'Экстракция',exact:true})
    await panel.getByText('DiFluid R2 по Bluetooth',{exact:true}).click()
    await panel.getByRole('button',{name:'Подключить R2',exact:true}).click()
    await panel.getByRole('button',{name:'Принять измерение с R2',exact:true}).click()
    await expect(panel.getByText('TDS напитка: 8,11%',{exact:true})).toBeVisible()
    await panel.getByRole('button',{name:'Прикрепить замер к этой чашке',exact:true}).scrollIntoViewIfNeeded()
    await page.screenshot({path:info.outputPath('r2-tds-only.png'),fullPage:true})
    const before=await page.evaluate(key=>localStorage.getItem(key),journal)
    await panel.getByRole('button',{name:'Прикрепить замер к этой чашке',exact:true}).click()
    await expect(panel.getByText(/TDS 8,11% \(DiFluid R2, Bluetooth\); EY не рассчитано/)).toBeVisible()
    const rows=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)!),measurements)
    expect(rows).toHaveLength(1)
    expect(rows[0].measurement.readings[0]).toMatchObject({source:'ble',instrument:'difluid-r2',tdsPercent:8.11})
    expect(rows[0].measurement).not.toHaveProperty('actualDryDose')
    expect(rows[0].measurement).not.toHaveProperty('beverageMass')
    expect(await page.evaluate(key=>localStorage.getItem(key),journal)).toBe(before)
  })
  test(`measurement UX · R2 optional mass action and invalid mass refusal · ${width}px`, async ({ page }) => {
    await page.setViewportSize({width,height:844})
    await seed(page,'[]');await installSimulatedR2(page)
    await page.goto('/#/journal/A');await openMeasurements(page)
    const panel=page.getByRole('region',{name:'Экстракция',exact:true})
    await panel.getByText('DiFluid R2 по Bluetooth',{exact:true}).click()
    await panel.getByRole('button',{name:'Подключить R2',exact:true}).click()
    await panel.getByRole('button',{name:'Принять измерение с R2',exact:true}).click()
    const dose=panel.getByLabel('Фактическая доза, г (необязательно)',{exact:true})
    await expect(dose).toBeHidden()
    await panel.getByRole('button',{name:'Указать массы для EY',exact:true}).click()
    await expect(dose).toBeVisible();await expect(dose).toBeFocused();await expect(dose).toHaveValue('')
    const attach=panel.getByRole('button',{name:'Прикрепить замер к этой чашке',exact:true})
    const mass=panel.getByLabel('Масса напитка без тары, г (необязательно)',{exact:true})
    await mass.fill('-1')
    await attach.click()
    await expect(panel.getByRole('alert')).toContainText('Проверьте фактические массы')
    expect(await page.evaluate(key=>localStorage.getItem(key),measurements)).toBe('[]')
    await mass.fill('')
    await attach.click()
    await expect(panel.getByText(/TDS 8,11% \(DiFluid R2, Bluetooth\); EY не рассчитано/)).toBeVisible()
    const rows=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)!),measurements)
    expect(rows).toHaveLength(1)
    expect(rows[0].measurement).not.toHaveProperty('actualDryDose')
    expect(rows[0].measurement).not.toHaveProperty('beverageMass')
  })
}


test('measurement UX · instrument-less legacy remains unsupported without byte changes', async ({page})=>{
  const original = record(a,1.4)
  const legacy = {...original,measurement:{...original.measurement,readings:[{source:'manual',tdsPercent:1.4,recordedAtMs:99}]}}
  const existing=JSON.stringify([legacy,record(b,1.2,true)])
  await seed(page,existing)
  await page.goto('/#/journal/A')
  await openMeasurements(page)
  const panel=page.getByRole('region',{name:'Экстракция',exact:true})
  await expect(panel.getByText(/формат не поддерживается, запись сохранена/)).toBeVisible()
  await expect(panel.getByText(/Другой рефрактометр, вручную|DiFluid R2, вручную/)).toHaveCount(0)
  const before=await page.evaluate(key=>localStorage.getItem(key),journal)
  await page.goto('/#/journal')
  await page.getByRole('button',{name:'Сравнить чашки',exact:true}).click()
  await page.getByRole('combobox',{name:'Первая чашка',exact:true}).selectOption('A')
  await page.getByRole('combobox',{name:'Вторая чашка',exact:true}).selectOption('B')
  const table=page.getByRole('table',{name:'Сохранённые измерения чашек'})
  await expect(table.getByRole('row',{name:/Источник замера/}).getByRole('cell')).toHaveText(['—','Другой рефрактометр, вручную'])
  expect(await page.evaluate(key=>localStorage.getItem(key),measurements)).toBe(existing)
  expect(await page.evaluate(key=>localStorage.getItem(key),journal)).toBe(before)
})

// Native focus and invalid submission must not disappear behind fixed tabs.
for (const [width, height, keyboardHeight] of [[320,568,300],[390,844,420]]) {
  const visibleAboveTabs = async (target: import('@playwright/test').Locator) => target.evaluate(el => {
    const r = el.getBoundingClientRect()
    const tabs = document.querySelector('.tabs')!.getBoundingClientRect()
    return { top: Math.round(r.top), bottom: Math.round(r.bottom), limit: Math.round(Math.min(innerHeight, tabs.top)), visible: r.top >= -1 && r.bottom <= Math.min(innerHeight,tabs.top) + 1 }
  })
  const setup = async (page: import('@playwright/test').Page) => {
    await page.setViewportSize({width,height})
    await seed(page, '[]')
    await page.goto('/#/journal/A')
    const consent = page.getByRole('button', {name:'Понятно', exact:true})
    if (await consent.isVisible()) await consent.click()
    await openMeasurements(page)
    return page.getByRole('region',{name:'Экстракция',exact:true})
  }
  test(`measurement mobile invalid alert above tabs ${width}`, async ({page},testInfo) => {
    const panel = await setup(page)
    const tds = panel.locator('[name=tds]')
    await tds.fill('0')
    await tds.press('Enter')
    const alert = panel.getByRole('alert')
    await expect(alert).toContainText('Проверьте TDS')
    await page.screenshot({path:testInfo.outputPath('measurement-enter.png')})
    await expect.poll(async()=> (await visibleAboveTabs(alert)).visible).toBe(true)
    await panel.getByRole('button',{name:'Сохранить замер'}).click()
    await page.screenshot({path:testInfo.outputPath('measurement-save.png')})
    await expect.poll(async()=> (await visibleAboveTabs(alert)).visible).toBe(true)
    expect(await page.evaluate(key=>JSON.parse(localStorage.getItem(key)??'[]').length,measurements)).toBe(0)
    await tds.fill('1,30')
    await panel.getByRole('button',{name:'Сохранить замер'}).click()
    await expect(panel.getByRole('list',{name:'Сохранённые замеры'})).toContainText('1,3%')
  })
  test(`measurement mobile focused inputs above tabs ${width}`, async ({page},testInfo) => {
    const panel = await setup(page)
    await panel.getByText(/^Рассчитать EY/).click()
    const first = panel.locator('[name=tds]')
    await first.focus()
    await page.setViewportSize({width,height:keyboardHeight})
    await expect.poll(async()=> (await visibleAboveTabs(first)).visible).toBe(true)
    for (const name of ['tds','dryDose','beverageMass']) {
      const field=panel.locator(`[name=${name}]`)
      await field.focus()
      await expect(field).toBeFocused()
      await page.screenshot({path:testInfo.outputPath(`${name}-keyboard.png`)})
      await expect.poll(async()=> (await visibleAboveTabs(field)).visible).toBe(true)
    }
  })
}


for (const persisted of [true,false]) test(`R2 ${persisted?'lost acknowledgement':'failed write'} and edited mass never duplicate one physical reading`, async ({page}) => {
  await page.setViewportSize({width:320,height:844})
  await seed(page,'[]')
  await installSimulatedR2(page)
  await page.goto('/#/journal/A')
  await openMeasurements(page)
  const panel=page.getByRole('region',{name:'Экстракция',exact:true})
  await panel.getByText('DiFluid R2 по Bluetooth',{exact:true}).click()
  await panel.getByRole('button',{name:'Подключить R2',exact:true}).click()
  await panel.getByRole('button',{name:'Принять измерение с R2',exact:true}).click()
  await expect(panel.getByText('TDS напитка: 8,11%',{exact:true})).toBeVisible()
  await panel.getByText(/^Рассчитать EY/).click()
  await panel.getByLabel('Фактическая доза, г (необязательно)').fill('25')
  const mass=panel.getByLabel('Масса напитка без тары, г (необязательно)')
  await mass.fill('100')
  await page.evaluate(({key,persisted})=>{
    const set=Storage.prototype.setItem
    let fail=true
    Storage.prototype.setItem=function(k,value){
      if(k===key && fail){
        fail=false
        Object.assign(window,{qaAttemptId:JSON.parse(value)[0].id})
        if(persisted)set.call(this,k,value)
        throw new DOMException('QA write failure','QuotaExceededError')
      }
      return set.call(this,k,value)
    }
  },{key:measurements,persisted})
  const attach=panel.getByRole('button',{name:'Прикрепить замер к этой чашке',exact:true})
  await attach.click()
  await expect(panel.getByRole('alert')).toContainText('Замер не подтверждён')
  const before=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)!),measurements)
  expect(before).toHaveLength(persisted?1:0)
  await mass.fill('90')
  await expect(panel.getByTestId('r2-without-ey')).toContainText('Если замер уже сохранён, изменения масс не применятся.')
  await attach.click()
  await expect(panel.getByRole('status')).toContainText(persisted?'Изменения масс не применены':'Замер с R2 сохранён на устройстве.')
  const after=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)!),measurements)
  expect(after).toHaveLength(1)
  expect(after[0].id).toBe(await page.evaluate(()=>(window as unknown as {qaAttemptId:string}).qaAttemptId))
  if(persisted)expect(after).toEqual(before)
  else expect(after[0].measurement.beverageMass.grams).toBe(90)
})

async function r2Reading(page: import('@playwright/test').Page) {
  await seed(page, '[]'); await installSimulatedR2(page)
  await page.goto('/#/journal/A'); await openMeasurements(page)
  const panel = page.getByRole('region', { name: 'Экстракция', exact: true })
  await panel.getByText('DiFluid R2 по Bluetooth', { exact: true }).click()
  await panel.getByRole('button', { name: 'Подключить R2', exact: true }).click()
  await panel.getByRole('button', { name: 'Принять измерение с R2', exact: true }).click()
  await expect(panel.getByText('TDS напитка: 8,11%', { exact: true })).toBeVisible()
  return {
    panel,
    attach: panel.getByRole('button', { name: 'Прикрепить замер к этой чашке', exact: true }),
    mass: panel.getByLabel('Масса напитка без тары, г (необязательно)', { exact: true }),
    note: panel.getByTestId('r2-without-ey'),
    rows: () => page.evaluate(key => JSON.parse(localStorage.getItem(key)!), measurements),
  }
}

test('R2 without actual dose warns before writing and still saves deliberately without EY', async ({ page }) => {
  const { panel, attach, mass, note, rows } = await r2Reading(page)
  await expect(note).toHaveText('Сохранится только TDS, без EY. Для EY нужны фактическая сухая доза и масса напитка без тары. Добавить их к этому замеру позже нельзя.')
  await panel.getByRole('button', { name: 'Указать массы для EY', exact: true }).click()
  await mass.fill('36')
  await expect(note).toHaveText('Сохранятся TDS и масса напитка, без EY. Для EY нужна фактическая сухая доза. Добавить её к этому замеру позже нельзя.')
  await expect(attach).toHaveAccessibleDescription(/без EY/)
  expect(await rows()).toEqual([])
  await attach.click()
  await expect(panel.getByText(/TDS 8,11% \(DiFluid R2, Bluetooth\); EY не рассчитано/)).toBeVisible()
  await page.reload(); await openMeasurements(page)
  await expect(panel.getByText(/EY не рассчитано/)).toBeVisible()
  const saved = await rows()
  expect(saved).toHaveLength(1)
  expect(saved[0].measurement).not.toHaveProperty('actualDryDose')
  expect(saved[0].measurement.beverageMass).toMatchObject({ grams: 36, source: 'user_reported' })
  expect(saved[0].measurement.readings[0]).toMatchObject({ source: 'ble', tdsPercent: 8.11 })
})

test('R2 warning clears after the dose is confirmed; a failed write retries into one EY record', async ({ page }) => {
  const { panel, attach, mass, note, rows } = await r2Reading(page)
  await panel.getByRole('button', { name: 'Указать массы для EY', exact: true }).click()
  await mass.fill('36')
  await expect(note).toBeVisible()
  expect(await rows()).toEqual([])
  await panel.getByRole('checkbox', { name: 'Я использовал 15 г кофе' }).check()
  await expect(note).toHaveCount(0)
  await page.evaluate(key => {
    const set = Storage.prototype.setItem
    let blocked = true
    Storage.prototype.setItem = function (k, value) {
      if (k === key && blocked) { blocked = false; throw new DOMException('QA quota rejection', 'QuotaExceededError') }
      return set.call(this, k, value)
    }
  }, measurements)
  await attach.click()
  await expect(panel.getByRole('alert')).toBeVisible()
  await expect(mass).toHaveValue('36')
  expect(await rows()).toEqual([])
  await attach.click()
  await expect(panel.getByText(/расчётный EY 19,46%/)).toBeVisible()
  await page.reload(); await openMeasurements(page)
  await expect(panel.getByText(/расчётный EY 19,46%/)).toBeVisible()
  expect(await rows()).toHaveLength(1)
})

test('R2 reset after the warning writes nothing', async ({ page }) => {
  const { panel, note, rows } = await r2Reading(page)
  await expect(note).toBeVisible()
  await panel.getByRole('button', { name: 'Указать массы для EY', exact: true }).click()
  await panel.getByLabel('Фактическая доза, г (необязательно)', { exact: true }).fill('15')
  await expect(note).toContainText('Сохранятся TDS и фактическая доза, без EY')
  await panel.getByRole('button', { name: 'Отключить R2', exact: true }).click()
  await expect(note).toHaveCount(0)
  expect(await rows()).toEqual([])
})

test('R2 invalid partial masses do not promise a saved measurement', async ({ page }) => {
  const { panel, attach, mass, note, rows } = await r2Reading(page)
  await panel.getByRole('button', { name: 'Указать массы для EY', exact: true }).click()
  await mass.fill('0')
  await expect(note).toContainText('Проверьте фактические массы')
  await expect(attach).toHaveAccessibleDescription(/Проверьте фактические массы/)
  await attach.click()
  await expect(panel.getByRole('alert')).toBeVisible()
  expect(await rows()).toEqual([])
  await mass.fill('abc')
  await expect(note).toContainText('Проверьте фактические массы')
  await mass.fill('')
  const dose=panel.getByLabel('Фактическая доза, г (необязательно)', { exact: true })
  await dose.fill('0')
  await expect(note).toContainText('Проверьте фактические массы')
  await dose.fill('')
  await expect(note).toContainText('Сохранится только TDS, без EY')
  await attach.click()
  await expect.poll(rows).toHaveLength(1)
})

for (const width of [320,390]) test(`manual measurement explains exact partial payload before save · ${width}px`, async ({page},info) => {
  test.setTimeout(30_000)
  await page.setViewportSize({width,height:width===320?568:844})
  await page.addInitScript(({journal,a})=>{
    if(!localStorage.getItem('qa134-seeded')) {
      localStorage.setItem(journal,JSON.stringify([{...a,steps:[{duration:45,pourTo:45},{duration:105,pourTo:250}]}]))
      localStorage.setItem('brewmate.extraction-records.v1','[]')
      localStorage.setItem('qa134-seeded','true')
    }
  },{journal,a})
  await page.goto('/#/journal/A')
  const consent=page.getByRole('button',{name:'Понятно',exact:true})
  if(await consent.isVisible())await consent.click()
  const study=await page.locator('html').getAttribute('data-recipe-study')==='recipe32'
  const panel=page.getByRole('region',{name:study?'Замер TDS и EY':'Экстракция',exact:true})
  const add=panel.getByRole('button',{name:'Добавить замер',exact:true})
  if(study)await add.click();else await openMeasurements(page)
  const tds=panel.getByLabel('TDS напитка, %',{exact:true})
  const dose=panel.getByLabel('Фактическая доза, г (необязательно)',{exact:true})
  const mass=panel.getByLabel('Масса напитка без тары, г (необязательно)',{exact:true})
  const submit=panel.getByRole('button',{name:'Сохранить замер',exact:true})
  const note=panel.getByTestId('manual-without-ey')
  const rows=()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)??'[]'),measurements)
  await expect(note).toHaveCount(0)
  await tds.fill('1,4')
  await expect(note).toContainText('Сохранится только TDS, без EY')
  await expect(submit).toHaveAccessibleDescription(/Добавить их к этому замеру позже нельзя/)
  await panel.getByText(/^Рассчитать EY/).click()
  await mass.fill('225')
  await expect(note).toContainText('Сохранятся TDS и масса напитка, без EY')
  await expect(submit).toHaveAccessibleDescription(/нужна фактическая сухая доза/)
  await submit.scrollIntoViewIfNeeded()
  await page.screenshot({path:info.outputPath('manual-mass-only.png')})
  await mass.fill('0')
  await expect(note).toContainText('Некорректный замер не будет записан')
  await submit.click()
  await expect(panel.getByRole('alert')).toBeVisible()
  expect(await rows()).toEqual([])
  await mass.fill('abc')
  await expect(note).toContainText('Некорректный замер не будет записан')
  await mass.fill('')
  await dose.fill('14')
  await expect(note).toContainText('Сохранятся TDS и фактическая доза, без EY')
  await mass.fill('200')
  await expect(note).toHaveCount(0)
  await dose.fill('0,1')
  await expect(note).toContainText('Некорректный замер не будет записан')
  await dose.fill('14')
  await expect(note).toHaveCount(0)
  await mass.fill('')
  await expect(note).toContainText('Сохранятся TDS и фактическая доза, без EY')
  await page.evaluate(key=>{
    const set=Storage.prototype.setItem
    Storage.prototype.setItem=function(k,v){
      if(k===key){
        Storage.prototype.setItem=set
        Object.assign(window,{qaManualAttemptId:JSON.parse(v)[0].id})
        throw new DOMException('QA quota rejection','QuotaExceededError')
      }
      return set.call(this,k,v)
    }
  },measurements)
  await submit.click()
  await expect(panel.getByRole('alert')).toBeVisible()
  await expect(note).toContainText('Сохранятся TDS и фактическая доза, без EY')
  expect(await rows()).toEqual([])
  await submit.click()
  await expect.poll(rows).toHaveLength(1)
  const [saved]=await rows()
  expect(saved.id).toBe(await page.evaluate(()=>(window as unknown as {qaManualAttemptId:string}).qaManualAttemptId))
  expect(saved.measurement.actualDryDose.grams).toBe(14)
  expect(saved.measurement).not.toHaveProperty('beverageMass')
  expect(saved.measurement.readings[0]).toMatchObject({source:'manual',tdsPercent:1.4})
  await expect(panel.getByRole('list',{name:'Сохранённые замеры'})).toContainText('EY не рассчитано')
  if(study)await add.click()
  await expect(note).toHaveCount(0)
  await tds.fill('1,5')
  if(!await dose.isVisible())await panel.getByText(/^Рассчитать EY/).click()
  await mass.fill('225')
  await panel.getByRole('checkbox',{name:'Я использовал 15 г кофе'}).check()
  await expect(note).toHaveCount(0)
  await submit.click()
  await expect.poll(rows).toHaveLength(2)
  await expect(panel.getByRole('list',{name:'Сохранённые замеры'})).toContainText('22,5%')
  await page.reload()
  if(!study)await openMeasurements(page)
  await expect(panel.getByRole('list',{name:'Сохранённые замеры'})).toContainText('22,5%')
  expect((await rows())[0]).toEqual(saved)
})

for (const [persisted,edited] of [[true,true],[false,true],[true,false]]) test(`manual ${persisted?'lost acknowledgement':'failed write'} with ${edited?'edited':'unchanged'} inputs preserves one observation`, async ({page}) => {
  await page.setViewportSize({width:320,height:568})
  await page.addInitScript(({journal,a,measurements})=>{
    if(!localStorage.getItem('qa134-seeded')) {
      localStorage.setItem(journal,JSON.stringify([{...a,steps:[{duration:45,pourTo:45},{duration:105,pourTo:250}]}]))
      localStorage.setItem(measurements,'[]')
      localStorage.setItem('qa134-seeded','true')
    }
  },{journal,a,measurements})
  await page.goto('/#/journal/A')
  const consent=page.getByRole('button',{name:'Понятно',exact:true})
  if(await consent.isVisible())await consent.click()
  const study=await page.locator('html').getAttribute('data-recipe-study')==='recipe32'
  const panel=page.getByRole('region',{name:study?'Замер TDS и EY':'Экстракция',exact:true})
  if(study)await panel.getByRole('button',{name:'Добавить замер'}).click();else await openMeasurements(page)
  const tds=panel.getByLabel('TDS напитка, %',{exact:true})
  const dose=panel.getByLabel('Фактическая доза, г (необязательно)',{exact:true})
  const mass=panel.getByLabel('Масса напитка без тары, г (необязательно)',{exact:true})
  const submit=panel.getByRole('button',{name:'Сохранить замер',exact:true})
  const note=panel.getByTestId('manual-without-ey')
  const rows=()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)??'[]'),measurements)
  await tds.fill('1,4')
  await page.evaluate(({key,persisted})=>{
    const set=Storage.prototype.setItem
    Storage.prototype.setItem=function(k,v){
      if(k===key){
        Storage.prototype.setItem=set
        Object.assign(window,{qaManualAttemptId:JSON.parse(v)[0].id})
        if(persisted){
          set.call(this,k,v)
          const get=Storage.prototype.getItem
          Storage.prototype.getItem=function(readKey){
            if(readKey===key){Storage.prototype.getItem=get;throw new DOMException('QA readback unavailable','SecurityError')}
            return get.call(this,readKey)
          }
        }
        throw new DOMException('QA quota rejection','QuotaExceededError')
      }
      return set.call(this,k,v)
    }
  },{key:measurements,persisted})
  await submit.click()
  await expect(panel.getByRole('alert')).toBeVisible()
  await expect(panel.getByText('Последний ручной замер не подтверждён.',{exact:false})).toBeVisible()
  if(study)await expect(panel.getByText('Замеры TDS и EY не сохранены.',{exact:true})).toHaveCount(0)
  const before=await rows()
  expect(before).toHaveLength(persisted?1:0)
  if(!edited) {
    await expect(note).toContainText('Сохранится только TDS, без EY')
    await submit.click()
    await expect(panel.getByText('Замер сохранён на устройстве.',{exact:true})).toBeVisible()
    expect(await rows()).toEqual(before)
    return
  }
  await panel.getByText(/^Рассчитать EY/).click()
  await dose.fill('14')
  await mass.fill('0')
  await expect(note).toContainText('Некорректный замер не будет записан')
  await submit.click()
  await expect(panel.getByRole('alert')).toBeVisible()
  expect(await rows()).toEqual(before)
  await tds.fill('1,5')
  await mass.fill('200')
  // Capture before retry: warning must exist even for a complete edited draft.
  const text=await note.allTextContents()
  await submit.click()
  await expect(panel.getByText(/Замер (уже )?сохранён на устройстве\./,{exact:false})).toBeVisible()
  const after=await rows()
  expect(after).toHaveLength(1)
  expect(after[0].id).toBe(await page.evaluate(()=>(window as unknown as {qaManualAttemptId:string}).qaManualAttemptId))
  expect(text.join(' ')).toContain('Если замер уже сохранён, изменения не применятся.')
  await expect(panel.getByText(persisted?'Замер уже сохранён на устройстве. Изменения не применены.':'Замер сохранён на устройстве.',{exact:true})).toBeVisible()
  if(persisted)expect(after).toEqual(before)
  else {
    expect(after[0].measurement).toMatchObject({actualDryDose:{grams:14},beverageMass:{grams:200}})
    expect(after[0].measurement.readings[0].tdsPercent).toBe(1.5)
  }
})

test('manual committed write with lost acknowledgement is confirmed immediately and survives reopening without deduplicating new samples',async({page})=>{
  await page.setViewportSize({width:320,height:844})
  const previous=record(b,1.2,true)
  await page.addInitScript(({journal,a,b,measurements,previous})=>{
    if(!localStorage.getItem('qa134-seeded')){
      localStorage.setItem(journal,JSON.stringify([{...a,steps:[{duration:45,pourTo:45},{duration:105,pourTo:250}]},b]))
      localStorage.setItem(measurements,JSON.stringify([previous]))
      localStorage.setItem('qa134-seeded','true')
    }
  },{journal,a,b,measurements,previous})
  await page.goto('/#/journal/A')
  const consent=page.getByRole('button',{name:'Понятно',exact:true});if(await consent.isVisible())await consent.click()
  const study=await page.locator('html').getAttribute('data-recipe-study')==='recipe32'
  const panel=page.getByRole('region',{name:study?'Замер TDS и EY':'Экстракция',exact:true})
  const open=async()=>{if(study)await panel.getByRole('button',{name:'Добавить замер'}).click();else await openMeasurements(page)}
  const rows=()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)??'[]'),measurements)
  const entry=async()=>{await open();await panel.getByLabel('TDS напитка, %',{exact:true}).fill('1,4')}
  await entry()
  await page.evaluate(key=>{
    const set=Storage.prototype.setItem
    Storage.prototype.setItem=function(k,v){
      if(k===key){Storage.prototype.setItem=set;set.call(this,k,v);throw new DOMException('QA acknowledgement lost','QuotaExceededError')}
      return set.call(this,k,v)
    }
  },measurements)
  await panel.getByRole('button',{name:'Сохранить замер',exact:true}).click()
  await expect(panel.getByText('Замер сохранён на устройстве.',{exact:true})).toBeVisible()
  await expect(panel.getByRole('list',{name:'Сохранённые замеры'})).toContainText('TDS 1,4%')
  await expect(page.locator('.storageWarn')).toHaveCount(0)
  const saved=await rows()
  expect(saved).toHaveLength(2);expect(saved[0]).toEqual(previous)
  expect(saved[1]).toMatchObject({logId:'A',cupAnchor:{createdAt:a.createdAt,startedAt:a.startedAt}})
  // A true new reading with identical TDS is not deduplicated.
  await page.reload()
  if(!study)await openMeasurements(page)
  await expect(panel.getByRole('list',{name:'Сохранённые замеры'})).toContainText('TDS 1,4%')
  expect(await rows()).toEqual(saved)
  await page.getByRole('button',{name:'← Журнал',exact:true}).click()
  await page.goto('/#/journal/A')
  if(!study)await openMeasurements(page)
  await expect(panel.getByRole('list',{name:'Сохранённые замеры'})).toContainText('TDS 1,4%')
  await entry()
  await panel.getByRole('button',{name:'Сохранить замер',exact:true}).click()
  await expect.poll(rows).toHaveLength(3)
  const repeat=await rows()
  expect(repeat.slice(0,2)).toEqual(saved)
  expect(repeat[2].id).not.toBe(saved[1].id)
  expect(repeat[2].measurement.readings[0].tdsPercent).toBe(1.4)
})

test('manual final readback must match the immutable observation, not only its ID',async({page})=>{
  await page.setViewportSize({width:390,height:844})
  await page.addInitScript(({journal,a,measurements})=>{
    if(!localStorage.getItem('qa134-seeded')){
      localStorage.setItem(journal,JSON.stringify([{...a,steps:[{duration:45,pourTo:45},{duration:105,pourTo:250}]}]))
      localStorage.setItem(measurements,'[]')
      localStorage.setItem('qa134-seeded','true')
    }
  },{journal,a,measurements})
  await page.goto('/#/journal/A')
  const consent=page.getByRole('button',{name:'Понятно',exact:true});if(await consent.isVisible())await consent.click()
  const study=await page.locator('html').getAttribute('data-recipe-study')==='recipe32'
  const panel=page.getByRole('region',{name:study?'Замер TDS и EY':'Экстракция',exact:true})
  if(study)await panel.getByRole('button',{name:'Добавить замер'}).click();else await openMeasurements(page)
  const tds=panel.getByLabel('TDS напитка, %',{exact:true})
  await tds.fill('1,4')
  await page.evaluate(key=>{
    const set=Storage.prototype.setItem
    Storage.prototype.setItem=function(k,v){
      if(k!==key)return set.call(this,k,v)
      Storage.prototype.setItem=set
      const rows=JSON.parse(v)
      rows[0].measurement.readings[0].tdsPercent=1.5
      set.call(this,k,JSON.stringify(rows))
    }
  },measurements)
  await panel.getByRole('button',{name:'Сохранить замер',exact:true}).click()
  await expect(panel.getByRole('alert')).toBeVisible()
  await expect(panel.getByText('Последний ручной замер не подтверждён.',{exact:false})).toBeVisible()
  await expect(panel.getByText('Замер сохранён на устройстве.',{exact:true})).toHaveCount(0)
  await expect(tds).toHaveValue('1,4')
  const raw=await page.evaluate(key=>localStorage.getItem(key),measurements)
  await panel.getByRole('button',{name:'Сохранить замер',exact:true}).click()
  await expect(panel.getByRole('alert')).toContainText('конфликт идентификаторов')
  expect(await page.evaluate(key=>localStorage.getItem(key),measurements)).toBe(raw)
})

test('mass-only V2 and TDS V1 restore together without invented readings or rewrite', async ({ browser, page, baseURL }) => {
  const reported = {...record(a,1.2),measurement:{version:2,actualDryDose:{grams:14,source:'user_reported',recordedAtMs:99},beverageMass:{grams:210,source:'user_reported',recordedAtMs:99}}}
  const ordinary = [reported, record(b,1.4)]
  const saved = JSON.stringify(ordinary)
  const { readFile } = await import('node:fs/promises')
  await seed(page,saved)
  await page.goto('/#/settings')
  const consent=page.getByRole('button',{name:'Понятно',exact:true});if(await consent.isVisible())await consent.click()
  const [file]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:/Скачать копию/}).click()])
  const bytes=await readFile((await file.path())!)
  expect(JSON.parse(bytes.toString())).toMatchObject({app:'brewmate-measurements-backup',data:{extractionRecords:ordinary}})
  const fresh=await browser.newContext({baseURL})
  try {
    const target=await fresh.newPage()
    await target.goto('/#/settings')
    const notice=target.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()
    const upload=async()=>{
      const [chooser]=await Promise.all([target.waitForEvent('filechooser'),target.getByRole('button',{name:/Загрузить из файла/}).click()])
      await chooser.setFiles({name:'mass-only.json',mimeType:'application/json',buffer:bytes})
      await expect(target.getByText(/В файле:.*замеров напитка 2/)).toBeVisible()
    }
    await upload()
    const snap=()=>target.evaluate(({journal,measurements})=>[localStorage.getItem(journal),localStorage.getItem(measurements)],{journal,measurements})
    const confirmed=await snap()
    expect(JSON.parse(confirmed[1]!)).toEqual(ordinary)
    await target.reload();await upload();expect(await snap()).toEqual(confirmed)
    await target.goto('/#/journal')
    await target.getByRole('button',{name:'Сравнить чашки',exact:true}).click()
    await target.getByRole('combobox',{name:'Первая чашка',exact:true}).selectOption('A')
    await target.getByRole('combobox',{name:'Вторая чашка',exact:true}).selectOption('B')
    const table=target.getByRole('table',{name:'Сохранённые измерения чашек'})
    await expect(table.getByRole('row',{name:/Фактическая доза/}).getByRole('cell')).toHaveText(['14 г','—'])
    await expect(table.getByRole('row',{name:/TDS напитка/}).getByRole('cell')).toHaveText(['—','1,4%'])
    await expect(table.getByRole('row',{name:/Расчётный EY/}).getByRole('cell')).toHaveText(['—','—'])
    expect(await snap()).toEqual(confirmed)
  } finally {await fresh.close()}
})

for(const initialMass of [true,false]) for(const persisted of [true,false]) test(`mass-only cross-wire retry · ${initialMass?'V2 to V1':'V1 to V2'} · ${persisted?'stored':'not stored'}`,async({page})=>{
  test.setTimeout(25_000) // Two real submissions and an injected fault on a narrow WebKit viewport.
  await page.setViewportSize({width:320,height:568})
  await page.addInitScript(({journal,a,measurements})=>{
    if(!localStorage.getItem('qa134-seeded')){
      localStorage.setItem(journal,JSON.stringify([{...a,steps:[{duration:45,pourTo:45},{duration:105,pourTo:250}]}]))
      localStorage.setItem(measurements,'[]')
      localStorage.setItem('qa134-seeded','true')
    }
  },{journal,a,measurements})
  await page.goto('/#/journal/A')
  const consent=page.getByRole('button',{name:'Понятно',exact:true});if(await consent.isVisible())await consent.click()
  const study=await page.locator('html').getAttribute('data-recipe-study')==='recipe32'
  const panel=page.getByRole('region',{name:study?'Замер TDS и EY':'Экстракция',exact:true})
  if(study)await panel.getByRole('button',{name:'Добавить замер'}).click();else await openMeasurements(page)
  const tds=panel.getByLabel('TDS напитка, %',{exact:true})
  const dose=panel.getByLabel('Фактическая доза, г (необязательно)',{exact:true})
  const submit=panel.getByRole('button',{name:'Сохранить замер',exact:true})
  await panel.getByText(/^Рассчитать EY/).click()
  await dose.fill('14')
  if(initialMass)await expect(panel.getByTestId('manual-without-ey')).toContainText('Сохранится фактическая доза, без TDS и EY')
  else await tds.fill('1,4')
  const journalBefore=await page.evaluate(key=>localStorage.getItem(key),journal)
  await page.evaluate(({key,persisted})=>{
    const set=Storage.prototype.setItem
    Storage.prototype.setItem=function(k,v){
      if(k!==key)return set.call(this,k,v)
      Storage.prototype.setItem=set
      Object.assign(window,{qaMassAttemptId:JSON.parse(v)[0].id})
      if(persisted){
        set.call(this,k,v)
        const get=Storage.prototype.getItem
        Storage.prototype.getItem=function(readKey){
          if(readKey===key){Storage.prototype.getItem=get;throw new DOMException('QA readback unavailable','SecurityError')}
          return get.call(this,readKey)
        }
      }
      throw new DOMException('QA quota rejection','QuotaExceededError')
    }
  },{key:measurements,persisted})
  await submit.scrollIntoViewIfNeeded()
  await submit.click()
  await expect(panel.getByRole('alert')).toBeVisible()
  await expect(panel.getByText('Последний ручной замер не подтверждён.',{exact:false})).toBeVisible()
  const rows=()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)??'[]'),measurements)
  const before=await rows()
  expect(before).toHaveLength(persisted?1:0)
  if(persisted)expect(before[0].measurement).toMatchObject({version:initialMass?2:1,actualDryDose:{grams:14}})
  await tds.fill(initialMass?'1,5':'');await dose.fill('13,5')
  await expect(panel.getByTestId('manual-without-ey')).toContainText('Если замер уже сохранён, изменения не применятся.')
  await submit.scrollIntoViewIfNeeded()
  await submit.click()
  await expect(panel.getByText(persisted?'Замер уже сохранён на устройстве. Изменения не применены.':'Замер сохранён на устройстве.',{exact:true})).toBeVisible()
  const after=await rows()
  expect(after).toHaveLength(1)
  expect(after[0].id).toBe(await page.evaluate(()=>(window as unknown as {qaMassAttemptId:string}).qaMassAttemptId))
  if(persisted)expect(after).toEqual(before)
  else if(initialMass)expect(after[0].measurement).toMatchObject({version:1,readings:[{tdsPercent:1.5}],actualDryDose:{grams:13.5}})
  else {expect(after[0].measurement).toMatchObject({version:2,actualDryDose:{grams:13.5}});expect(after[0].measurement).not.toHaveProperty('readings')}
  expect(await page.evaluate(key=>localStorage.getItem(key),journal)).toBe(journalBefore)
})
