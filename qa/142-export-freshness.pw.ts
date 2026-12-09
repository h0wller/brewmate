import { expect, test } from '@playwright/test'
import type { BrowserContext, Download, Page, TestInfo } from '@playwright/test'
import { readFile } from 'node:fs/promises'

const keys = {
  beans: 'brewmate.beans.v1',
  sessions: 'brewmate.cupping.v1',
  grindChecks: 'brewmate.grindchecks.v1',
} as const
const lot = {
  id: 'qa-lot', name: 'QA lot', assessmentVersion: 2,
  quality: {
    aroma: 7, flavor: 7, aftertaste: 7, acidity: 7, body: 7, balance: 7, overall: 7,
    clean: 7, sweet: 7, mouthfeel: 7,
  },
  cups: {
    sweetness: [null, null, null, null, null],
    uniformity: [null, null, null, null, null],
    clean: [null, null, null, null, null],
  },
  defects: [], defectsReviewed: false, notes: '',
}
const before = {
  beans: [{ id: 'qa-bean', name: 'QA old bean', roastDate: '2026-10-01', createdAt: 10, updatedAt: 11 }],
  sessions: [{ id: 'qa-cupping', title: 'QA old cupping', form: 'sca', lots: [lot], createdAt: 10, updatedAt: 11 }],
  grindChecks: [{ id: 'qa-grind', at: 11, size: 'medium', setting: 12, d10: 200, d50: 500, d90: 900, n: 30 }],
}
const committed = {
  beans: [{ ...before.beans[0], name: 'QA newer bean', updatedAt: 21 }],
  sessions: [{ ...before.sessions[0], title: 'QA newer cupping', updatedAt: 21 }],
  grindChecks: [{ ...before.grindChecks[0], at: 21, d50: 550 }],
}
const entries = (data: typeof before) => [
  [keys.beans, JSON.stringify(data.beans)],
  [keys.sessions, JSON.stringify(data.sessions)],
  [keys.grindChecks, JSON.stringify(data.grindChecks)],
] as const

test('ordinary backup from a stale tab keeps the sibling revisions (#131)', async ({ page, context, baseURL }, info) => {
  const origin = new URL(baseURL!).origin
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await context.addInitScript(({ origin, seed }) => {
    if (location.origin !== origin || localStorage.getItem('__qa142_export_seed')) return
    localStorage.setItem('__qa142_export_seed', 'yes')
    for (const [key, value] of seed) localStorage.setItem(key, value)
  }, { origin, seed: entries(before) })

  const downloadCopy = async (name: string) => {
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: /Скачать копию$/ }).click(),
    ])
    const path = info.outputPath(name)
    await download.saveAs(path)
    return { filename: download.suggestedFilename(), payload: JSON.parse(await readFile(path, 'utf8')) }
  }

  await page.goto('/#/settings')
  const control = await downloadCopy('control.json')
  expect(control.payload).toMatchObject(before)

  const sibling = await context.newPage()
  await sibling.goto('/#/settings')
  await expect(sibling.getByRole('heading', { name: 'Настройки' })).toBeVisible()
  await sibling.evaluate(rows => {
    for (const [key, value] of rows) localStorage.setItem(key, value)
  }, entries(committed))

  const persisted = await page.evaluate(list => list.map(key => [key, localStorage.getItem(key)]), Object.values(keys))
  expect(persisted).toEqual(entries(committed))
  const exported = await downloadCopy('stale-tab.json')
  const evidence = { control: control.filename, exported, persisted }
  await info.attach('evidence.json', { body: JSON.stringify(evidence, null, 2), contentType: 'application/json' })
  console.log('BACKUP_FRESHNESS', JSON.stringify(evidence))
  expect(await page.evaluate(list => list.map(key => [key, localStorage.getItem(key)]), Object.values(keys))).toEqual(persisted)
  expect(exported.payload).toMatchObject(committed)
})

const lockName = 'brewmate:journal-mutation:v1'
const ordinaryName = /^brewmate-\d{4}-\d{2}-\d{2}\.json$/

async function openSettings(context: BrowserContext, page: Page, baseURL: string) {
  const origin = new URL(baseURL).origin
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await context.addInitScript(({ origin, seed }) => {
    if (location.origin !== origin || location.pathname !== '/') return
    for (const [key, value] of seed) localStorage.setItem(key, value)
  }, { origin, seed: entries(before) })
  await page.goto('/#/settings')
  await expect(page.getByRole('heading', { name: 'Настройки' })).toBeVisible()
}

async function traceExport(page: Page, readFault?: string) {
  const messages: string[] = []
  await page.exposeFunction('qaExportWrites', (operation: string, key: string) => messages.push(`${operation}:${key}`))
  await page.evaluate(readFault => {
    const trace = (window as Window & { qaExportWrites?: (op: string, key: string) => void }).qaExportWrites!
    const { getItem, setItem, removeItem, clear } = Storage.prototype
    Storage.prototype.getItem = function (key) {
      if (this === localStorage && key === readFault) throw new DOMException('QA origin read refusal', 'SecurityError')
      return getItem.call(this, key)
    }
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage) trace('set', key)
      return setItem.call(this, key, value)
    }
    Storage.prototype.removeItem = function (key) {
      if (this === localStorage) trace('remove', key)
      return removeItem.call(this, key)
    }
    Storage.prototype.clear = function () {
      if (this === localStorage) trace('clear', '')
      return clear.call(this)
    }
  }, readFault)
  return messages
}

async function readDownload(page: Page, info: TestInfo, name: string) {
  const download = await page.waitForEvent('download')
  const path = info.outputPath(name)
  await download.saveAs(path)
  return { filename: download.suggestedFilename(), payload: JSON.parse(await readFile(path, 'utf8')) }
}

test('StorageWarning exports committed rows after waiting for a cooperating writer (#131)', async ({ page, context, baseURL }, info) => {
  await openSettings(context, page, baseURL!)
  // Real failed user mutation (Bean name edit) raises the warning; no mount effect.
  await page.goto('/#/beans/qa-bean')
  const name = page.getByPlaceholder('Эфиопия Иргачефф')
  await expect(name).toBeVisible()
  await page.evaluate(slot => {
    const setItem = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage && key === slot) throw new DOMException('QA Bean write refusal', 'QuotaExceededError')
      return setItem.call(this, key, value)
    }
  }, keys.beans)
  await name.fill('QA warning draft')
  const warning = page.locator('.storageWarn')
  await expect(warning).toBeVisible()
  const button = warning.getByRole('button', { name: 'Скачать копию данных', exact: true })
  await expect(button).toBeVisible()
  const writer = await context.newPage()
  // Same-origin test-only document; no App mount or normalization in this writer.
  await writer.route(new URL('/qa-backup-writer', baseURL!).href, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>QA writer</title>' }))
  await writer.goto('/qa-backup-writer')
  await writer.evaluate(name => new Promise<void>(acquired => {
    void navigator.locks.request(name, () => new Promise<void>(release => {
      Object.assign(window, { qaReleaseExport: release })
      acquired()
    }))
  }), lockName)
  const writes = await traceExport(page)
  const outcome = readDownload(page, info, 'storage-warning.json')
  await button.click()
  await expect.poll(() => writer.evaluate(async name =>
    (await navigator.locks.query()).pending?.some(lock => lock.name === name), lockName)).toBe(true)
  await writer.evaluate(rows => {
    for (const [key, value] of rows) localStorage.setItem(key, value)
    ;(window as Window & { qaReleaseExport?: () => void }).qaReleaseExport!()
  }, entries(committed))
  const exported = await outcome
  expect(writes).toEqual([])
  expect(await writer.evaluate(list => list.map(key => [key, localStorage.getItem(key)]), Object.values(keys))).toEqual(entries(committed))
  expect(exported.filename).toMatch(ordinaryName)
  expect(exported.payload).toMatchObject({ app: 'brewmate', version: 1, ...committed })
})

for (const failure of ['invalid raw', 'read refused'] as const) {
  test(`Settings must not label ${failure} cupping as an ordinary full backup (#131)`, async ({ page, context, baseURL }) => {
    await openSettings(context, page, baseURL!)
    const key = keys.sessions
    if (failure === 'invalid raw') await page.evaluate(k => localStorage.setItem(k, '{"not":"a list"}'), key)
    const rawBefore = await page.evaluate(k => localStorage.getItem(k), key)
    const downloads: string[] = []
    page.on('download', file => downloads.push(file.suggestedFilename()))
    const writes = await traceExport(page, failure === 'read refused' ? key : undefined)
    await page.getByRole('button', { name: /Скачать копию$/ }).click()
    await expect(page.getByText(/Резервная копия скачана|(?:не удалось|неполная|недоступ|не подтверждена|восстановлен)/i).last()).toBeVisible()
    // Flush observation before restoring the fault-free read for raw comparison.
    await page.evaluate(() => new Promise(requestAnimationFrame))
    expect(writes).toEqual([])
    expect(downloads.filter(name => ordinaryName.test(name))).toEqual([])
    await expect(page.getByText('Резервная копия скачана.', { exact: true })).toHaveCount(0)
    if (failure === 'invalid raw') expect(await page.evaluate(k => localStorage.getItem(k), key)).toBe(rawBefore)
  })
}

test('ordinary Settings export excludes the optimistic Bean draft (#131)', async ({ page, context, baseURL }, info) => {
  await openSettings(context, page, baseURL!)
  await page.goto('/#/beans/qa-bean')
  const rawBefore = await page.evaluate(key => localStorage.getItem(key), keys.beans)
  await page.evaluate(slot => {
    const setItem = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage && key === slot) throw new DOMException('QA Bean write refusal', 'QuotaExceededError')
      return setItem.call(this, key, value)
    }
  }, keys.beans)
  await page.getByPlaceholder('Эфиопия Иргачефф').fill('Uncommitted QA draft')
  await expect(page.getByRole('button', { name: 'Повторить сохранение зерна' })).toBeVisible()
  await page.evaluate(() => { location.hash = '#/settings' })
  await expect(page.getByRole('heading', { name: 'Настройки' })).toBeVisible()
  const writes = await traceExport(page)
  const outcome = readDownload(page, info, 'pending-draft.json')
  await page.getByRole('button', { name: /Скачать копию$/ }).click()
  const exported = await outcome
  expect(await page.evaluate(key => localStorage.getItem(key), keys.beans)).toBe(rawBefore)
  expect(writes).toEqual([])
  expect(exported.filename).toMatch(ordinaryName)
  expect(exported.payload).toMatchObject({ app: 'brewmate', version: 1, beans: before.beans })
})

const recipe = {
  id: 'qa-legacy-recipe', title: 'Legacy V60', method: 'v60', doseG: 15, waterG: 250,
  tempC: 93, steps: [], createdAt: 2, updatedAt: 11,
}
const recipeKey = 'brewmate.recipes.v1'

test('a write during the first raw read cannot be reported as a full obsolete copy (#131)', async ({ context, page, baseURL }, info) => {
  await openSettings(context, page, baseURL!)
  const next = { ...recipe, title: 'Committed sibling V60', updatedAt: 21 }
  await page.evaluate(({ slot, recipe, changes }) => {
    const { getItem, setItem } = Storage.prototype
    localStorage.setItem(slot, JSON.stringify([recipe]))
    let changed = false
    Storage.prototype.getItem = function (key) {
      const raw = getItem.call(this, key)
      if (this === localStorage && key === slot && !changed) {
        changed = true
        Object.assign(window, { qaBackupDrift: true })
        // Deterministic stand-in for a writer not taking the current lock.
        for (const [changedKey, value] of changes) setItem.call(this, changedKey, value)
      }
      return raw
    }
  }, { slot: recipeKey, recipe, changes: [[recipeKey, JSON.stringify([next])], ...entries(committed)] })
  const downloads: Download[] = []
  page.on('download', file => downloads.push(file))
  const writes = await traceExport(page)
  await page.getByRole('button', { name: /Скачать копию$/ }).click()
  await expect(page.getByText(/Резервная копия скачана|(?:не удалось|неполная|недоступ|не подтверждена|данные изменились)/i).last()).toBeVisible()
  await page.evaluate(() => new Promise(requestAnimationFrame))
  expect(await page.evaluate(() => (window as Window & { qaBackupDrift?: boolean }).qaBackupDrift)).toBe(true)
  expect(await page.evaluate(slot => localStorage.getItem(slot), recipeKey)).toBe(JSON.stringify([next]))
  expect(writes).toEqual([])
  const ordinary = downloads.filter(file => ordinaryName.test(file.suggestedFilename()))
  if (await page.getByText('Резервная копия скачана.', { exact: true }).count()) expect(ordinary).toHaveLength(1)
  for (const file of ordinary) {
    const path = info.outputPath('capture-drift.json')
    await file.saveAs(path)
    expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ recipes: [next], ...committed })
  }
})

test('an older v1 file missing optional collections can still be imported and exported (#131)', async ({ context, page, baseURL }, info) => {
  await openSettings(context, page, baseURL!)
  const [file] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: /Загрузить из файла$/ }).click(),
  ])
  await file.setFiles({
    name: 'legacy-v1.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ app: 'brewmate', version: 1, recipes: [recipe] })),
  })
  await expect(page.getByText(/Импортировано: рецептов 1/)).toBeVisible()
  const writes = await traceExport(page)
  const outcome = readDownload(page, info, 'legacy-roundtrip.json')
  await page.getByRole('button', { name: /Скачать копию$/ }).click()
  const exported = await outcome
  expect(writes).toEqual([])
  expect(exported.filename).toMatch(ordinaryName)
  expect(exported.payload).toMatchObject({ app: 'brewmate', version: 1, recipes: [recipe], ...before })
})
