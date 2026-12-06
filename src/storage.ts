import type { BeanProfile, BrewLog, CuppingSession, Recipe } from './types'
import { mergeDeleted, sanitizeData, wouldDiscardOpaqueCurveEvidence } from './sync/merge'
import { migrateGrind } from './grinders/grind'
import { repeatPlanFromLog } from './brewlog/repeatPlan'
import { logForStorage } from './brewlog/grindSource'
import type { Tombstones } from './sync/merge'
import { reportStorageError, safeWrite } from './storageError'
import { GRIND_CHECKS_KEY, PHOTO_GRIND_PROFILES_KEY, loadChecks, saveChecks } from './grind/store'
import { GRINDER_KEY } from './grinders/profile'
import { DIAL_IN_PROFILES_KEY } from './beans/dialInProfile'
import { mergeExtractionRecords, readExtractionRecords } from './extraction/records'
import type { ExtractionRecord } from './extraction/records'
import { readExtractionMeasurement } from './extraction/measurement'

const RKEY = 'brewmate.recipes.v1'
const CKEY = 'brewmate.cupping.v1'
const BKEY = 'brewmate.beans.v1'
const LKEY = 'brewmate.logs.v1'
const DKEY = 'brewmate.deleted.v1'
export const EXTRACTION_RECORDS_KEY = 'brewmate.extraction-records.v1'

/* ключи с пользовательскими данными (без ключей AI и синхронизации — там секреты) */
export const DATA_KEYS = [RKEY, CKEY, BKEY, LKEY, DKEY, EXTRACTION_RECORDS_KEY, GRIND_CHECKS_KEY, PHOTO_GRIND_PROFILES_KEY, DIAL_IN_PROFILES_KEY, GRINDER_KEY]
export { loadChecks, saveChecks }

function readList<T extends { id: string }>(key: string): T[] {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(v) ? v.filter(x => x && typeof x.id === 'string') : []
  } catch { return [] }
}

/* запись не должна ронять приложение (переполнение квоты, приватный режим), но о сбое узнаёт экран */
function writeJSON(key: string, value: unknown): boolean {
  return safeWrite(localStorage, key, value)
}

/* помол раньше был строкой — старые записи приводим к актуальному виду при чтении */
export const loadRecipes = (): Recipe[] => readList<Recipe>(RKEY).map(migrateGrind)
export const saveRecipes = (r: Recipe[]): boolean => writeJSON(RKEY, r)

export function prependRepeatedRecipe(
  recipe: Recipe, source: BrewLog, localDeleted: Tombstones,
  pendingUnrelated: ReadonlyMap<string, number>,
): { recipes: Recipe[]; deleted: Tombstones } | { error: string } {
  try {
    // Read confirmed markers together with the fresh source and recipe list.
    // Never promote unconfirmed React state or retry a rejected marker here.
    const deleted = readStoredDeleted()
    if (!canRepeatStoredPlan(source, deleted)) {
      return { error: 'Не удалось подтвердить сохранённый помол или план записи. Обновите экран перед повтором.' }
    }
    const confirmed = ([id, at]: [string, number]) => Number.isFinite(at) &&
      Object.hasOwn(deleted, id) && deleted[id] >= at
    if (!Object.entries(localDeleted).every(confirmed) || !Array.from(pendingUnrelated).every(confirmed)) {
      return { error: 'Есть неподтверждённые или изменившиеся метки удаления. Сначала разрешите ошибку сохранения и обновите данные.' }
    }
    if (!recipe.id || recipe.id === source.id || Object.hasOwn(deleted, recipe.id) ||
      !Number.isFinite(recipe.createdAt) || !Number.isFinite(recipe.updatedAt)) throw new Error()
    const stored: unknown = JSON.parse(localStorage.getItem(RKEY) ?? '[]')
    if (!Array.isArray(stored)) throw new Error()
    const ids = new Set<string>([recipe.id])
    for (const item of stored as unknown[]) {
      if (!item || typeof item !== 'object' || !('id' in item) ||
        typeof item.id !== 'string' || !item.id || ids.has(item.id)) throw new Error()
      ids.add(item.id)
    }
    // Keep existing records as stored. This read/modify/write is not atomic
    // with another tab's write between getItem and setItem.
    const next = [recipe, ...(stored as Recipe[])]
    const recipes = next.map(migrateGrind)
    if (saveRecipes(next)) return { recipes, deleted }
  } catch { /* inaccessible or corrupt storage must not be treated as empty */ }
  return { error: 'Не удалось сохранить рецепт. Проверьте хранилище и повторите попытку.' }
}

export const loadSessions = (): CuppingSession[] => readList<CuppingSession>(CKEY)
export const saveSessions = (s: CuppingSession[]): boolean => writeJSON(CKEY, s)

export const loadBeans = (): BeanProfile[] => readList<BeanProfile>(BKEY)
export const saveBeans = (b: BeanProfile[]): boolean => writeJSON(BKEY, b)

export const loadLogs = (): BrewLog[] => sanitizeData({ logs: readList<BrewLog>(LKEY) }).logs
export const LOCAL_JOURNAL_PROTECTED = 'Исходный журнал содержит повреждённые или несовместимые данные (в том числе provenance неизвестной версии). Запись журнала и изменение его меток удаления остановлены. Остальные изменения могли сохраниться. Скачайте исходный журнал и обновите приложение на совместимую версию.'
export const LOCAL_JOURNAL_UNREADABLE = 'Не удалось прочитать исходный журнал. Запись журнала и меток удаления остановлена до восстановления доступа к хранилищу.'

function readJournalSource(): { raw: string | null; entries: unknown } {
  let raw: string | null
  try { raw = localStorage.getItem(LKEY) }
  catch { throw new Error(LOCAL_JOURNAL_UNREADABLE) }
  try { return { raw, entries: JSON.parse(raw ?? '[]') } }
  catch { return { raw, entries: null } }
}

/* Read the original bytes, not the sanitized projection that App renders.
   Invalid JSON is also protected: a failed read must never become an empty save. */
export function readProtectedJournal(): string | null {
  const source = checkedJournalSource()
  return 'protectedRaw' in source ? source.protectedRaw : null
}

function checkedJournalSource(): { protectedRaw: string | null } | { entries: unknown[] } {
  const { raw, entries } = readJournalSource()
  return !Array.isArray(entries) || wouldDiscardOpaqueCurveEvidence({ logs: entries })
    ? { protectedRaw: raw }
    : { entries }
}

export function readJournalForBackup(): { protectedRaw: string | null } | { logs: BrewLog[] } {
  const source = checkedJournalSource()
  return 'entries' in source ? { logs: sanitizeData({ logs: source.entries }).logs } : source
}

export function assertLocalJournalWritable(): void {
  if (readProtectedJournal() !== null) throw new Error(LOCAL_JOURNAL_PROTECTED)
}

export function readStoredLogs(): BrewLog[] {
  const source = readJournalForBackup()
  if ('protectedRaw' in source) throw new Error(LOCAL_JOURNAL_PROTECTED)
  return source.logs
}

export function readExtractionSource(): string | null {
  return localStorage.getItem(EXTRACTION_RECORDS_KEY)
}

export function parseExtractionSource(raw: string | null): ExtractionRecord[] | undefined {
  if (raw === null) return undefined
  let parsed: unknown
  try { parsed = JSON.parse(raw) }
  catch { throw new Error('Исходные измерения повреждены. Скачайте файл восстановления.') }
  return readExtractionRecords(parsed)
}

export const readStoredExtractionRecords = () => parseExtractionSource(readExtractionSource())
export function loadExtractionRecords(): ExtractionRecord[] | undefined {
  try { return readStoredExtractionRecords() } catch { return undefined }
}

const saveExtractionRecords = (records: ExtractionRecord[]): boolean => writeJSON(EXTRACTION_RECORDS_KEY, records)

/** Stage a fresh union without treating a remote/import marker as already persisted. */
export function stageExtractionRecords(incoming: ExtractionRecord[] | undefined): boolean {
  const stored = readStoredExtractionRecords()
  const union = mergeExtractionRecords(stored, incoming, [], {})
  return union === undefined || union.length === stored?.length || saveExtractionRecords(union)
}

// Prune only after the parent and marker writes; a marker-only deletion still has a parent on disk.
export function pruneStoredExtractionRecords(): boolean {
  try {
    const stored = readStoredExtractionRecords()
    if (!stored?.length) return true
    const { entries } = readJournalSource()
    if (!Array.isArray(entries) || !entries.every(hasStoredId)) throw new Error(LOCAL_JOURNAL_PROTECTED)
    const remaining = mergeExtractionRecords(stored, undefined, entries, readStoredDeleted())
    return !remaining || remaining.length === stored.length || saveExtractionRecords(remaining)
  } catch (error) {
    reportStorageError(EXTRACTION_RECORDS_KEY, error)
    return false
  }
}

type StoredLogId = { id: string }
const hasStoredId = (entry: unknown): entry is StoredLogId =>
  !!entry && typeof entry === 'object' && 'id' in entry && typeof entry.id === 'string'

/** Reuse the same observation ID after an unacknowledged attempt. */
export function appendExtractionRecord(
  expected: Pick<BrewLog, 'id' | 'createdAt' | 'startedAt'>,
  record: ExtractionRecord,
): { records: ExtractionRecord[] } | { error: string } {
  try {
    if (record.logId !== expected.id || !readExtractionMeasurement(record.measurement)) {
      return { error: 'Измерение или ссылка на чашку некорректны.' }
    }
    const { entries } = readJournalSource()
    if (!Array.isArray(entries) || wouldDiscardOpaqueCurveEvidence({ logs: entries })) {
      throw new Error(LOCAL_JOURNAL_PROTECTED)
    }
    const matches = entries.filter(entry => hasStoredId(entry) && entry.id === expected.id) as BrewLog[]
    const current = matches[0]
    const deleted = readStoredDeleted()
    if (matches.length !== 1 || !Number.isFinite(current.createdAt) || !Number.isFinite(current.startedAt) ||
      current.createdAt !== expected.createdAt || current.startedAt !== expected.startedAt ||
      (current.updatedAt !== undefined && !Number.isFinite(current.updatedAt)) ||
      (Object.hasOwn(deleted, current.id) && deleted[current.id] >= (current.updatedAt ?? 0))) {
      return { error: 'Сохранённая чашка изменилась или удалена. Обновите журнал перед записью измерения.' }
    }
    const stored = readStoredExtractionRecords()
    const records = mergeExtractionRecords(stored, [record], [], {})
    if (records && (records.length === stored?.length || saveExtractionRecords(records))) return { records }
  } catch (error) {
    reportStorageError(EXTRACTION_RECORDS_KEY, error)
  }
  return { error: 'Не удалось сохранить измерение. Проверьте хранилище и повторите попытку.' }
}

export function canRepeatStoredPlan(log: BrewLog, confirmedDeleted?: Tombstones): boolean {
  try {
    const displayed = repeatPlanFromLog(log)
    if (!displayed) return false
    const { entries } = readJournalSource()
    if (!Array.isArray(entries)) return false
    const matches = entries.filter(hasStoredId).filter(entry => entry.id === log.id)
    if (matches.length !== 1) return false
    // Validate raw data, not a projection that could hide damaged plan fields.
    const current = matches[0] as BrewLog
    if (current.updatedAt !== undefined && !Number.isFinite(current.updatedAt)) return false
    const deleted = confirmedDeleted ?? readStoredDeleted()
    if (Object.hasOwn(deleted, current.id) && deleted[current.id] >= (current.updatedAt ?? 0)) return false
    const actual = repeatPlanFromLog(current)
    // Both plans have a fixed allowlist and canonical grind/step field order.
    // Notes, ratings, measurements and timestamps are not plan fields.
    return !!actual && JSON.stringify(actual) === JSON.stringify(displayed)
  } catch { return false }
}

export function saveLogs(logs: BrewLog[]): boolean {
  try {
    assertLocalJournalWritable()
    return writeJSON(LKEY, logs.map(logForStorage))
  } catch (error) {
    reportStorageError(LKEY, error)
    return false
  }
}

export const loadDeleted = (): Tombstones => {
  try { return sanitizeData({ deleted: JSON.parse(localStorage.getItem(DKEY) ?? 'null') }).deleted }
  catch { return {} }
}
/* Recovery and protected writes need a verified persisted snapshot, not
   loadDeleted's permissive empty fallback. Missing storage is an empty map;
   malformed or inaccessible storage is an error. */
export function readStoredDeleted(): Tombstones {
  const stored: unknown = JSON.parse(localStorage.getItem(DKEY) ?? '{}')
  if (!stored || typeof stored !== 'object' || Array.isArray(stored) ||
    !Object.values(stored).every(value => typeof value === 'number' && Number.isFinite(value))) {
    throw new Error(LOCAL_JOURNAL_PROTECTED)
  }
  return stored as Tombstones
}

/* Tombstones share a key across recipes, beans, logs, etc. A protected journal
   must not prevent unrelated deletions from being persisted. Preserve markers
   for EVERY stored journal ID (all journal writes are currently blocked).
   A mixed request can persist unrelated markers but must report false. */
export function saveDeleted(d: Tombstones): boolean {
  try {
    const raw = readProtectedJournal()
    const stored = readStoredDeleted()

    if (!d || typeof d !== 'object' || Array.isArray(d) ||
      !Object.values(d).every(value => typeof value === 'number' && Number.isFinite(value))) {
      throw new Error(LOCAL_JOURNAL_PROTECTED)
    }
    if (raw === null) return writeJSON(DKEY, mergeDeleted(stored, d))

    const logs: unknown = JSON.parse(raw)
    if (!Array.isArray(logs) || !logs.every(hasStoredId)) throw new Error(LOCAL_JOURNAL_PROTECTED)

    const previous = new Map(Object.entries(stored))
    const requested = new Map(Object.entries(d))
    const protectedIds = new Set(logs.map(log => log.id as string))
    // A stale caller may omit historical tombstones for records already
    // removed from the journal. Keep all stored markers and never decrease
    // their timestamps. Only unrelated IDs may advance in protected mode.
    const next = new Map(previous)
    let blocked = false
    for (const id of protectedIds) {
      if (previous.get(id) !== requested.get(id) || previous.has(id) !== requested.has(id)) {
        blocked = true
      }
    }
    for (const [id, timestamp] of requested) {
      if (!protectedIds.has(id)) {
        const old = previous.get(id)
        next.set(id, old === undefined ? timestamp : Math.max(old, timestamp))
      }
    }

    const changed = next.size !== previous.size ||
      [...next].some(([id, value]) => !previous.has(id) || previous.get(id) !== value)
    if (changed && !writeJSON(DKEY, Object.fromEntries(next))) return false
    if (blocked) {
      reportStorageError(DKEY, new Error(LOCAL_JOURNAL_PROTECTED))
      return false
    }
    return true
  } catch {
    // Invalid journal or tombstone JSON, or inaccessible storage: do not
    // guess which IDs can be deleted. No destructive write is attempted.
    reportStorageError(DKEY, new Error(LOCAL_JOURNAL_PROTECTED))
    return false
  }
}

/* Compare the displayed snapshot against a fresh, readable journal before a
   user-initiated mutation. This is a conservative stale-snapshot check, not
   an atomic cross-tab transaction. Never use loadLogs' empty read fallback. */
function assertJournalSnapshot(expected: BrewLog[]): void {
  let raw: string | null
  try { raw = localStorage.getItem(LKEY) }
  catch { throw new Error(LOCAL_JOURNAL_UNREADABLE) }
  let parsed: unknown
  try { parsed = JSON.parse(raw ?? '[]') }
  catch { throw new Error(LOCAL_JOURNAL_PROTECTED) }
  if (!Array.isArray(parsed) || wouldDiscardOpaqueCurveEvidence({ logs: parsed })) {
    throw new Error(LOCAL_JOURNAL_PROTECTED)
  }
  const current = sanitizeData({ logs: parsed }).logs
  const projected = sanitizeData({ logs: expected }).logs
  if (JSON.stringify(current.map(logForStorage)) !== JSON.stringify(projected.map(logForStorage))) {
    throw new Error('Журнал изменился в другой вкладке. Перезагрузите страницу перед сохранением.')
  }
}

export function saveJournalChange(expected: BrewLog[], next: BrewLog[]): boolean {
  try {
    assertJournalSnapshot(expected)
    return saveLogs(next)
  } catch (error) {
    reportStorageError(LKEY, error)
    return false
  }
}

export type JournalDeletionResult =
  | { status: 'failed' }
  | { status: 'marker_only'; deleted: Tombstones }
  | { status: 'deleted'; logs: BrewLog[]; deleted: Tombstones; extractionCleanupPending?: true }

/* Commit deletion intent before removing the journal entry. Two localStorage
   keys are not transactional: if the second write fails, retain the confirmed
   marker and the visible entry. Retry, do not roll back a stale marker map. */
export function deleteJournalEntry(
  expected: BrewLog[], id: string, now = Date.now(),
  pendingUnrelated: ReadonlyMap<string, number> = new Map(),
): JournalDeletionResult {
  const log = expected.find(item => item.id === id)
  if (!log) return { status: 'failed' }
  let deleted: Tombstones
  try {
    assertJournalSnapshot(expected)
    readStoredExtractionRecords()
    const previous = readStoredDeleted()
    const old = Object.hasOwn(previous, id) ? previous[id] : 0
    const timestamp = Math.max(now, old, log.updatedAt ?? 0)
    if (!Number.isFinite(timestamp)) throw new Error('Некорректное время удаления записи.')
    const next = new Map(Object.entries(previous))
    const journalIds = new Set(expected.map(item => item.id))
    // Retry only explicit unrelated deletion intents, after the journal
    // preflight. Never merge an arbitrary optimistic deletion snapshot.
    for (const [pendingId, pendingAt] of pendingUnrelated) {
      if (journalIds.has(pendingId) || !Number.isFinite(pendingAt)) {
        throw new Error('Не удалось безопасно подтвердить ожидающие метки удаления.')
      }
      next.set(pendingId, Math.max(next.get(pendingId) ?? 0, pendingAt))
    }
    next.set(id, timestamp)
    deleted = Object.fromEntries(next)
    if (!saveDeleted(deleted)) return { status: 'failed' }
  } catch (error) {
    reportStorageError(DKEY, error)
    return { status: 'failed' }
  }
  const logs = expected.filter(item => item.id !== id)
  if (!saveJournalChange(expected, logs)) return { status: 'marker_only', deleted }
  if (!pruneStoredExtractionRecords()) return { status: 'deleted', logs, deleted, extractionCleanupPending: true }
  return { status: 'deleted', logs, deleted }
}

/* id записей: 20 hex-символов из crypto (getRandomValues работает и без https) */
export const uid = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(10)), x => x.toString(16).padStart(2, '0')).join('')
