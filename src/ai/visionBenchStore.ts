export type VisionBenchPhoto = {
  id: string
  name: string
  type: string
  blob: Blob
}

export type VisionBenchRun = {
  providerId: string
  model: string
  photoId: string
  ranAt: number
  result?: unknown
  error?: string
}

export type VisionBenchRecord = {
  id: string
  createdAt: number
  updatedAt: number
  roaster: string
  coffeeName: string
  country: string
  region: string
  process: string
  variety: string
  altitude: string
  roastDate: string
  roastLevel: string
  verified: boolean
  source: string
  notes: string
  photos: VisionBenchPhoto[]
  benchmarkRuns?: VisionBenchRun[]
}

const DB_NAME = 'brewmate-vision-bench'
const STORE_NAME = 'samples'
const MAX_IMPORT_BYTES = 100 * 1024 * 1024

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('В этом браузере недоступно локальное хранилище фотографий.'))
      return
    }
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME, { keyPath: 'id' })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Не удалось открыть хранилище тестовых фото.'))
  })
}

export async function listVisionBenchRecords(): Promise<VisionBenchRecord[]> {
  const db = await openDb()
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).getAll()
      request.onsuccess = () => resolve((request.result as VisionBenchRecord[]).sort((a, b) => b.updatedAt - a.updatedAt))
      request.onerror = () => reject(request.error ?? new Error('Не удалось прочитать тестовые данные.'))
    })
  } finally {
    db.close()
  }
}

/**
 * Persist a reference-set batch atomically. IndexedDB commits or aborts the
 * entire readwrite transaction; resolving only on oncomplete avoids claiming
 * success while requests are merely queued.
 */
export async function saveVisionBenchRecords(records: VisionBenchRecord[]): Promise<void> {
  if (!records.length) return

  const db = await openDb()
  try {
    await new Promise<void>((resolve, reject) => {
      let tx: IDBTransaction | undefined
      try {
        tx = db.transaction(STORE_NAME, 'readwrite')
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx?.error ?? new Error('Не удалось сохранить тестовый набор.'))
        tx.onabort = () => reject(tx?.error ?? new Error('Сохранение тестового набора отменено.'))

        const store = tx.objectStore(STORE_NAME)
        for (const record of records) store.put(record)
      } catch (error) {
        /* A synchronous DataCloneError/transaction error must not commit earlier queued puts. */
        try { tx?.abort() } catch { /* the transaction may already be inactive or aborted */ }
        reject(error instanceof Error ? error : new Error('Не удалось поставить записи в транзакцию.'))
      }
    })
  } finally {
    db.close()
  }
}

/** Backward-compatible single-record API backed by the same transaction contract. */
export function saveVisionBenchRecord(record: VisionBenchRecord): Promise<void> {
  return saveVisionBenchRecords([record])
}

export async function deleteVisionBenchRecord(id: string): Promise<void> {
  const db = await openDb()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      tx.objectStore(STORE_NAME).delete(id)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error ?? new Error('Не удалось удалить тестовую запись.'))
      tx.onabort = () => reject(tx.error ?? new Error('Удаление тестовой записи отменено.'))
    })
  } finally {
    db.close()
  }
}

export async function blobToDataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return `data:${blob.type || 'application/octet-stream'};base64,${btoa(binary)}`
}

function dataUrlToBlob(value: unknown): Blob {
  if (typeof value !== 'string') throw new Error('В JSON есть фото без данных.')
  const match = value.match(/^data:(image\/(?:jpeg|png|webp|heic|heif));base64,([A-Za-z0-9+/]+=*)$/i)
  if (!match) throw new Error('Фото в JSON должно быть изображением JPEG, PNG, WebP, HEIC или HEIF.')
  const binary = atob(match[2])
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new Blob([bytes], { type: match[1].toLowerCase() })
}

export async function exportVisionBench(records: VisionBenchRecord[]): Promise<string> {
  const exported = await Promise.all(records.map(async record => ({
    ...record,
    photos: await Promise.all(record.photos.map(async photo => ({
      id: photo.id,
      name: photo.name,
      type: photo.type,
      dataUrl: await blobToDataUrl(photo.blob),
    }))),
  })))
  return JSON.stringify({ format: 'brewmate-vision-bench', version: 1, exportedAt: new Date().toISOString(), records: exported }, null, 2)
}

export async function importVisionBench(file: File): Promise<VisionBenchRecord[]> {
  if (file.size > MAX_IMPORT_BYTES) throw new Error('Файл импорта больше 100 МБ.')
  const parsed: unknown = JSON.parse(await file.text())
  if (!parsed || typeof parsed !== 'object') throw new Error('Некорректный JSON.')
  const root = parsed as Record<string, unknown>
  if (root.format !== 'brewmate-vision-bench' || root.version !== 1 || !Array.isArray(root.records)) {
    throw new Error('Это не файл экспорта BrewMate AI Test версии 1.')
  }
  const records: VisionBenchRecord[] = []
  for (const raw of root.records) {
    if (!raw || typeof raw !== 'object') throw new Error('В файле есть некорректная запись.')
    const r = raw as Record<string, unknown>
    if (typeof r.id !== 'string' || typeof r.coffeeName !== 'string' || !Array.isArray(r.photos)) {
      throw new Error('В файле есть запись без ID, названия кофе или фотографий.')
    }
    const photos: VisionBenchPhoto[] = r.photos.map((p: unknown) => {
      if (!p || typeof p !== 'object') throw new Error('Некорректная фотография в файле.')
      const photo = p as Record<string, unknown>
      if (typeof photo.id !== 'string' || typeof photo.name !== 'string') throw new Error('У фотографии нет ID или имени.')
      const blob = dataUrlToBlob(photo.dataUrl)
      return { id: photo.id, name: photo.name, type: blob.type, blob }
    })
    if (!photos.length) throw new Error('Каждая тестовая запись должна содержать хотя бы одно фото.')
    records.push({
      id: r.id,
      createdAt: typeof r.createdAt === 'number' ? r.createdAt : Date.now(),
      updatedAt: Date.now(),
      roaster: typeof r.roaster === 'string' ? r.roaster : '',
      coffeeName: r.coffeeName,
      country: typeof r.country === 'string' ? r.country : '',
      region: typeof r.region === 'string' ? r.region : '',
      process: typeof r.process === 'string' ? r.process : '',
      variety: typeof r.variety === 'string' ? r.variety : '',
      altitude: typeof r.altitude === 'string' ? r.altitude : '',
      roastDate: typeof r.roastDate === 'string' ? r.roastDate : '',
      roastLevel: typeof r.roastLevel === 'string' ? r.roastLevel : '',
      verified: r.verified === true,
      source: typeof r.source === 'string' ? r.source : '',
      notes: typeof r.notes === 'string' ? r.notes : '',
      photos,
      ...(Array.isArray(r.benchmarkRuns) ? { benchmarkRuns: r.benchmarkRuns.filter((run): run is VisionBenchRun => !!run && typeof run === 'object' && typeof (run as Record<string, unknown>).providerId === 'string' && typeof (run as Record<string, unknown>).model === 'string' && typeof (run as Record<string, unknown>).photoId === 'string' && typeof (run as Record<string, unknown>).ranAt === 'number') } : {}),
    })
  }
  return records
}

/** Atomically add this run to the current sample without replaying a stale row. */
export async function saveVisionBenchRun(record: VisionBenchRecord, run: VisionBenchRun): Promise<void> {
  const db = await openDb()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      const store = tx.objectStore(STORE_NAME)
      const request = store.get(record.id)
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error ?? new Error('Образец изменился. Открой его заново.'))
      tx.onerror = () => reject(tx.error ?? new Error('Не удалось сохранить результат.'))
      request.onsuccess = () => {
        const current = request.result as VisionBenchRecord | undefined
        if (!current || current.updatedAt !== record.updatedAt || !current.photos.some(photo => photo.id === run.photoId)) {
          tx.abort()
          return
        }
        try {
          const prior = (current.benchmarkRuns ?? []).filter(item =>
            item.providerId !== run.providerId || item.photoId !== run.photoId)
          store.put({ ...current, updatedAt: Math.max(Date.now(), current.updatedAt + 1), benchmarkRuns: [...prior, run] })
        } catch { tx.abort() }
      }
    })
  } finally { db.close() }
}
