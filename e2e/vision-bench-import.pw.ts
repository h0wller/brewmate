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
