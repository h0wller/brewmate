import { afterEach, describe, expect, it } from 'vitest'
import {
  exportVisionBench, importVisionBench, saveVisionBenchRecord, saveVisionBenchRecords,
} from './visionBenchStore'
import type { VisionBenchRecord } from './visionBenchStore'

const originalIndexedDB = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB')

function installFakeIndexedDB(options: { failPutAt?: number; abortOnCommit?: boolean } = {}) {
  const records = new Map<string, VisionBenchRecord>()
  let transactionCount = 0
  let putCount = 0
  let abortCount = 0

  const db = {
    transaction: () => {
      transactionCount += 1
      const pending: VisionBenchRecord[] = []
      let aborted = false
      const tx: {
        error: Error | null
        oncomplete: ((event: Event) => void) | null
        onerror: ((event: Event) => void) | null
        onabort: ((event: Event) => void) | null
        objectStore: () => { put: (record: VisionBenchRecord) => void }
        abort: () => void
      } = {
        error: null,
        oncomplete: null,
        onerror: null,
        onabort: null,
        objectStore: () => ({
          put: record => {
            putCount += 1
            if (putCount === options.failPutAt) throw new Error('DataCloneError')
            pending.push(record)
          },
        }),
        abort: () => { aborted = true; abortCount += 1 },
      }

      queueMicrotask(() => {
        if (aborted) {
          tx.error = new Error('Transaction aborted')
          tx.onabort?.(new Event('abort'))
          return
        }
        if (options.abortOnCommit) {
          tx.error = new Error('QuotaExceededError')
          tx.onerror?.(new Event('error'))
          tx.onabort?.(new Event('abort'))
          return
        }
        for (const record of pending) records.set(record.id, record)
        tx.oncomplete?.(new Event('complete'))
      })
      return tx
    },
    close() {},
  }

  const factory = {
    open: () => {
      const request: {
        result: typeof db
        error: Error | null
        onupgradeneeded: ((event: Event) => void) | null
        onsuccess: ((event: Event) => void) | null
        onerror: ((event: Event) => void) | null
      } = {
        result: db,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      }
      queueMicrotask(() => request.onsuccess?.(new Event('success')))
      return request
    },
  }

  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    value: factory as unknown as IDBFactory,
  })

  return {
    records,
    transactionCount: () => transactionCount,
    putCount: () => putCount,
    abortCount: () => abortCount,
  }
}

afterEach(() => {
  if (originalIndexedDB) Object.defineProperty(globalThis, 'indexedDB', originalIndexedDB)
  else Reflect.deleteProperty(globalThis, 'indexedDB')
})

const sample = (): VisionBenchRecord => ({
  id: 'sample-1', createdAt: 100, updatedAt: 200,
  roaster: 'Friday', coffeeName: 'Kenya Kirinyaga',
  country: 'Kenya', region: 'Kirinyaga', process: 'washed',
  variety: 'SL28', altitude: '1800–2000 m', roastDate: '2026-10-01',
  roastLevel: 'light', verified: true, source: 'label', notes: 'Сверено с пачкой',
  photos: [{ id: 'photo-1', name: 'front.jpg', type: 'image/jpeg', blob: new Blob([Uint8Array.from([1, 2, 3])], { type: 'image/jpeg' }) }],
})

describe('vision benchmark export/import', () => {
  it('сохраняет эталонные поля и фото при цикле экспорт → импорт', async () => {
    const json = await exportVisionBench([sample()])
    const file = new File([json], 'dataset.json', { type: 'application/json' })
    const imported = await importVisionBench(file)
    expect(imported).toHaveLength(1)
    expect(imported[0]).toMatchObject({
      id: 'sample-1', coffeeName: 'Kenya Kirinyaga', country: 'Kenya',
      process: 'washed', verified: true, source: 'label',
    })
    expect(imported[0].photos[0].name).toBe('front.jpg')
    expect(imported[0].photos[0].blob.type).toBe('image/jpeg')
    expect(Array.from(new Uint8Array(await imported[0].photos[0].blob.arrayBuffer()))).toEqual([1, 2, 3])
  })

  it('отклоняет JSON, который не является экспортом тестового набора', async () => {
    const file = new File(['{}'], 'bad.json', { type: 'application/json' })
    await expect(importVisionBench(file)).rejects.toThrow('Это не файл экспорта BrewMate AI Test')
  })

  it('отклоняет фотографии без поддерживаемого data URL', async () => {
    const json = JSON.stringify({
      format: 'brewmate-vision-bench', version: 1, records: [{
        id: 'sample-2', coffeeName: 'Test',
        photos: [{ id: 'p1', name: 'broken.jpg', dataUrl: 'file:///private/photo.jpg' }],
      }],
    })
    const file = new File([json], 'bad-photo.json', { type: 'application/json' })
    await expect(importVisionBench(file)).rejects.toThrow('Фото в JSON должно быть изображением')
  })
})

describe('атомарное сохранение эталонного набора', () => {
  it('фиксирует весь набор одной readwrite-транзакцией', async () => {
    const db = installFakeIndexedDB()
    const first = sample()
    const second = { ...sample(), id: 'sample-2', coffeeName: 'Ethiopia Guji' }

    await saveVisionBenchRecords([first, second])

    expect(db.transactionCount()).toBe(1)
    expect(db.putCount()).toBe(2)
    expect([...db.records.keys()].sort()).toEqual(['sample-1', 'sample-2'])
  })

  it('отклоняет batch и не фиксирует ранние puts при синхронной ошибке очереди', async () => {
    const db = installFakeIndexedDB({ failPutAt: 2 })
    const first = sample()
    const second = { ...sample(), id: 'sample-2' }

    await expect(saveVisionBenchRecords([first, second])).rejects.toThrow('DataCloneError')

    expect(db.transactionCount()).toBe(1)
    expect(db.abortCount()).toBe(1)
    expect(db.records.size).toBe(0)
  })

  it('отклоняет batch при асинхронном abort транзакции без частичного commit', async () => {
    const db = installFakeIndexedDB({ abortOnCommit: true })
    const first = sample()
    const second = { ...sample(), id: 'sample-2' }

    await expect(saveVisionBenchRecords([first, second])).rejects.toThrow('QuotaExceededError')

    expect(db.transactionCount()).toBe(1)
    expect(db.records.size).toBe(0)
  })

  it('сохраняет одну запись через тот же batch contract', async () => {
    const db = installFakeIndexedDB()

    await saveVisionBenchRecord(sample())

    expect(db.transactionCount()).toBe(1)
    expect(db.records.has('sample-1')).toBe(true)
  })
})
