import { expect, test } from '@playwright/test'
import type { Page, APIRequestContext, BrowserContext } from '@playwright/test'
import { readFile } from 'node:fs/promises'

const logsKey = 'brewmate.logs.v1'
const recordsKey = 'brewmate.extraction-records.v1'
const deletedKey = 'brewmate.deleted.v1'
const lockName = 'brewmate:journal-mutation:v1'
const cup = { id: 'mixed-cup', title: 'Mixed client V60', method: 'v60', doseG: 15, waterG: 250,
  tempC: 92, finalG: 220, steps: [{ duration: 30, pourTo: 250 }], startedAt: 1, createdAt: 2, updatedAt: 3, durationS: 150 }
const recipe = { id: 'mixed-recipe', title: 'Mixed recipe', method: 'v60', doseG: 15, waterG: 250, tempC: 92,
  steps: [{ duration: 45, pourTo: 250 }], createdAt: 2, updatedAt: 3 }
const panel = (page: Page) => page.getByRole('region', { name: 'Экстракция' })
const stored = (page: Page, key: string) => page.evaluate(k => JSON.parse(localStorage.getItem(k) ?? 'null'), key)
const switchBuild = async (request: APIRequestContext, version: 'v1' | 'v2') => {
  expect((await request.post('/__e2e/switch', { data: { version } })).ok()).toBe(true)
}
async function seed(context: BrowserContext) {
  await context.addInitScript(({ cup, recipe, logsKey }) => {
    if (location.origin !== 'http://127.0.0.1:4173' || localStorage.getItem('__mixed_seeded')) return
    localStorage.setItem(logsKey, JSON.stringify([cup]))
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify([recipe]))
    localStorage.setItem('brewmate.sync.v1', JSON.stringify({ url: 'https://mixed-client.invalid', anonKey: 'synthetic-key', code: 'BM-TEST-TEST-TEST' }))
    localStorage.setItem('__mixed_seeded', 'yes')
  }, { cup, recipe, logsKey })
}
async function openCup(page: Page) {
  await page.goto('/#/journal/' + cup.id)
  await expect(page.getByRole('heading', { name: cup.title })).toBeVisible()
}
async function saveReading(page: Page) {
  await expect(panel(page)).toBeVisible()
  await panel(page).getByLabel('TDS 1, %', { exact: true }).fill('1,38')
  await panel(page).getByRole('button', { name: 'Сохранить измерение', exact: true }).click()
  await expect(panel(page).getByText('Измерение сохранено на устройстве.', { exact: true })).toBeVisible()
}
async function download(page: Page, path: string) {
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Скачать копию$/ }).click()])
  await file.saveAs(path)
  return JSON.parse(await readFile(path, 'utf8'))
}
async function upload(page: Page, data: unknown) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: /Загрузить из файла/ }).click()])
  await chooser.setFiles({ name: 'mixed.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) })
}
async function sync(page: Page) {
  await page.goto('/#/settings')
  await page.getByRole('button', { name: /Синхронизировать/ }).click()
  await expect(page.getByText(/Готово: данные синхронизированы/)).toBeVisible()
}

test.describe('actual pre-feature and current bundles, same origin', () => {
  test.use({ serviceWorkers: 'block' })
  test('J-05: legacy edit bypasses held lock, sync preserves unknown remote sidecar, legacy export omits it', async ({ page: old, context, request, browser }, testInfo) => {
    await switchBuild(request, 'v1')
    await seed(context)
    await openCup(old)
    await expect(panel(old)).toHaveCount(0)
    await switchBuild(request, 'v2')
    const current = await context.newPage()
    await openCup(current)
    await saveReading(current)
    const observations = await stored(current, recordsKey)
    expect(observations).toHaveLength(1)
    // An actual old UI action, while the actual new lock name is held.
    await current.evaluate(name => new Promise<void>((resolve, reject) => {
      void navigator.locks.request(name, async () => {
        resolve()
        await new Promise<void>(done => window.addEventListener('mixed-release', () => done(), { once: true }))
      }).catch(reject)
    }), lockName)
    try {
      await old.getByPlaceholder('Кисло — помол мельче; горчит — вода холоднее…').fill('legacy edit')
      await expect.poll(async () => (await stored(current, logsKey))[0].notes).toBe('legacy edit')
      expect(await stored(current, recordsKey)).toEqual(observations)
    } finally { await current.evaluate(() => window.dispatchEvent(new Event('mixed-release'))) }
    let remote = { logs: [cup], recipes: [recipe], deleted: {}, extractionRecords: observations, unknownFuture: { retain: true } }
    let updatedAt = '2026-01-01T00:00:00.000Z'
    await context.route('https://mixed-client.invalid/**', async route => {
      const method = route.request().method()
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,PATCH,OPTIONS',
        'access-control-allow-headers': route.request().headers()['access-control-request-headers'] ?? '*' }
      if (method === 'OPTIONS') return route.fulfill({ status: 204, headers })
      if (method === 'GET') return route.fulfill({ json: [{ data: remote, updated_at: updatedAt }], headers })
      if (method === 'PATCH') {
        const body = route.request().postDataJSON()
        remote = body.data
        updatedAt = body.updated_at
        return route.fulfill({ json: [{ id: 'BM-TEST-TEST-TEST' }], headers })
      }
      return route.abort()
    })
    await sync(old)
    expect(remote).toMatchObject({ extractionRecords: observations, unknownFuture: { retain: true }, logs: [expect.objectContaining({ notes: 'legacy edit' })] })
    const oldBackup = await download(old, testInfo.outputPath('legacy-backup.json'))
    expect(oldBackup).not.toHaveProperty('extractionRecords')
    await current.reload()
    await expect(panel(current).getByText('1,38%', { exact: true })).toBeVisible()
    await sync(current)
    expect(remote.extractionRecords).toEqual(observations)
    await upload(current, oldBackup)
    await expect(current.getByText(/Импортировано:/)).toBeVisible()
    expect(await stored(current, recordsKey)).toEqual(observations)
    const newBackup = await download(current, testInfo.outputPath('current-backup.json'))
    expect(Object.keys(newBackup).sort()).toEqual(['app', 'payload', 'version'])
    expect(newBackup).toMatchObject({ app: 'brewmate', version: 2, payload: { extractionRecords: observations } })
    const restored = await browser.newContext({ serviceWorkers: 'block', baseURL: 'http://127.0.0.1:4173' })
    try {
      const clean = await restored.newPage()
      await clean.goto('/#/settings')
      await upload(clean, newBackup)
      await expect(clean.getByText(/Импортировано:/)).toBeVisible()
      expect(await stored(clean, recordsKey)).toEqual(observations)
      await openCup(clean)
      await expect(panel(clean).getByText('1,38%', { exact: true })).toBeVisible()
    } finally { await restored.close() }
  })

  test('J-05: legacy deletion can orphan a measured cup; new client must not resurrect the parent or discard raw observation without witness', async ({ page: old, context, request }) => {
    await switchBuild(request, 'v1')
    await seed(context)
    await openCup(old)
    await switchBuild(request, 'v2')
    const current = await context.newPage()
    await openCup(current)
    await saveReading(current)
    const observations = await stored(current, recordsKey)
    await old.getByRole('button', { name: 'Удалить запись' }).click()
    await expect(old).toHaveURL(/#\/journal$/)
    expect(await stored(current, logsKey)).toEqual([])
    const markers = await stored(current, deletedKey)
    expect(markers[cup.id]).toBeGreaterThanOrEqual(cup.updatedAt)
    expect(await stored(current, recordsKey)).toEqual(observations)
    // Legacy server merge keeps the unknown collection even when its parent is
    // removed. Without a matching parent witness a new client retains raw data.
    let remote = { logs: [cup], recipes: [recipe], deleted: {}, extractionRecords: observations }
    let updatedAt = '2026-01-01T00:00:00.000Z'
    const writes: unknown[] = []
    await context.route('https://mixed-client.invalid/**', async route => {
      const method = route.request().method()
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,PATCH,OPTIONS',
        'access-control-allow-headers': route.request().headers()['access-control-request-headers'] ?? '*' }
      if (method === 'OPTIONS') return route.fulfill({ status: 204, headers })
      if (method === 'GET') return route.fulfill({ json: [{ data: remote, updated_at: updatedAt }], headers })
      if (method === 'PATCH') {
        const body = route.request().postDataJSON()
        remote = body.data
        updatedAt = body.updated_at
        writes.push(remote)
        return route.fulfill({ json: [{ id: 'BM-TEST-TEST-TEST' }], headers })
      }
      return route.abort()
    })
    await sync(old)
    expect(writes).toHaveLength(1)
    expect(remote).toMatchObject({ logs: [], deleted: markers, extractionRecords: observations })
    await current.reload()
    await expect(panel(current)).toHaveCount(0)
    expect(await stored(current, recordsKey)).toEqual(observations)
    await sync(current)
    expect(writes).toHaveLength(2)
    expect(remote).toMatchObject({ logs: [], deleted: markers, extractionRecords: observations })
    expect(await stored(current, logsKey)).toEqual([])
    expect(await stored(current, recordsKey)).toEqual(observations)
  })

  test('J-05: legacy import can replace parent identity; current client refuses attribution and exposes recovery', async ({ page: old, context, request }, testInfo) => {
    await switchBuild(request, 'v1')
    await seed(context)
    await openCup(old)
    await switchBuild(request, 'v2')
    const current = await context.newPage()
    await openCup(current)
    await saveReading(current)
    const observations = await stored(current, recordsKey)
    await old.goto('/#/settings')
    await upload(old, { app: 'brewmate', version: 1, logs: [{ ...cup, createdAt: 200, startedAt: 100, updatedAt: Date.now() + 1000 }] })
    await expect(old.getByText(/Импортировано:/)).toBeVisible()
    expect((await stored(current, logsKey))[0].createdAt).toBe(200)
    await current.reload()
    await expect(panel(current)).toBeVisible()
    await expect(panel(current).getByText('1,38%', { exact: true })).toHaveCount(0)
    expect(await stored(current, recordsKey)).toEqual(observations)
    await current.goto('/#/settings')
    const [recovery] = await Promise.all([
      current.waitForEvent('download'),
      current.getByRole('button', { name: /Скачать копию$/ }).click(),
    ])
    expect(recovery.suggestedFilename()).toMatch(/^brewmate-extraction-recovery-/)
    const path = testInfo.outputPath('legacy-conflict-recovery.json')
    await recovery.saveAs(path)
    expect(await readFile(path, 'utf8')).toBe(await current.evaluate(k => localStorage.getItem(k), recordsKey))
  })
})

test('J-05: actual pre-feature worker defers reload while brewing, then loads current build', async ({ page, context, request }) => {
  await switchBuild(request, 'v1')
  await seed(context)
  await page.goto('/#/brew/' + recipe.id)
  await page.getByRole('button', { name: 'Старт' }).click()
  await expect(page.getByRole('button', { name: 'Пауза' })).toBeVisible()
  await page.evaluate(async () => { await navigator.serviceWorker.ready })
  await switchBuild(request, 'v2')
  await page.evaluate(async () => { await (await navigator.serviceWorker.ready).update() })
  await expect(page.getByText('Обновление ожидает завершения заваривания')).toBeVisible({ timeout: 15000 })
  await page.getByRole('button', { name: 'Пауза' }).click()
  await page.getByRole('button', { name: 'Сброс' }).click()
  await expect(page.getByText('Обновление ожидает завершения заваривания')).toHaveCount(0)
  await openCup(page)
  await expect(panel(page)).toBeVisible()
})
