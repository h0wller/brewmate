import { expect, test } from '@playwright/test'
import type { Page, BrowserContext, APIRequestContext } from '@playwright/test'
import { readFile } from 'node:fs/promises'

const origin = 'http://127.0.0.1:4173'
const logKey = 'brewmate.logs.v1'
const observationKey = 'brewmate.extraction-records.v1'
const recipeKey = 'brewmate.recipes.v1'
const cup = {
  id: 'v2-synthetic-cup', title: 'Synthetic V60', method: 'v60',
  doseG: 15, waterG: 250, tempC: 93, steps: [], startedAt: 1,
  durationS: 120, createdAt: 2, updatedAt: 3,
}
const recipe = {
  id: 'v2-synthetic-recipe', title: 'Synthetic recipe', method: 'v60',
  doseG: 15, waterG: 250, tempC: 93, steps: [], createdAt: 2, updatedAt: 3,
}
const observations = [
  { version: 1, id: 'v2-manual', logId: cup.id, cupAnchor: { createdAt: 2, startedAt: 1 },
    measurement: { version: 1, readings: [{ source: 'manual', instrument: 'difluid-r2', tdsPercent: 1.38, recordedAtMs: 4 }], selectedReadingIndex: 0 } },
  { version: 1, id: 'v2-opaque', logId: cup.id, cupAnchor: { createdAt: 2, startedAt: 1 },
    measurement: { version: 99, opaque: { bytes: [1, 2, 3], extension: { retain: true } } } },
]
const ordinary = { app: 'brewmate', version: 1, logs: [{ ...cup, id: 'existing-synthetic-cup' }], recipes: [recipe] }
const snapshot = (page: Page) => page.evaluate(() => Object.fromEntries(
  Object.keys(localStorage).sort().map(key => [key, localStorage.getItem(key)]),
))
const readSlot = (page: Page, key: string) => page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null'), key)
const success = (page: Page) => page.getByText(/✅ Импортировано:.*завариваний 1/)
async function settings(page: Page) {
  await page.goto('/#/settings')
  await expect(page.getByRole('heading', { name: 'Настройки' })).toBeVisible()
}
async function isolate(context: BrowserContext) {
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
}
async function seed(context: BrowserContext) {
  await context.addInitScript(({ origin, logKey, observationKey, recipeKey, cup, observations, recipe }) => {
    if (location.origin !== origin || localStorage.getItem('__backup_v2_seeded')) return
    localStorage.setItem(logKey, JSON.stringify([cup]))
    localStorage.setItem(observationKey, JSON.stringify(observations))
    localStorage.setItem(recipeKey, JSON.stringify([recipe]))
    localStorage.setItem('__backup_v2_seeded', 'yes')
  }, { origin, logKey, observationKey, recipeKey, cup, observations, recipe })
}
async function upload(page: Page, bytes: Buffer) {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: /Загрузить из файла/ }).click(),
  ])
  await chooser.setFiles({ name: 'synthetic-backup.json', mimeType: 'application/json', buffer: bytes })
}
async function download(page: Page, path: string) {
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: /Скачать копию$/ }).click(),
  ])
  await file.saveAs(path)
  return readFile(path)
}
async function watchWrites(page: Page) {
  await page.evaluate(() => {
    const calls: string[] = []
    Object.defineProperty(window, '__v2BackupWrites', { value: calls, configurable: true })
    const setItem = Storage.prototype.setItem
    const removeItem = Storage.prototype.removeItem
    const clear = Storage.prototype.clear
    Storage.prototype.setItem = function(key, value) {
      if (this === localStorage) calls.push('set:' + key)
      return setItem.call(this, key, value)
    }
    Storage.prototype.removeItem = function(key) {
      if (this === localStorage) calls.push('remove:' + key)
      return removeItem.call(this, key)
    }
    Storage.prototype.clear = function() {
      if (this === localStorage) calls.push('clear')
      return clear.call(this)
    }
  })
}
const writes = (page: Page) => page.evaluate(() => (window as unknown as { __v2BackupWrites: string[] }).__v2BackupWrites)
async function switchBuild(request: APIRequestContext, version: 'v1' | 'v2') {
  expect((await request.post('/__e2e/switch', { data: { version } })).ok()).toBe(true)
}
async function sourceArchive(page: Page, context: BrowserContext, path: string) {
  await isolate(context)
  await seed(context)
  await settings(page)
  const before = await snapshot(page)
  const bytes = await download(page, path)
  const value = JSON.parse(bytes.toString('utf8'))
  expect(Object.keys(value).sort()).toEqual(['app', 'payload', 'version'])
  expect(value).toMatchObject({ app: 'brewmate', version: 2, payload: {
    app: 'brewmate', version: 1, logs: [cup], recipes: [recipe], extractionRecords: observations,
  } })
  expect(value.payload).not.toHaveProperty('stagedExtraction')
  await expect(page.getByText(/открывайте его только в совместимой версии BrewMate/)).toBeVisible()
  expect(await snapshot(page)).toEqual(before)
  return { bytes, value }
}
async function verifyRestore(page: Page, bytes: Buffer, path: string) {
  await settings(page)
  await upload(page, bytes)
  await expect(success(page)).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Настройки' })).toBeVisible()
  expect(await readSlot(page, logKey)).toEqual([cup])
  expect(await readSlot(page, recipeKey)).toEqual([recipe])
  expect(await readSlot(page, observationKey)).toEqual(observations)
  const exported = JSON.parse((await download(page, path)).toString('utf8'))
  expect(Object.keys(exported).sort()).toEqual(['app', 'payload', 'version'])
  expect(exported).toMatchObject({ app: 'brewmate', version: 2, payload: {
    app: 'brewmate', version: 1, logs: [cup], recipes: [recipe], extractionRecords: observations,
  } })
  return exported
}

test('actual v2 file roundtrip and historical flat preview preserve the complete observation payload', async ({ page, context, browser }, testInfo) => {
  const { bytes, value } = await sourceArchive(page, context, testInfo.outputPath('actual-v2.json'))
  for (const [name, input] of [['v2', bytes], ['historical-flat-v1', Buffer.from(JSON.stringify(value.payload))]] as const) {
    const clean = await browser.newContext({ baseURL: origin, serviceWorkers: 'block' })
    try {
      await isolate(clean)
      const restored = await verifyRestore(await clean.newPage(), input, testInfo.outputPath(name + '-reexport.json'))
      expect({ ...restored.payload, exportedAt: value.payload.exportedAt }).toEqual(value.payload)
    } finally { await clean.close() }
  }
})

test('ordinary v1 remains an ordinary flat backup with observed real local writes', async ({ page, context }, testInfo) => {
  await isolate(context)
  await settings(page)
  await watchWrites(page)
  await upload(page, Buffer.from(JSON.stringify(ordinary)))
  await expect(success(page)).toBeVisible()
  expect(await writes(page)).toContain('set:' + logKey)
  await page.reload()
  const file = JSON.parse((await download(page, testInfo.outputPath('ordinary-v1.json'))).toString('utf8'))
  expect(file).toMatchObject({ app: 'brewmate', version: 1, logs: ordinary.logs, recipes: ordinary.recipes })
  expect(file).not.toHaveProperty('payload')
})

for (const kind of ['shadow', 'future', 'missing', 'raw-recovery', 'missing-recipe-id', 'null-recipe'] as const) {
  test('malformed v2 ' + kind + ' refuses before any persistent writes', async ({ page, context, browser }, testInfo) => {
    const { value } = await sourceArchive(page, context, testInfo.outputPath('source.json'))
    const target = await browser.newContext({ baseURL: origin, serviceWorkers: 'block' })
    try {
      await isolate(target)
      const dest = await target.newPage()
      await settings(dest)
      await watchWrites(dest)
      await upload(dest, Buffer.from(JSON.stringify(ordinary)))
      await expect(success(dest)).toBeVisible()
      expect(await writes(dest)).toContain('set:' + logKey)
      await dest.reload()
      await expect(dest.getByRole('heading', { name: 'Настройки' })).toBeVisible()
      const before = await snapshot(dest)
      await watchWrites(dest)
      const malformed = kind === 'shadow' ? { ...value, logs: value.payload.logs } :
        kind === 'future' ? { ...value, version: 3 } :
        kind === 'missing' ? { ...value, payload: { ...value.payload, extractionRecords: undefined } } :
        kind === 'missing-recipe-id' ? { ...value, payload: { ...value.payload, recipes: [...value.payload.recipes, { title: 'Missing ID' }] } } :
        kind === 'null-recipe' ? { ...value, payload: { ...value.payload, recipes: [...value.payload.recipes, null] } } :
        { ...value, payload: { ...value.payload, rawExtractionRecordsRecovery: ' { "unknown": 123 } ' } }
      await upload(dest, Buffer.from(JSON.stringify(malformed)))
      await expect(dest.getByText(/❌ Импорт:.*Сохраните исходный файл/)).toBeVisible()
      await expect(dest.getByText(/✅ Импортировано:/)).toHaveCount(0)
      expect(await writes(dest)).toEqual([])
      expect(await snapshot(dest)).toEqual(before)
      await dest.reload()
      await expect(dest.getByRole('heading', { name: 'Настройки' })).toBeVisible()
      expect(await snapshot(dest)).toEqual(before)
    } finally { await target.close() }
  })
}

test('legacy build rejects actual v2 export with zero writes and keeps ordinary v1 import', async ({ page, context, browser, request }, testInfo) => {
  if (!process.env.BREWMATE_E2E_BASE_DIR) throw new Error('Legacy evidence requires pinned actual old build')
  await switchBuild(request, 'v2')
  const { bytes } = await sourceArchive(page, context, testInfo.outputPath('actual-new-export.json'))
  await switchBuild(request, 'v1')
  const legacy = await browser.newContext({ baseURL: origin, serviceWorkers: 'block' })
  try {
    await isolate(legacy)
    const old = await legacy.newPage()
    await settings(old)
    await watchWrites(old)
    await upload(old, Buffer.from(JSON.stringify(ordinary)))
    await expect(success(old)).toBeVisible()
    expect(await writes(old)).toContain('set:' + logKey)
    await old.reload()
    await expect(old.getByRole('heading', { name: 'Настройки' })).toBeVisible()
    const before = await snapshot(old)
    await watchWrites(old)
    await upload(old, bytes)
    await expect(old.getByText(/❌ Импорт: в файле нет данных BrewMate/)).toBeVisible()
    await expect(old.getByText(/✅ Импортировано:/)).toHaveCount(0)
    expect(await writes(old)).toEqual([])
    expect(await snapshot(old)).toEqual(before)
    await old.reload()
    await expect(old.getByRole('heading', { name: 'Настройки' })).toBeVisible()
    expect(await snapshot(old)).toEqual(before)
    expect(await readSlot(old, logKey)).toEqual(ordinary.logs)
  } finally { await legacy.close() }
})


test('nested v2 preserves #232 bean collision refusal and distinct-identity restore', async ({ page, context, browser }, testInfo) => {
  const { value } = await sourceArchive(page, context, testInfo.outputPath('actual-v2-source.json'))
  const beanKey = 'brewmate.beans.v1'
  const profileKey = 'brewmate.grinder.v1'
  const existingBean = { id: 'synthetic-bean-collision', name: 'Existing bean', createdAt: 10, updatedAt: 11 }
  const incomingBean = { id: existingBean.id, name: 'Different bean identity', createdAt: 20, updatedAt: 21 }
  const existingCup = { ...cup, id: 'existing-v2-cup', title: 'Existing measured cup' }
  const existingObservation = { ...observations[1], id: 'existing-v2-observation', logId: existingCup.id }
  const existingProfile = { calibration: { fine: '12', coarse: '30' } }
  const target = await browser.newContext({ baseURL: origin, serviceWorkers: 'block' })
  try {
    await isolate(target)
    await target.addInitScript(({ origin, data }) => {
      if (location.origin !== origin || localStorage.getItem('__v2_collision_seeded')) return
      for (const [key, value] of Object.entries(data)) localStorage.setItem(key, JSON.stringify(value))
      localStorage.setItem('__v2_collision_seeded', 'yes')
    }, { origin, data: { [beanKey]: [existingBean], [logKey]: [existingCup],
      [observationKey]: [existingObservation], [profileKey]: existingProfile } })
    const dest = await target.newPage()
    await settings(dest)
    expect(await readSlot(dest, beanKey)).toEqual([existingBean])
    expect(await readSlot(dest, logKey)).toEqual([existingCup])
    expect(await readSlot(dest, observationKey)).toEqual([existingObservation])
    expect(await readSlot(dest, profileKey)).toEqual(existingProfile)
    const before = await snapshot(dest)
    await watchWrites(dest)
    const incoming = { ...value, payload: { ...value.payload, beans: [incomingBean] } }
    await upload(dest, Buffer.from(JSON.stringify(incoming)))
    await expect(dest.getByText(/❌ Импорт: В копиях найдены разные записи о зерне с одинаковым ID/)).toBeVisible()
    await expect(dest.getByText(/✅ Импортировано:/)).toHaveCount(0)
    expect(await writes(dest)).toEqual([])
    expect(await snapshot(dest)).toEqual(before)
    await dest.reload()
    await expect(dest.getByRole('heading', { name: 'Настройки' })).toBeVisible()
    expect(await snapshot(dest)).toEqual(before)
    const distinctBean = { ...incomingBean, id: 'synthetic-distinct-bean' }
    await watchWrites(dest)
    await upload(dest, Buffer.from(JSON.stringify({ ...incoming, payload: { ...incoming.payload, beans: [distinctBean] } })))
    await expect(success(dest)).toBeVisible()
    expect(await writes(dest)).toContain('set:' + beanKey)
    expect(await writes(dest)).toContain('set:' + observationKey)
    await dest.reload()
    await expect(dest.getByRole('heading', { name: 'Настройки' })).toBeVisible()
    const assertRows = async (key: string, rows: unknown[]) => {
      const stored = await readSlot(dest, key)
      expect(stored).toHaveLength(rows.length)
      expect(stored).toEqual(expect.arrayContaining(rows))
    }
    await assertRows(beanKey, [existingBean, distinctBean])
    await assertRows(logKey, [existingCup, cup])
    await assertRows(observationKey, [existingObservation, ...observations])
    expect(await readSlot(dest, profileKey)).toEqual(existingProfile)
  } finally { await target.close() }
})
