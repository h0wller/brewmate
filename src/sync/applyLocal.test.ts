import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyLocalData } from './applyLocal'
import { emptyData } from './merge'
import { assertLocalJournalWritable, canRepeatStoredPlan, deleteJournalEntry, loadLogs, prependRepeatedRecipe, saveDeleted, saveJournalChange, saveLogs } from '../storage'
import { repeatPlanFromLog } from '../brewlog/repeatPlan'
import type { BrewLog, Recipe } from '../types'
import { prepareLocalBackupDownload } from '../backup'
import { emptyProfile } from '../grinders/profile'
import { DIAL_IN_PROFILES_KEY } from '../beans/dialInProfile'
import { EXTRACTION_RECORDS_KEY } from '../extraction/storedHistoryReader'
import { GRIND_CHECKS_KEY, GRIND_CHECKS_PROTECTED, loadChecks } from '../grind/store'

const store: Record<string, string> = {}

function fakeStorage(failOn?: string, readError = false) {
  return {
    get length() {
      if (readError) throw new Error('SecurityError')
      return Object.keys(store).length
    },
    key(index: number) {
      if (readError) throw new Error('SecurityError')
      return Object.keys(store)[index] ?? null
    },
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

  const check={id:'grind-1',at:10,setting:20,size:'medium',d10:100,d50:500,d90:900,n:300,source:'photo',calibrationFactor:1}
  it.each([{flags:['clumps','future_flag']},{flags:'clumps'}])('rejects explicit malformed grinder quality before any bulk write: %j', ({flags}) => {
    store[GRIND_CHECKS_KEY]=JSON.stringify([{...check,flags}],null,2)
    store['brewmate.recipes.v1']='[]'
    const storage=fakeStorage()
    const writes=vi.spyOn(storage,'setItem')
    ;(globalThis as unknown as {localStorage:Storage}).localStorage=storage
    const before={...store}
    expect(()=>applyLocalData({...emptyData(),grindChecks:loadChecks()})).toThrow(GRIND_CHECKS_PROTECTED)
    expect(writes).not.toHaveBeenCalled()
    expect(store).toEqual(before)
  })
  it('ordinary absent and genuine empty quality allow a bulk update without promoting legacy evidence', () => {
    store[GRIND_CHECKS_KEY]=JSON.stringify([check,{...check,id:'clear',flags:[]}])
    ;(globalThis as unknown as {localStorage:Storage}).localStorage=fakeStorage()
    expect(applyLocalData({...emptyData(),grindChecks:loadChecks()})).toEqual([])
    expect(loadChecks()).toHaveLength(2)
    expect(loadChecks().find(row=>row.id==='grind-1')).not.toHaveProperty('flags')
    expect(loadChecks().find(row=>row.id==='clear')?.flags).toEqual([])
  })
  it('сбой одного ключа: остальные записаны, упавший назван', () => {
    ;(globalThis as unknown as { localStorage: Storage }).localStorage = fakeStorage(DIAL_IN_PROFILES_KEY)
    expect(applyLocalData(emptyData())).toEqual(['dial-in профили'])
    expect(Object.keys(store)).toContain('brewmate.recipes.v1')
    expect(Object.keys(store)).not.toContain(DIAL_IN_PROFILES_KEY)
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

  it('preserves the memory and deletion notices when measurements need separate recovery', () => {
    install()
    store[deletionKey] = '{broken markers'
    store[EXTRACTION_RECORDS_KEY] = '{broken measurements'
    const file = prepareLocalBackupDownload(emptyData(), emptyProfile(), '2026-12-05T00:00:00.000Z', undefined, true)
    expect(file.filename).toBe('brewmate-measurements-2026-12-05.json')
    expect(file.notice).toContain('Копия из памяти')
    expect(file.notice).toContain('метки удаления не включены')
    expect(file.notice).toContain('Обычный импорт этой копии недоступен')
    expect(JSON.parse(file.text).data).toMatchObject({
      deleted: {},
      rawExtractionRecordsRecovery: store[EXTRACTION_RECORDS_KEY],
    })
  })

  it('retains the ordinary backup contract with a compatible journal', () => {
    install(120)
    const data = { ...emptyData(), logs: loadLogs(), deleted: { uncommitted: 90 } }
    const persisted = [{ ...data.logs[0], notes: 'another tab', futureField: { keep: true } }]
    store[key] = JSON.stringify(persisted)
    store[deletionKey] = '{"ordinary":90}'
    const before = { ...store }
    const file = prepareLocalBackupDownload(data, emptyProfile(), '2026-12-05T00:00:00.000Z')
    expect(file.filename).toBe('brewmate-2026-12-05.json')
    expect(JSON.parse(file.text)).toMatchObject({ version: 1, logs: persisted, deleted: { ordinary: 90 } })
    expect(JSON.parse(file.text).deleted).not.toHaveProperty('uncommitted')
    expect(store).toEqual(before)
  })

  it('does not present a full backup when the persisted deletion markers cannot be parsed', () => {
    install(120)
    store[deletionKey] = '{broken'
    expect(() => prepareLocalBackupDownload(emptyData(), emptyProfile())).toThrow()
    expect(store[deletionKey]).toBe('{broken')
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
    expect(file.notice).toContain('метки удаления не включены')
    expect(file.notice).toContain('хранилище измерений недоступно для чтения')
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
    expect(result).toEqual({
      recipes: [recipe], deleted: { historical: 90, olderIntent: 60 }, raw: store[recipesKey], recipeId: recipe.id,
    })
    expect(JSON.parse(store[recipesKey])).toEqual([recipe])
    expect(store[logKey]).toBe(before[logKey])
    expect(store[deletedKey]).toBe(before[deletedKey])
    expect([...pending]).toEqual([['olderIntent', 50]])
  })

  it('reopens an unchanged live repeat without writing another recipe', () => {
    installRepeat()
    const previous = { ...recipe, id: 'existing-repeat' }
    store[recipesKey] = JSON.stringify([previous])
    const before = { ...store }
    expect(prependRepeatedRecipe(recipe, source, {}, new Map(), item => item.id === previous.id))
      .toMatchObject({ recipeId: previous.id, recipes: JSON.parse(before[recipesKey]), raw: before[recipesKey] })
    expect(store).toEqual(before)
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
