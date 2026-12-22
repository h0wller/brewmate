import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

const dbName = 'brewmate-vision-bench'
const storeName = 'samples'
const pngDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

type ImportRecord = {
  id: string
  coffeeName: string
  photos: { id: string; name: string; dataUrl: string }[]
  [key: string]: unknown
}

function exportedDataset(records: ImportRecord[]) {
  return {
    format: 'brewmate-vision-bench',
    version: 1,
    exportedAt: new Date().toISOString(),
    records,
  }
}

function importedRecord(id: string, coffeeName: string): ImportRecord {
  return {
    id,
    createdAt: 1,
    updatedAt: 1,
    roaster: 'Test Roaster',
    coffeeName,
    country: 'Ethiopia',
    region: 'Guji',
    process: 'washed',
    variety: '74110',
    altitude: '1900 m',
    roastDate: '2026-11-20',
    roastLevel: 'light',
    verified: true,
    source: 'label',
    notes: 'Browser E2E import fixture',
    photos: [{ id: `photo-${id}`, name: `${id}.png`, dataUrl: pngDataUrl }],
  }
}

async function installSecondPutFailure(page: Page) {
  await page.addInitScript(() => {
    const target = window as Window & {
      __brewmateFailVisionBenchPutAt?: number
      __brewmateVisionBenchPutCount?: number
    }
    const originalPut = IDBObjectStore.prototype.put
    target.__brewmateFailVisionBenchPutAt = 0
    target.__brewmateVisionBenchPutCount = 0

    IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
      if (this.name === 'samples' && target.__brewmateFailVisionBenchPutAt) {
        target.__brewmateVisionBenchPutCount = (target.__brewmateVisionBenchPutCount ?? 0) + 1
        if (target.__brewmateVisionBenchPutCount === target.__brewmateFailVisionBenchPutAt) {
          throw new DOMException('Injected DataCloneError on second put', 'DataCloneError')
        }
      }
      return originalPut.call(this, value, key)
    }
  })
}

async function seedExistingRecord(page: Page) {
  await page.goto('/')
  await page.evaluate(async () => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('brewmate-vision-bench', 1)
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains('samples')) {
          request.result.createObjectStore('samples', { keyPath: 'id' })
        }
      }
      request.onerror = () => reject(request.error ?? new Error('Failed to open test database'))
      request.onsuccess = () => {
        const db = request.result
        const tx = db.transaction('samples', 'readwrite')
        tx.objectStore('samples').put({
          id: 'existing-baseline',
          createdAt: 100,
          updatedAt: 200,
          roaster: 'Existing Roaster',
          coffeeName: 'Existing baseline coffee',
          country: 'Kenya',
          region: 'Kirinyaga',
          process: 'washed',
          variety: 'SL28',
          altitude: '1800 m',
          roastDate: '2026-10-01',
          roastLevel: 'light',
          verified: true,
          source: 'label',
          notes: 'Must survive a failed batch import',
          photos: [{
            id: 'existing-photo',
            name: 'existing.png',
            type: 'image/png',
            blob: new Blob([Uint8Array.from([1, 2, 3])], { type: 'image/png' }),
          }],
        })
        tx.oncomplete = () => { db.close(); resolve() }
        tx.onerror = () => { db.close(); reject(tx.error ?? new Error('Failed to seed baseline record')) }
        tx.onabort = () => { db.close(); reject(tx.error ?? new Error('Baseline seed aborted')) }
      }
    })
  })
  await page.goto('/#/bench')
  await expect(page.getByRole('heading', { name: 'AI Test Bench' })).toBeVisible()
  await expect(page.locator('.benchRecord h3')).toHaveText(['Existing baseline coffee'])
}

async function expectRecordNamesUnordered(page: Page, expectedNames: string[]) {
  await expect.poll(async () => (
    await page.locator('.benchRecord h3').allTextContents()
  ).sort()).toEqual([...expectedNames].sort())
}

async function chooseImport(page: Page, records: ImportRecord[]) {
  const json = JSON.stringify(exportedDataset(records))
  await page.locator('.benchImport input[type="file"]').setInputFiles({
    name: 'vision-bench-import.json',
    mimeType: 'application/json',
    buffer: Buffer.from(json, 'utf8'),
  })
}

test('failed second IndexedDB put leaves the entire existing benchmark unchanged after reload', async ({ page }) => {
  await installSecondPutFailure(page)
  await seedExistingRecord(page)

  await page.evaluate(() => {
    const target = window as Window & {
      __brewmateFailVisionBenchPutAt?: number
      __brewmateVisionBenchPutCount?: number
    }
    target.__brewmateFailVisionBenchPutAt = 2
    target.__brewmateVisionBenchPutCount = 0
  })

  await chooseImport(page, [
    importedRecord('new-import-1', 'Imported coffee one'),
    importedRecord('new-import-2', 'Imported coffee two'),
  ])

  await expect(page.getByRole('alert')).toContainText('Injected DataCloneError on second put')
  await expect(page.locator('.benchRecord h3')).toHaveText(['Existing baseline coffee'])
  expect(await page.evaluate(() => (window as Window & { __brewmateVisionBenchPutCount?: number }).__brewmateVisionBenchPutCount)).toBe(2)

  await page.evaluate(() => {
    ;(window as Window & { __brewmateFailVisionBenchPutAt?: number }).__brewmateFailVisionBenchPutAt = 0
  })
  await page.reload()

  await expect(page.locator('.benchRecord h3')).toHaveText(['Existing baseline coffee'])
  expect(await page.evaluate(async () => {
    return await new Promise<string[]>((resolve, reject) => {
      const request = indexedDB.open('brewmate-vision-bench', 1)
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const db = request.result
        const read = db.transaction('samples', 'readonly').objectStore('samples').getAllKeys()
        read.onsuccess = () => { db.close(); resolve((read.result as string[]).sort()) }
        read.onerror = () => { db.close(); reject(read.error) }
      }
    })
  })).toEqual(['existing-baseline'])
})

test('successful import commits every record and they remain available after reload', async ({ page }) => {
  await seedExistingRecord(page)

  await page.evaluate(() => {
    let now = Date.now()
    Date.now = () => ++now
  })

  await chooseImport(page, [
    importedRecord('new-import-1', 'Imported coffee one'),
    importedRecord('new-import-2', 'Imported coffee two'),
  ])

  await expect(page.getByRole('status')).toContainText('Импортировано записей: 2')
  await expectRecordNamesUnordered(page, [
    'Imported coffee one',
    'Imported coffee two',
    'Existing baseline coffee',
  ])

  await page.reload()
  await expectRecordNamesUnordered(page, [
    'Imported coffee one',
    'Imported coffee two',
    'Existing baseline coffee',
  ])
})

const benchChunk = /\/assets\/VisionBench-[^/]+\.js$/

test('loads Bench only on demand and isolates a failed chunk from other routes', async ({ browser, baseURL }) => {
  const origin = new URL(baseURL!).origin
  const context = await browser.newContext({ baseURL, serviceWorkers: 'block' })
  try {
    const page = await context.newPage()
    const requested: string[] = []
    page.on('request', request => requested.push(new URL(request.url()).pathname))
    await context.route('**/*', route => {
      const url = new URL(route.request().url())
      return url.origin === origin && !url.pathname.startsWith('/api/') ? route.continue() : route.abort()
    })
    await page.goto('/#/')
    await expect(page.getByRole('heading', { name: 'Сегодня', exact: true })).toBeVisible()
    expect(requested.some(path => benchChunk.test(path))).toBe(false)
    await page.getByRole('navigation', { name: 'Основная навигация' }).getByRole('button', { name: 'Лаборатория', exact: true }).click()
    await page.getByRole('button', { name: 'AI-тест', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'AI Test Bench', exact: true })).toBeVisible()
    expect(requested.some(path => benchChunk.test(path))).toBe(true)
  } finally { await context.close() }

  const broken = await browser.newContext({ baseURL, serviceWorkers: 'block' })
  try {
    let blocked = 0
    await broken.route('**/*', route => {
      const url = new URL(route.request().url())
      if (benchChunk.test(url.pathname)) { blocked++; return route.abort() }
      return url.origin === origin && !url.pathname.startsWith('/api/') ? route.continue() : route.abort()
    })
    const page = await broken.newPage()
    await page.goto('/#/')
    await page.getByRole('navigation', { name: 'Основная навигация' }).getByRole('button', { name: 'Лаборатория', exact: true }).click()
    await page.getByRole('button', { name: 'AI-тест', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Не удалось открыть AI Test Bench', exact: true })).toBeVisible()
    expect(blocked).toBeGreaterThan(0)
    await page.getByRole('button', { name: 'Вернуться в лабораторию', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Лаборатория', exact: true })).toBeVisible()
    await page.getByRole('navigation', { name: 'Основная навигация' }).getByRole('button', { name: 'Сегодня', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Сегодня', exact: true })).toBeVisible()
  } finally { await broken.close() }
})

test('first Bench visit works offline after service worker installation', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, serviceWorkers: 'allow', viewport: { width: 390, height: 844 } })
  try {
    const page = await context.newPage()
    await page.goto('/#/')
    await expect(page.getByRole('heading', { name: 'Сегодня', exact: true })).toBeVisible()
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
    await context.setOffline(true)
    const response = await page.reload()
    expect(response?.fromServiceWorker()).toBe(true)
    expect(await page.evaluate(() => navigator.onLine)).toBe(false)
    const notice = page.getByRole('button', { name: 'Понятно', exact: true })
    if (await notice.isVisible()) await notice.click()
    await page.getByRole('navigation', { name: 'Основная навигация' }).getByRole('button', { name: 'Лаборатория', exact: true }).click()
    await page.getByRole('button', { name: 'AI-тест', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'AI Test Bench', exact: true })).toBeVisible()
  } finally { await context.close() }
})

test('bench runs real local OCR without transmitting a photo and preserves three outcomes', async ({ context, page, baseURL }) => {
  test.setTimeout(60_000)
  const origin = new URL(baseURL!).origin
  const outbound: string[] = []
  await context.route('**/*', route => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin !== origin || req.method() !== 'GET') {
      outbound.push(req.url())
      return route.abort()
    }
    if (url.pathname === '/api/vision') return route.fulfill({ json: { providers: [] } })
    return route.continue()
  })
  await page.setViewportSize({ width: 320, height: 740 })
  await page.goto('/#/bench')
  const dataUrl = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 1000
    canvas.height = 500
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.fillStyle = '#121212'
    ctx.font = '44px sans-serif'
    const lines = ['Coffee name: Rwanda Kivu', 'Country: Rwanda', 'Variety: Bourbon', 'Process: washed']
    lines.forEach((text, i) => ctx.fillText(text, 40, 90 + 75 * i))
    return canvas.toDataURL('image/png')
  })
  const fixture = {
    ...importedRecord('local-label', 'Rwanda Kivu'),
    country: 'Rwanda', region: '', variety: 'Gesha', altitude: '1850 m',
    photos: [{ id: 'local-label-photo', name: 'local.png', dataUrl }],
  }
  await chooseImport(page, [fixture])
  const record = page.locator('.benchRecord').filter({ has: page.getByRole('heading', { name: 'Rwanda Kivu' }) })
  await record.getByRole('button', { name: 'Проверить локально' }).click()
  await expect(record.getByText('Совпало: 3 · Пусто: 1 · Отличается: 1', { exact: true })).toBeVisible({ timeout: 50_000 })
  await record.getByText('Поля локального OCR', { exact: true }).click()
  await expect(record.getByText('Разновидность · Отличается', { exact: true })).toBeVisible()
  expect(outbound).toEqual([])
  await page.reload()
  await expect(record.getByText('Совпало: 3 · Пусто: 1 · Отличается: 1', { exact: true })).toBeVisible()
  expect(outbound).toEqual([])
})
