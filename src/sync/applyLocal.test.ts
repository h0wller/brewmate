import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyLocalData, mergeLocalBackup, readLocalSyncData } from './applyLocal'
import { emptyData } from './merge'
import { syncWithStore } from './sync'
import { appendExtractionRecord, assertLocalJournalWritable, canRepeatStoredPlan, deleteJournalEntry, loadExtractionRecords, loadLogs, mutateStoredRecipe, prependRepeatedRecipe, readStoredExtractionSnapshot, saveDeleted, saveJournalChange, saveLogs, stageExtractionRecords } from '../storage'
import { repeatPlanFromLog } from '../brewlog/repeatPlan'
import type { BrewLog, Recipe } from '../types'
import { prepareLocalBackupDownload } from '../backup'
import { emptyProfile } from '../grinders/profile'
import { DIAL_IN_PROFILES_KEY } from '../beans/dialInProfile'
import type { ExtractionRecord } from '../extraction/records'

const store: Record<string, string> = {}

function fakeStorage(failOn?: string, readError = false) {
  return {
    getItem(k: string) {
      if (readError) throw new Error('SecurityError')
      return store[k] ?? null
    },
    setItem(k: string, v: string) {
      if (k === failOn) throw new Error('QuotaExceededError')
      store[k] = v
    },
  } as unknown as Storage
}

afterEach(() => {
  for (const k of Object.keys(store)) delete store[k]
  delete (globalThis as unknown as { localStorage?: Storage }).localStorage
})

describe('локальная запись импортированных данных', () => {
  it('все ключи записаны — ошибок нет', () => {
    ;(globalThis as unknown as { localStorage: Storage }).localStorage = fakeStorage()
    expect(applyLocalData(emptyData())).toEqual([])
    expect(Object.keys(store)).toContain('brewmate.recipes.v1')
    expect(Object.keys(store)).toContain(DIAL_IN_PROFILES_KEY)
  })

  it('сбой одного ключа: остальные записаны, упавший назван', () => {
    ;(globalThis as unknown as { localStorage: Storage }).localStorage = fakeStorage(DIAL_IN_PROFILES_KEY)
    expect(applyLocalData(emptyData())).toEqual(['dial-in профили'])
    expect(Object.keys(store)).toContain('brewmate.recipes.v1')
    expect(Object.keys(store)).not.toContain(DIAL_IN_PROFILES_KEY)
  })
})

describe('persisted extraction sidecar', () => {
  const key = 'brewmate.extraction-records.v1'
  const journal = 'brewmate.logs.v1'
  const markers = 'brewmate.deleted.v1'
  const log: BrewLog = {
    id: 'cup', title: 'V60', method: 'v60', doseG: 15, waterG: 250, tempC: 92,
    steps: [{ duration: 30, pourTo: 250 }], startedAt: 1, durationS: 120, createdAt: 1, updatedAt: 10,
  }
  const first: ExtractionRecord = { version: 1, id: 'first', logId: log.id, cupAnchor: { createdAt: log.createdAt, startedAt: log.startedAt }, measurement: { version: 9, opaque: [3] } }
  const second = { ...first, id: 'second' }
  const manual = { ...second, measurement: {
    version: 1, readings: [{ tdsPercent: 1.38, source: 'manual', instrument: 'difluid-r2', recordedAtMs: 15 }],
    selectedReadingIndex: 0,
  } }
  const data = (extractionRecords: ExtractionRecord[] = [first]) => ({ ...emptyData(), logs: [log], extractionRecords })
  const install = (failOn?: string) => {
    globalThis.localStorage = fakeStorage(failOn)
    store[journal] = JSON.stringify([log])
    store[key] = JSON.stringify([first])
  }

  it('unions measurements appended after a stale apply snapshot, retaining opaque JSON', () => {
    install()
    expect(applyLocalData(data([second]))).toEqual([])
    expect(JSON.parse(store[key])).toEqual([first, second])
    expect(applyLocalData({ ...emptyData(), logs: [log] })).toEqual([])
    expect(JSON.parse(store[key])).toEqual([first, second])
  })

  it('does not replace conflicting or malformed stored data even partially', () => {
    install()
    const before = { ...store }
    expect(() => applyLocalData(data([{ ...first, measurement: null }]))).toThrow(/измерен/)
    expect(store).toEqual(before)
    store[key] = ' { "version":9,"payload":[12] } '
    expect(() => applyLocalData(data())).toThrow(/измерен/)
    expect(store).toEqual({ ...before, [key]: ' { "version":9,"payload":[12] } ' })
    const recovery = prepareLocalBackupDownload(data(), emptyProfile())
    expect(recovery.recovery).toBe(true)
    expect(recovery.text).toBe(store[key])
  })

  it('exports the freshly persisted sidecar without trusting optimistic tombstones', () => {
    install()
    const backup = prepareLocalBackupDownload({ ...emptyData(), deleted: { cup: 40 } }, emptyProfile())
    expect(JSON.parse(backup.text)).toMatchObject({ app: 'brewmate', version: 2, payload: { extractionRecords: [first], deleted: {} } })
  })

  it.each([journal, markers])('retains observations if writing %s fails, then prunes on retry', failOn => {
    install(failOn)
    const deletion = { ...emptyData(), deleted: { cup: 20 } }
    expect(applyLocalData(deletion).length).toBeGreaterThan(0)
    expect(JSON.parse(store[key])).toEqual([first])
    expect(JSON.parse(store[journal])).toEqual([log])
    globalThis.localStorage = fakeStorage()
    expect(applyLocalData(deletion)).toEqual([])
    expect(JSON.parse(store[key])).toEqual([])
    expect(JSON.parse(store[journal])).toEqual([])
    expect(JSON.parse(store[markers])).toEqual({ cup: 20 })
    expect(applyLocalData(data())).toEqual([])
    expect(JSON.parse(store[key])).toEqual([])
    expect(JSON.parse(store[journal])).toEqual([])
  })

  it('prunes on local deletion only after both journal and marker writes succeeded', () => {
    install(journal)
    expect(deleteJournalEntry(loadLogs(), log.id, 20).status).toBe('marker_only')
    expect(JSON.parse(store[key])).toEqual([first])
    globalThis.localStorage = fakeStorage()
    expect(deleteJournalEntry(loadLogs(), log.id, 20).status).toBe('deleted')
    expect(JSON.parse(store[key])).toEqual([])
  })

  it('retains failed cleanup as raw orphan without a parent witness, and never uploads it anew', async () => {
    install(key)
    expect(deleteJournalEntry(loadLogs(), log.id, 20)).toMatchObject({ status: 'deleted', extractionCleanupPending: true })
    expect(JSON.parse(store[journal])).toEqual([])
    expect(JSON.parse(store[markers])).toEqual({ cup: 20 })
    expect(JSON.parse(store[key])).toEqual([first])
    globalThis.localStorage = fakeStorage()
    expect(applyLocalData(emptyData())).toEqual([])
    expect(JSON.parse(store[key])).toEqual([first])
    const insert = vi.fn(async (_row: unknown) => ({ inserted: true }))
    const outgoing = await syncWithStore('synthetic', readLocalSyncData(emptyData()), {
      read: async () => null, insert, update: vi.fn(),
    })
    expect(outgoing.extractionRecords).toEqual([])
    expect(insert.mock.calls[0][0]).toMatchObject({ data: { extractionRecords: [], deleted: { cup: 20 } } })
    expect(JSON.parse(store[key])).toEqual([first])
  })

  it('stages imported observations without deleting them if an imported marker fails', () => {
    install(markers)
    const incoming = { ...data([second]), deleted: { cup: 20 } }
    const merged = mergeLocalBackup(emptyData(), incoming)
    expect(merged.logs).toEqual([])
    expect(applyLocalData(merged)).toContain('метки удалений')
    expect(JSON.parse(store[key])).toEqual([first, second])
    expect(JSON.parse(store[journal])).toEqual([log])
  })

  it('uses the latest persisted journal, observations and markers after a delayed sync read', async () => {
    install()
    const stale = { ...emptyData(), deleted: { cup: 50 } }
    const update = vi.fn(async (_write: unknown) => ({ updated: true }))
    const merged = await syncWithStore('synthetic', () => readLocalSyncData(stale), {
      read: async () => {
        expect(appendExtractionRecord(log, manual)).toEqual({ records: [first, manual] })
        store[journal] = JSON.stringify([{ ...log, notes: 'newer local note', updatedAt: 30 }])
        return { data: data(), updatedAt: '2026-01-01T00:00:00Z' }
      },
      insert: vi.fn(),
      update,
    })
    expect(update.mock.calls[0][0]).toMatchObject({
      data: { extractionRecords: [first, manual], logs: [{ notes: 'newer local note' }], deleted: {} },
    })
    // A second tab appends after the sync captured its outgoing snapshot.
    const late = { ...manual, id: 'late' }
    expect(appendExtractionRecord(log, late)).toHaveProperty('records')
    expect(applyLocalData(merged)).toEqual([])
    expect(JSON.parse(store[key])).toEqual([first, manual, late])
  })

  it('does not acknowledge failed writes, and retries an immutable ID safely', () => {
    install(key)
    expect(appendExtractionRecord(log, manual)).toHaveProperty('error')
    expect(JSON.parse(store[key])).toEqual([first])
    globalThis.localStorage = fakeStorage()
    expect(appendExtractionRecord(log, manual)).toEqual({ records: [first, manual] })
    globalThis.localStorage = fakeStorage(key)
    expect(appendExtractionRecord(log, manual)).toEqual({ records: [first, manual] })
    expect(appendExtractionRecord(log, { ...manual, measurement: { ...manual.measurement, selectedReadingIndex: 1 } })).toHaveProperty('error')
    const different = { ...manual, measurement: { ...manual.measurement, metadata: 'different' } }
    expect(appendExtractionRecord(log, different)).toHaveProperty('error')
    expect(JSON.parse(store[key])).toEqual([first, manual])
    expect(JSON.parse(store[journal])).toEqual([log])
  })

  it('rejects absent, duplicate, replaced and pending-deletion cups and malformed sidecar bytes', () => {
    install()
    for (const logs of [[], [log, log], [{ ...log, createdAt: 2 }], [{ ...log, startedAt: 2 }]]) {
      store[journal] = JSON.stringify(logs)
      expect(appendExtractionRecord(log, manual)).toHaveProperty('error')
    }
    store[journal] = JSON.stringify([log])
    store[markers] = '{"cup":20}'
    expect(appendExtractionRecord(log, manual)).toHaveProperty('error')
    store[markers] = '{broken'
    expect(appendExtractionRecord(log, manual)).toHaveProperty('error')
    expect(JSON.parse(store[key])).toEqual([first])
    store[markers] = '{"cup":5}'
    store[key] = '{broken'
    expect(appendExtractionRecord(log, manual)).toHaveProperty('error')
    expect(store[key]).toBe('{broken')
  })

  it('requires an immutable matching parent anchor and distinct observation ID at append (A-02/A-04)', () => {
    install()
    const anchor = { createdAt: log.createdAt, startedAt: log.startedAt }
    const before = { ...store }
    const { cupAnchor: _ignored, ...legacy } = manual
    expect(appendExtractionRecord(log, legacy)).toHaveProperty('error')
    expect(appendExtractionRecord(log, { ...manual, cupAnchor: { ...anchor, startedAt: 21 } } as ExtractionRecord)).toHaveProperty('error')
    expect(appendExtractionRecord(log, { ...manual, id: log.id, cupAnchor: anchor } as ExtractionRecord)).toHaveProperty('error')
    expect(store).toEqual(before)
    const anchored = { ...manual, cupAnchor: anchor }
    expect(appendExtractionRecord(log, anchored)).toHaveProperty('records')
    expect(JSON.parse(store[key])).toContainEqual(anchored)
  })
  it('exports raw recovery rather than a normal backup when an anchored observation has a replacement parent (A-02)', () => {
    install()
    const anchored = { ...first, cupAnchor: { createdAt: log.createdAt, startedAt: log.startedAt } }
    store[key] = JSON.stringify([anchored], null, 2)
    store[journal] = JSON.stringify([{ ...log, createdAt: 21, startedAt: 21, updatedAt: 30 }])
    const before = { ...store }
    expect(prepareLocalBackupDownload(emptyData(), emptyProfile())).toMatchObject({ recovery: true, text: store[key] })
    expect(store).toEqual(before)
  })
  it('does not even write the sidecar key when repeating a measured cup', () => {
    install()
    const write = vi.spyOn(localStorage, 'setItem')
    const plan = repeatPlanFromLog(log)
    if (!plan) throw new Error('test cup must have a repeatable plan')
    expect(prependRepeatedRecipe({ ...plan, id: 'repeat', createdAt: 20, updatedAt: 20 }, log, {}, new Map()))
      .toHaveProperty('recipes')
    expect(write.mock.calls.map(([key]) => key)).toEqual(['brewmate.recipes.v1'])
    expect(JSON.parse(store[key])).toEqual([first])
  })

  it('keeps the only remote observation when a cup survives an in-flight deletion PATCH', async () => {
    install()
    delete store[key]
    const writeStorage = vi.spyOn(localStorage, 'setItem')
    let remote: unknown = { ...data(), deleted: { cup: 20 } }
    const merged = await syncWithStore('synthetic', () => readLocalSyncData(emptyData()), {
      read: async () => ({ data: remote, updatedAt: '2026-01-01T00:00:00Z' }),
      insert: vi.fn(),
      update: async write => {
        expect(writeStorage.mock.calls.map(([key]) => key)).toEqual([key])
        expect(readStoredExtractionSnapshot()).toEqual({
          records: [first], staged: new Map([[first.id, { createdAt: log.createdAt, startedAt: log.startedAt }]]),
        })
        expect(write.data.extractionRecords).toEqual([])
        remote = write.data
        store[journal] = JSON.stringify([{ ...log, notes: 'saved while PATCH pending', updatedAt: 30 }])
        return { updated: true }
      },
    }, Date.now, stageExtractionRecords)
    expect(applyLocalData(merged)).toEqual([])
    expect(JSON.parse(store[journal])).toMatchObject([{ notes: 'saved while PATCH pending' }])
    expect(loadExtractionRecords()).toEqual([first])
  })

  it('does not send a destructive PATCH without a durable copy, and recovers after a lost response', async () => {
    install(key)
    delete store[key]
    let remote = { data: { ...data(), deleted: { cup: 20 } } as unknown, updatedAt: '2026-01-01T00:00:00Z' }
    const update = vi.fn(async (write: { data: unknown; updated_at: string }): Promise<{ updated: boolean }> => {
      remote = { data: write.data, updatedAt: write.updated_at }
      store[journal] = JSON.stringify([{ ...log, updatedAt: 30 }])
      throw new Error('simulated lost response')
    })
    const sync = () => syncWithStore('synthetic', () => readLocalSyncData(emptyData()), {
      read: async () => remote, insert: vi.fn(), update,
    }, Date.now, stageExtractionRecords)
    await expect(sync()).rejects.toThrow(/измерения/)
    expect(update).not.toHaveBeenCalled()
    globalThis.localStorage = fakeStorage()
    await expect(sync()).rejects.toThrow('simulated lost response')
    expect(loadExtractionRecords()).toEqual([first])
    update.mockImplementationOnce(async () => ({ updated: true }))
    expect(applyLocalData(await sync())).toEqual([])
    expect(loadExtractionRecords()).toEqual([first])
  })

  it.each(['same remote parent', 'different local parent'] as const)(
    'uses durable cup identity on a new sync after a lost PATCH response: %s', async scenario => {
      install()
      delete store[key]
      store[journal] = '[]'
      let remote = { data: { ...data(), deleted: { cup: 20 } } as unknown, updatedAt: '2026-01-01T00:00:00Z' }
      await expect(syncWithStore('synthetic', () => readLocalSyncData(emptyData()), {
        read: async () => remote,
        insert: vi.fn(),
        update: async write => {
          expect(write.data.extractionRecords).toEqual([])
          expect(store[key]).toContain(first.id)
          remote = { data: write.data, updatedAt: write.updated_at }
          throw new Error('simulated restart after lost response')
        },
      }, Date.now, stageExtractionRecords)).rejects.toThrow('simulated restart after lost response')

      // Reconstruct the client from disk only: no old result, callback or in-flight state.
      globalThis.localStorage = fakeStorage()
      if (scenario === 'same remote parent') {
        const onlyCopy = store[key]
        const deletionRetry = await syncWithStore('synthetic', () => readLocalSyncData(emptyData()), {
          read: async () => remote, insert: vi.fn(), update: async () => ({ updated: true }),
        }, Date.now, stageExtractionRecords)
        expect(applyLocalData(deletionRetry)).toEqual([])
        expect(store[key]).toBe(onlyCopy)
        expect(loadExtractionRecords()).toEqual([])
        globalThis.localStorage = fakeStorage()
        remote = {
          data: { ...emptyData(), logs: [{ ...log, notes: 'restored cup', updatedAt: 30 }], deleted: { cup: 20 } },
          updatedAt: '2026-01-01T00:01:00Z',
        }
      } else {
        store[journal] = JSON.stringify([{ ...log, startedAt: 21, createdAt: 21, updatedAt: 30 }])
      }
      const before = store[key]
      const update = vi.fn(async (_write: unknown) => ({ updated: true }))
      const retry = syncWithStore('synthetic', () => readLocalSyncData(emptyData()), {
        read: async () => remote, insert: vi.fn(), update,
      }, Date.now, stageExtractionRecords)
      if (scenario === 'same remote parent') {
        const merged = await retry
        expect(applyLocalData(merged)).toEqual([])
        expect(loadExtractionRecords()).toEqual([first])
        expect(update.mock.calls[0][0]).toMatchObject({
          data: { logs: [{ notes: 'restored cup' }], extractionRecords: [first] },
        })
        expect((update.mock.calls[0][0] as { data: unknown }).data).not.toHaveProperty('stagedExtraction')
        const backup = prepareLocalBackupDownload(readLocalSyncData(emptyData()), emptyProfile())
        expect(JSON.parse(backup.text)).toMatchObject({ app: 'brewmate', version: 2, payload: { extractionRecords: [first] } })
        expect(JSON.parse(backup.text)).not.toHaveProperty('stagedExtraction')
        expect(JSON.parse(backup.text).payload).not.toHaveProperty('stagedExtraction')
      } else {
        await expect(retry).rejects.toThrow(/чашк/)
        expect(update).not.toHaveBeenCalled()
        expect(loadExtractionRecords()).toEqual([])
        expect(prepareLocalBackupDownload(emptyData(), emptyProfile())).toMatchObject({ recovery: true, text: before })
      }
      expect(store[key]).toBe(before)
    },
  )

  it.each([null, 'missing'] as const)('does not attach a staged observation with a %s anchor', async anchor => {
    install()
    store[key] = JSON.stringify({ version: 1, records: [], staged: [
      anchor === 'missing' ? { record: first } : { record: first, anchor },
    ] })
    const raw = store[key]
    const update = vi.fn()
    await expect(syncWithStore('synthetic', () => readLocalSyncData(emptyData()), {
      read: async () => ({ data: data(), updatedAt: '2026-01-01T00:00:00Z' }),
      insert: vi.fn(), update,
    }, Date.now, stageExtractionRecords)).rejects.toThrow(/чашк|формат/)
    expect(update).not.toHaveBeenCalled()
    expect(loadExtractionRecords() ?? []).not.toContainEqual(first)
    expect(prepareLocalBackupDownload(emptyData(), emptyProfile())).toMatchObject({ recovery: true, text: raw })
    expect(store[key]).toBe(raw)
  })

  it.each(['INSERT', 'PATCH'] as const)('does not publish a recovery-only orphan on %s after restart', async method => {
    install()
    store[journal] = '[]'
    const ordinary = { ...second, logId: 'ordinary-orphan' }
    const raw = JSON.stringify({
      version: 1, records: [ordinary],
      staged: [{ record: first, anchor: { createdAt: log.createdAt, startedAt: log.startedAt } }],
    })
    store[key] = raw
    globalThis.localStorage = fakeStorage()
    const insert = vi.fn(async (_write: unknown) => ({ inserted: true }))
    const update = vi.fn(async (_write: unknown) => ({ updated: true }))
    const merged = await syncWithStore('synthetic', () => readLocalSyncData(emptyData()), {
      read: async () => method === 'PATCH' ? { data: emptyData(), updatedAt: '2026-01-01T00:00:00Z' } : null,
      insert, update,
    }, Date.now, stageExtractionRecords)
    const write = method === 'PATCH' ? update : insert
    expect(write.mock.calls[0][0]).toMatchObject({ data: { logs: [], extractionRecords: [ordinary] } })
    expect(applyLocalData(merged)).toEqual([])
    expect(store[key]).toBe(raw)
  })

  it('does not remove an orphan already present on the server without a confirmed deletion', async () => {
    install()
    store[journal] = '[]'
    expect(stageExtractionRecords([first], [data()])).toBe(true)
    const raw = store[key]
    const update = vi.fn(async (_write: unknown) => ({ updated: true }))
    await syncWithStore('synthetic', () => readLocalSyncData(emptyData()), {
      read: async () => ({ data: { ...emptyData(), extractionRecords: [first] }, updatedAt: '2026-01-01T00:00:00Z' }),
      insert: vi.fn(), update,
    }, Date.now, stageExtractionRecords)
    expect(update.mock.calls[0][0]).toMatchObject({ data: { logs: [], extractionRecords: [first] } })
    expect(store[key]).toBe(raw)
  })

  it('does not manufacture an anchor from a same-ID parent in a source without that observation', async () => {
    install()
    store[journal] = '[]'
    const remote = { data: { ...emptyData(), logs: [log], deleted: { cup: 20 } }, updatedAt: '2026-01-01T00:00:00Z' }
    await syncWithStore('synthetic', () => readLocalSyncData(emptyData()), {
      read: async () => remote, insert: vi.fn(), update: async () => ({ updated: true }),
    }, Date.now, stageExtractionRecords)
    expect(readStoredExtractionSnapshot().staged.get(first.id)).toBeNull()
  })

  it('refuses to rebind an observation to a newer import of a different cup with the same ID', () => {
    install()
    const before = { ...store }
    const replaced = { ...log, createdAt: 21, startedAt: 21, updatedAt: 40 }
    expect(() => applyLocalData(mergeLocalBackup(emptyData(), { ...emptyData(), logs: [replaced] }))).toThrow(/чашк/)
    expect(store).toEqual(before)
  })

  it('rejects measured cup identity conflicts in either sync direction before PATCH', async () => {
    install()
    const replaced = { ...log, startedAt: 21, updatedAt: 40 }
    const other = { ...emptyData(), logs: [replaced] }
    for (const [local, remote] of [[data(), other], [other, data()]]) {
      const update = vi.fn()
      await expect(syncWithStore('synthetic', local, {
        read: async () => ({ data: remote, updatedAt: '2026-01-01T00:00:00Z' }),
        insert: vi.fn(), update,
      })).rejects.toThrow(/чашк/)
      expect(update).not.toHaveBeenCalled()
    }
  })

  it('checks the pruned parent identity again before publishing the local result', async () => {
    install()
    delete store[key]
    const merged = await syncWithStore('synthetic', () => readLocalSyncData(emptyData()), {
      read: async () => ({ data: { ...data(), deleted: { cup: 20 } }, updatedAt: '2026-01-01T00:00:00Z' }),
      insert: vi.fn(),
      update: async () => {
        store[journal] = JSON.stringify([{ ...log, startedAt: 21, updatedAt: 30 }])
        return { updated: true }
      },
    }, Date.now, stageExtractionRecords)
    const before = { ...store }
    expect(() => applyLocalData(merged)).toThrow(/чашк/)
    expect(store).toEqual(before)
  })

  it('does not silently attach a retained orphan to a newly imported cup with the same ID', () => {
    install()
    store[journal] = '[]'
    const { cupAnchor: _ignored, ...legacy } = first
    store[key] = JSON.stringify([legacy])
    const orphan = { ...emptyData(), extractionRecords: [legacy] }
    expect(() => mergeLocalBackup(orphan, { ...emptyData(), logs: [log] })).toThrow(/чашк/)
    expect(mergeLocalBackup(orphan, data([legacy])).extractionRecords).toEqual([legacy])
    expect(JSON.parse(store[key])).toEqual([legacy])
    store[key] = JSON.stringify([first])
    expect(mergeLocalBackup(orphan, { ...emptyData(), logs: [log] }).extractionRecords).toEqual([first])
    expect(() => mergeLocalBackup(orphan, { ...emptyData(), logs: [{ ...log, startedAt: 21 }] })).toThrow(/чашк/)
    expect(JSON.parse(store[key])).toEqual([first])
  })

  it('can export when a repeated read of the journal would throw after the protected-journal check', () => {
    install()
    const getItem = localStorage.getItem
    let reads = 0
    vi.spyOn(localStorage, 'getItem').mockImplementation(k => {
      if (k === journal && ++reads === 2) throw new Error('Second journal read unavailable')
      return getItem(k)
    })
    const backup = prepareLocalBackupDownload(data(), emptyProfile(), '2026-12-06T00:00:00Z')
    expect(JSON.parse(backup.text)).toMatchObject({ app: 'brewmate', version: 2, payload: { logs: [log], extractionRecords: [first] } })
    expect(backup.filename).toBe('brewmate-2026-12-06.json')
    expect(reads).toBe(1)
  })
})


describe('local journal persistence preserves incompatible opaque evidence (#127)', () => {
  const key = 'brewmate.logs.v1'
  const deletionKey = 'brewmate.deleted.v1'
  const opaque = { version: 2, kind: 'future', proof: 'opaque-local' }
  const log = {
    id: 'opaque-local', title: 'V60', method: 'v60',
    doseG: 15, waterG: 250, tempC: 93, steps: [],
    startedAt: 1, durationS: 120, createdAt: 1, updatedAt: 10,
  }
  const install = (t: unknown = null) => {
    const raw = JSON.stringify([{ ...log, curve: [{ t: 0, g: 0 }, { t, g: 240, evidence: opaque }] }])
    store[key] = raw
    ;(globalThis as unknown as { localStorage: Storage }).localStorage = fakeStorage()
    return raw
  }

  it('preserves the original journal across load and repeated mount saves', () => {
    const raw = install()
    const projected = loadLogs()
    expect(projected[0].curve).toEqual([{ t: 0, g: 0 }])
    expect(saveLogs(projected)).toBe(false)
    expect(saveLogs(loadLogs())).toBe(false)
    expect(store[key]).toBe(raw)
  })

  it.each([null, 42, undefined])('keeps raw opaque records filtered by invalid ID %s', id => {
    install()
    for (const t of [null, 120]) {
      const raw = JSON.stringify([{ ...log, id, curve: [{ t, g: 240, evidence: opaque }] }])
      store[key] = raw
      expect(loadLogs()).toEqual([])
      expect(saveLogs(loadLogs())).toBe(false)
      expect(store[key]).toBe(raw)
      const file = prepareLocalBackupDownload(emptyData(), emptyProfile(), '2026-12-05T00:00:00.000Z')
      expect(file.recovery).toBe(true)
      expect(file.text).toBe(raw)
    }
  })

  it('preserves invalid-ID opaque field provenance', () => {
    install()
    const raw = JSON.stringify([{ ...log, id: null, provenance: opaque }])
    store[key] = raw
    expect(saveLogs(loadLogs())).toBe(false)
    expect(store[key]).toBe(raw)
  })

  it('still cleans invalid-ID legacy records without opaque metadata', () => {
    install()
    store[key] = JSON.stringify([{ ...log, id: null }])
    expect(saveLogs(loadLogs())).toBe(true)
    expect(JSON.parse(store[key])).toEqual([])
  })

  it('does not persist deletion markers for an incompatible journal', () => {
    const raw = install()
    store[deletionKey] = '{}'
    expect(saveDeleted({ [log.id]: 30 })).toBe(false)
    expect(store[deletionKey]).toBe('{}')
    expect(store[key]).toBe(raw)
  })

  it('persists unrelated tombstones while keeping protected journal bytes intact', () => {
    const raw = install()
    store[deletionKey] = JSON.stringify({ [log.id]: 5, old: 4 })
    expect(saveDeleted({ [log.id]: 5, old: 4, 'recipe-1': 40 })).toBe(true)
    expect(JSON.parse(store[deletionKey])).toEqual({ [log.id]: 5, old: 4, 'recipe-1': 40 })
    expect(store[key]).toBe(raw)
  })

  it('persists unrelated changes from a mixed request but reports rejected journal changes', () => {
    const raw = install()
    store[deletionKey] = JSON.stringify({ [log.id]: 5 })
    expect(saveDeleted({ [log.id]: 30, 'bean-1': 40 })).toBe(false)
    expect(JSON.parse(store[deletionKey])).toEqual({ [log.id]: 5, 'bean-1': 40 })
    expect(saveDeleted({ [log.id]: 30, 'bean-1': 40, 'recipe-2': 50 })).toBe(false)
    expect(JSON.parse(store[deletionKey])).toEqual({ [log.id]: 5, 'bean-1': 40, 'recipe-2': 50 })
    expect(store[key]).toBe(raw)
  })

  it('protects existing journal tombstones from removal as well as addition', () => {
    install()
    store[deletionKey] = JSON.stringify({ [log.id]: 5 })
    expect(saveDeleted({ 'recipe-1': 40 })).toBe(false)
    expect(JSON.parse(store[deletionKey])).toEqual({ [log.id]: 5, 'recipe-1': 40 })
  })

  it('preserves historical tombstones omitted by stale snapshots and never lowers timestamps', () => {
    const raw = install()
    store[deletionKey] = JSON.stringify({ [log.id]: 5, deletedLog: 50, recipe: 70 })
    expect(saveDeleted({ [log.id]: 5, newBean: 80 })).toBe(true)
    expect(JSON.parse(store[deletionKey])).toEqual({ [log.id]: 5, deletedLog: 50, recipe: 70, newBean: 80 })
    expect(saveDeleted({ [log.id]: 5, recipe: 60, newBean: 90 })).toBe(true)
    expect(JSON.parse(store[deletionKey])).toEqual({ [log.id]: 5, deletedLog: 50, recipe: 70, newBean: 90 })
    expect(store[key]).toBe(raw)
  })

  it.each([NaN, Infinity, -Infinity, '90', null])('rejects invalid incoming timestamp %s without writing any markers', value => {
    install()
    const previous = JSON.stringify({ [log.id]: 5, recipe: 70 })
    store[deletionKey] = previous
    const input = { [log.id]: 5, recipe: value, newBean: 80 } as unknown as Record<string, number>
    expect(saveDeleted(input)).toBe(false)
    expect(store[deletionKey]).toBe(previous)
  })

  it('does not alter tombstones if raw journal IDs cannot be established', () => {
    install()
    store[key] = '{broken'
    store[deletionKey] = '{"old":1}'
    expect(saveDeleted({ 'recipe-1': 40 })).toBe(false)
    expect(store[deletionKey]).toBe('{"old":1}')
  })

  it('does not replace unreadable existing tombstones when the journal is protected', () => {
    install()
    store[deletionKey] = '{broken'
    expect(saveDeleted({ 'recipe-1': 40 })).toBe(false)
    expect(store[deletionKey]).toBe('{broken')
  })

  it('rejects bulk persistence before touching any other storage keys', () => {
    install()
    const before = { ...store }
    expect(() => applyLocalData(emptyData())).toThrow(/provenance неизвестной версии/)
    expect(store).toEqual(before)
  })

  it('does not overwrite a journal that cannot be read', () => {
    const raw = install()
    ;(globalThis as unknown as { localStorage: Storage }).localStorage = fakeStorage(undefined, true)
    expect(saveLogs([])).toBe(false)
    expect(store[key]).toBe(raw)
  })

  it('does not overwrite unreadable JSON', () => {
    install()
    store[key] = '{broken'
    expect(saveLogs([])).toBe(false)
    expect(store[key]).toBe('{broken')
  })

  it('rejects preflight before sync and preserves a byte-exact recovery file', () => {
    const raw = install()
    expect(() => assertLocalJournalWritable()).toThrow(/provenance неизвестной версии/)
    const data = { ...emptyData(), logs: loadLogs() }
    const recovered = prepareLocalBackupDownload(data, emptyProfile(), '2026-12-05T00:00:00.000Z')
    expect(recovered.recovery).toBe(true)
    expect(recovered.filename).toBe('brewmate-journal-recovery-2026-12-05.json')
    expect(recovered.text).toBe(raw)
    expect(recovered.notice).toContain('не полная резервная копия')
    const memory = prepareLocalBackupDownload(data, emptyProfile(), '2026-12-05T00:00:00.000Z', undefined, true)
    expect(memory.recovery).toBe(false)
    expect(memory.filename).toBe('brewmate-memory-2026-12-05.json')
    expect(JSON.parse(memory.text).logs[0].curve).toEqual([{ t: 0, g: 0 }])
    expect(store[key]).toBe(raw)
  })

  it('exports persisted markers instead of rejected optimistic markers in a memory copy', () => {
    install()
    store[deletionKey] = JSON.stringify({ [log.id]: 5, historical: 50 })
    const data = { ...emptyData(), logs: [], deleted: { [log.id]: 30, newBean: 80 } }
    const file = prepareLocalBackupDownload(data, emptyProfile(), '2026-12-05T00:00:00.000Z', undefined, true)
    expect(JSON.parse(file.text).deleted).toEqual({ [log.id]: 5, historical: 50 })
    expect(file.notice).toContain('несохранённые метки')
    expect(store[deletionKey]).toBe(JSON.stringify({ [log.id]: 5, historical: 50 }))
  })

  it('does not export rejected markers when saved markers contain malformed JSON', () => {
    install()
    store[deletionKey] = '{broken'
    const file = prepareLocalBackupDownload({ ...emptyData(), deleted: { [log.id]: 30 } }, emptyProfile(), '2026-12-05T00:00:00.000Z', undefined, true)
    expect(JSON.parse(file.text).deleted).toEqual({})
    expect(file.notice).toContain('метки удаления не включены')
    expect(store[deletionKey]).toBe('{broken')
  })

  it('does not export unverified optimistic markers when storage cannot be read', () => {
    install()
    ;(globalThis as unknown as { localStorage: Storage }).localStorage = fakeStorage(undefined, true)
    const file = prepareLocalBackupDownload({ ...emptyData(), deleted: { [log.id]: 30 } }, emptyProfile(), '2026-12-05T00:00:00.000Z')
    expect(JSON.parse(file.text).deleted).toEqual({})
    expect(file.filename).toBe('brewmate-memory-2026-12-05.json')
    expect(file.notice).toContain('метки удаления не включены')
  })

  it('retains the ordinary backup contract with a compatible journal', () => {
    install(120)
    store[deletionKey] = '{"ordinary":90}'
    const data = { ...emptyData(), logs: loadLogs(), deleted: { ordinary: 90, unconfirmed: 99 } }
    const file = prepareLocalBackupDownload(data, emptyProfile(), '2026-12-05T00:00:00.000Z')
    expect(file.filename).toBe('brewmate-2026-12-05.json')
    expect(JSON.parse(file.text).deleted).toEqual({ ordinary: 90 })
  })

  it('exports malformed JSON unchanged instead of pretending it is a full backup', () => {
    install()
    store[key] = '{broken'
    const file = prepareLocalBackupDownload(emptyData(), emptyProfile(), '2026-12-05T00:00:00.000Z')
    expect(file.recovery).toBe(true)
    expect(file.text).toBe('{broken')
  })

  it('labels a memory-only backup when access to the original journal fails', () => {
    install()
    ;(globalThis as unknown as { localStorage: Storage }).localStorage = fakeStorage(undefined, true)
    const file = prepareLocalBackupDownload(emptyData(), emptyProfile(), '2026-12-05T00:00:00.000Z')
    expect(file.recovery).toBe(false)
    expect(file.notice).toContain('полнота копии не подтверждена')
    expect(JSON.parse(file.text).logs).toEqual([])
  })

  it('does not edit or delete a stale journal snapshot', () => {
    install(120)
    const previous = loadLogs()
    const newer = [{ ...previous[0], notes: 'another tab', updatedAt: 20 }]
    store[key] = JSON.stringify(newer)
    store[deletionKey] = '{"historical":50}'
    expect(saveJournalChange(previous, [{ ...previous[0], notes: 'stale edit' }])).toBe(false)
    expect(deleteJournalEntry(previous, log.id, 30)).toEqual({ status: 'failed' })
    expect(JSON.parse(store[key])).toEqual(newer)
    expect(store[deletionKey]).toBe('{"historical":50}')
  })

  it('rejects a stale local edit when only the underlying malformed grind was repaired', () => {
    install(120)
    const [stored] = JSON.parse(store[key])
    const grind = { setting: '22 клика' }
    store[key] = JSON.stringify([{ ...stored, grind: { ...grind, grinder: { id: 123 } } }])
    const previous = loadLogs()
    const corrected = JSON.stringify([{ ...stored, grind }])
    store[key] = corrected
    expect(saveJournalChange(previous, [{ ...previous[0], notes: 'stale note' }])).toBe(false)
    expect(store[key]).toBe(corrected)
  })

  it('keeps the confirmed marker and entry if the second deletion write fails', () => {
    install(120)
    const expected = loadLogs()
    store[deletionKey] = '{"historical":50}'
    ;(globalThis as unknown as { localStorage: Storage }).localStorage = fakeStorage(key)
    const before = store[key]
    expect(deleteJournalEntry(expected, log.id, 30)).toEqual({
      status: 'marker_only', deleted: { historical: 50, [log.id]: 30 },
    })
    expect(store[key]).toBe(before)
    expect(JSON.parse(store[deletionKey])).toEqual({ historical: 50, [log.id]: 30 })
    ;(globalThis as unknown as { localStorage: Storage }).localStorage = fakeStorage()
    expect(deleteJournalEntry(expected, log.id, 40)).toEqual({
      status: 'deleted', logs: [], deleted: { historical: 50, [log.id]: 40 },
    })
    expect(JSON.parse(store[key])).toEqual([])
  })

  it.each([false, true])('retries explicit pending unrelated deletions against persisted markers, partial=%s', partial => {
    install(120)
    const expected = loadLogs()
    store[deletionKey] = '{"historical":50,"newer":90}'
    const pending = new Map([['recipe', 25], ['bean', 28], ['newer', 70]])
    const before = store[key]
    if (partial) {
      ;(globalThis as unknown as { localStorage: Storage }).localStorage = fakeStorage(key)
    }
    const result = deleteJournalEntry(expected, log.id, 30, pending)
    expect(result.status).toBe(partial ? 'marker_only' : 'deleted')
    expect(JSON.parse(store[deletionKey])).toEqual({
      historical: 50, newer: 90, recipe: 25, bean: 28, [log.id]: 30,
    })
    expect(result).toHaveProperty('deleted', JSON.parse(store[deletionKey]))
    if (partial) expect(store[key]).toBe(before)
    else expect(JSON.parse(store[key])).toEqual([])
  })

  it('keeps pending unrelated intent and both persisted keys on a failed marker write', () => {
    install(120)
    store[deletionKey] = '{"historical":50}'
    const pending = new Map([['recipe', 25]])
    const expected = loadLogs()
    const before = { ...store }
    ;(globalThis as unknown as { localStorage: Storage }).localStorage = fakeStorage(deletionKey)
    expect(deleteJournalEntry(expected, log.id, 30, pending)).toEqual({ status: 'failed' })
    expect(store).toEqual(before)
    expect([...pending]).toEqual([['recipe', 25]])
    ;(globalThis as unknown as { localStorage: Storage }).localStorage = fakeStorage()
    expect(deleteJournalEntry(expected, log.id, 40, pending).status).toBe('deleted')
    expect(JSON.parse(store[deletionKey])).toEqual({ historical: 50, recipe: 25, [log.id]: 40 })
  })

  it('refuses to promote a pending marker that collides with a journal ID', () => {
    install(120)
    store[deletionKey] = '{"historical":50}'
    const expected = loadLogs()
    const before = { ...store }
    expect(deleteJournalEntry(expected, log.id, 30, new Map([[log.id, 25]]))).toEqual({ status: 'failed' })
    expect(store).toEqual(before)
  })

  it('does not retry unrelated intent through a rejected protected journal deletion', () => {
    install()
    store[deletionKey] = '{"historical":50}'
    const expected = loadLogs()
    const before = { ...store }
    expect(deleteJournalEntry(expected, log.id, 30, new Map([['recipe', 25]]))).toEqual({ status: 'failed' })
    expect(store).toEqual(before)
  })

  it('continues saving valid opaque evidence', () => {
    install(120)
    const projected = loadLogs()
    expect(saveLogs(projected)).toBe(true)
    expect(JSON.parse(store[key])[0].curve[1].evidence).toEqual(opaque)
  })
})

describe('repeat plan persistence and confirmed markers (#132)', () => {
  const logKey = 'brewmate.logs.v1'
  const recipesKey = 'brewmate.recipes.v1'
  const deletedKey = 'brewmate.deleted.v1'
  const source: BrewLog = {
    id: 'repeat-source', title: 'V60', method: 'v60', doseG: 15,
    waterG: 250, tempC: 92, steps: [{ duration: 30, pourTo: 250 }],
    grind: { setting: '22' }, createdAt: 1, startedAt: 1, durationS: 120, updatedAt: 10,
  }
  const recipe: Recipe = { ...repeatPlanFromLog(source)!, id: 'new-recipe', createdAt: 30, updatedAt: 30 }
  const installRepeat = (entries: unknown = [source], markers: unknown = {}) => {
    store[logKey] = JSON.stringify(entries)
    store[recipesKey] = '[]'
    store[deletedKey] = JSON.stringify(markers)
    ;(globalThis as unknown as { localStorage: Storage }).localStorage = fakeStorage()
  }

  it('uses the confirmed marker map without writing the journal or markers', () => {
    installRepeat([source], { historical: 90, olderIntent: 60 })
    const pending = new Map([['olderIntent', 50]])
    const before = { ...store }
    const result = prependRepeatedRecipe(recipe, source, { historical: 80 }, pending)
    expect(result).toEqual({ recipes: [recipe], deleted: { historical: 90, olderIntent: 60 } })
    expect(JSON.parse(store[recipesKey])).toEqual([recipe])
    expect(store[logKey]).toBe(before[logKey])
    expect(store[deletedKey]).toBe(before[deletedKey])
    expect([...pending]).toEqual([['olderIntent', 50]])
  })

  const unconfirmedCases: { local: Record<string, number>; pending: Map<string, number> }[] = [
    { local: { missing: 20 }, pending: new Map() },
    { local: {}, pending: new Map([['missing', 20]]) },
    { local: { historical: 100 }, pending: new Map() },
    { local: {}, pending: new Map([['historical', 100]]) },
  ]
  it.each(unconfirmedCases)('refuses unconfirmed or newer local intent without any writes', ({ local, pending }) => {
    installRepeat([source], { historical: 90 })
    const before = { ...store }
    const pendingBefore = [...pending]
    expect(prependRepeatedRecipe(recipe, source, local, pending)).toHaveProperty('error')
    expect(store).toEqual(before)
    expect([...pending]).toEqual(pendingBefore)
  })

  it('does not acknowledge unconfirmed protected-journal intent', () => {
    const incompatible = { ...source, curve: [{ t: null, g: 240, evidence: { version: 2, opaque: true } }] }
    installRepeat([incompatible], { historical: 90 })
    const before = { ...store }
    expect(prependRepeatedRecipe(recipe, source, { [source.id]: 20 }, new Map())).toHaveProperty('error')
    expect(store).toEqual(before)
    expect(prependRepeatedRecipe(recipe, source, {}, new Map())).toHaveProperty('deleted', { historical: 90 })
    expect(store[logKey]).toBe(before[logKey])
    expect(store[deletedKey]).toBe(before[deletedKey])
  })

  it.each([
    [source, source],
    [{ ...source, waterG: 300, steps: null }],
    [{ ...source, waterG: 300, steps: [{ duration: 30, pourTo: 300 }] }],
    [{ ...source, grind: { setting: '22', grinder: { id: 123 } } }],
  ])('rejects duplicate or invalid/changed raw plans without any writes', (...entries) => {
    installRepeat(entries)
    const before = { ...store }
    expect(canRepeatStoredPlan(source)).toBe(false)
    expect(prependRepeatedRecipe(recipe, source, {}, new Map())).toHaveProperty('error')
    expect(store).toEqual(before)
  })

  it('allows a notes-only edit and a losing marker, but rejects a winning source deletion', () => {
    installRepeat([{ ...source, notes: 'new note', updatedAt: 20 }], { [source.id]: 10 })
    expect(canRepeatStoredPlan(source)).toBe(true)
    const before = { ...store }
    store[deletedKey] = JSON.stringify({ [source.id]: 20 })
    expect(canRepeatStoredPlan(source)).toBe(false)
    expect(prependRepeatedRecipe(recipe, source, {}, new Map())).toHaveProperty('error')
    expect(store[recipesKey]).toBe(before[recipesKey])
  })

  it('refuses a reused tombstone ID and nonfinite creation timestamps', () => {
    installRepeat([source], { [recipe.id]: 100 })
    const before = { ...store }
    expect(prependRepeatedRecipe(recipe, source, {}, new Map())).toHaveProperty('error')
    expect(prependRepeatedRecipe({ ...recipe, id: 'another', updatedAt: Infinity }, source, {}, new Map())).toHaveProperty('error')
    expect(store).toEqual(before)
  })
})

describe('R3-01 recipe mutation kernel', () => {
  const key = 'brewmate.recipes.v1'
  const markerKey = 'brewmate.deleted.v1'
  const first: Recipe = { id: 'r3-a', title: 'A', method: 'v60', doseG: 15, waterG: 250, tempC: 92,
    steps: [{ duration: 30, pourTo: 250 }], createdAt: 1, updatedAt: 10 }
  const second: Recipe = { ...first, id: 'r3-b', title: 'B' }
  const install = (recipes: Recipe[] = [first, second], deleted: Record<string, number> = {}, failOn?: string) => {
    store[key] = JSON.stringify(recipes)
    store[markerKey] = JSON.stringify(deleted)
    globalThis.localStorage = fakeStorage(failOn)
  }

  it('refuses ordinary edit/favorite of a marker-only deletion without any writes', () => {
    install([first, second], { [first.id]: 10 })
    const before = { ...store }
    expect(mutateStoredRecipe({ kind: 'favorite', expected: first, favorite: true })).toHaveProperty('error')
    expect(mutateStoredRecipe({ kind: 'edit', expected: first, recipe: { ...first, title: 'changed' } })).toHaveProperty('error')
    expect(store).toEqual(before)
  })

  it('refuses a duplicate ID and any confirmed tombstone ID on create', () => {
    install([first], { [second.id]: 5 })
    const before = { ...store }
    expect(mutateStoredRecipe({ kind: 'create', recipe: first })).toHaveProperty('error')
    expect(mutateStoredRecipe({ kind: 'create', recipe: second })).toHaveProperty('error')
    expect(store).toEqual(before)
  })

  it('rejects same-timestamp but different persisted content and creation identity', () => {
    install([{ ...first, title: 'other writer' }, second])
    const before = { ...store }
    expect(mutateStoredRecipe({ kind: 'edit', expected: first, recipe: { ...first, title: 'stale edit' } })).toHaveProperty('error')
    expect(mutateStoredRecipe({ kind: 'favorite', expected: { ...second, createdAt: 5 }, favorite: true })).toHaveProperty('error')
    expect(store).toEqual(before)
  })

  it('preserves unrelated raw records and uses a strictly newer revision for the target', () => {
    install([first, { ...second, updatedAt: Number.MAX_SAFE_INTEGER - 1 }])
    const result = mutateStoredRecipe({ kind: 'favorite', expected: { ...second, updatedAt: Number.MAX_SAFE_INTEGER - 1 }, favorite: true })
    expect(result).toHaveProperty('recipes')
    expect(JSON.parse(store[key])).toEqual([first, { ...second, favorite: true, updatedAt: Number.MAX_SAFE_INTEGER }])
    expect(mutateStoredRecipe({ kind: 'edit', expected: first, recipe: { ...first, title: 'A edited' } })).toHaveProperty('recipes')
    expect(JSON.parse(store[key])[1]).toMatchObject({ favorite: true, updatedAt: Number.MAX_SAFE_INTEGER })
  })

  it('never promotes an inaccessible or malformed recipe list to an empty list', () => {
    install()
    store[key] = '{broken'
    const before = { ...store }
    expect(mutateStoredRecipe({ kind: 'create', recipe: { ...first, id: 'new' } })).toHaveProperty('error')
    expect(store).toEqual(before)
  })

  it('failed write retains exact data and can retry the same draft', () => {
    install([first, second], {}, key)
    const before = { ...store }
    const change = { kind: 'edit' as const, expected: first, recipe: { ...first, title: 'retry' } }
    expect(mutateStoredRecipe(change)).toHaveProperty('error')
    expect(store).toEqual(before)
    globalThis.localStorage = fakeStorage()
    expect(mutateStoredRecipe(change)).toHaveProperty('recipes')
    expect(JSON.parse(store[key])).toMatchObject([{ id: first.id, title: 'retry' }, second])
  })
})
