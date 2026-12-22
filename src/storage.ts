import type { BeanProfile, BrewLog, CuppingSession, Recipe } from './types'
import { sanitizeData, wouldDiscardOpaqueCurveEvidence } from './sync/merge'
import { migrateGrind } from './grinders/grind'
import { prepareRecipeListChange } from './recipeListStorage'
import type { RecipeListSnapshot } from './recipeListStorage'
import { repeatPlanFromLog } from './brewlog/repeatPlan'
import { sameWaterRecord } from './brewlog/waterTrial'
import { retainsOpaqueCupFields } from './brewlog/opaqueFields'
import { logForStorage } from './brewlog/grindSource'
import type { AppData, Tombstones } from './sync/merge'
import { reportStorageError, safeWrite } from './storageError'
import { GRIND_CHECKS_KEY, PHOTO_GRIND_PROFILES_KEY, loadChecks, loadPhotoProfiles, saveChecks } from './grind/store'
import { GRINDER_KEY } from './grinders/profile'
import { DIAL_IN_PROFILES_KEY, loadDialInProfiles } from './beans/dialInProfile'
import { BOTTLES_KEY } from './water/bottles'
import { WATER_KEY } from './water/profiles'

const RKEY = 'brewmate.recipes.v1'
const CKEY = 'brewmate.cupping.v1'
const BKEY = 'brewmate.beans.v1'
const LKEY = 'brewmate.logs.v1'
const DKEY = 'brewmate.deleted.v1'

/* ключи с пользовательскими данными (без ключей AI и синхронизации — там секреты) */
export const DATA_KEYS = [RKEY, CKEY, BKEY, LKEY, DKEY, GRIND_CHECKS_KEY, PHOTO_GRIND_PROFILES_KEY, DIAL_IN_PROFILES_KEY, GRINDER_KEY, WATER_KEY, BOTTLES_KEY]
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

/* Read the UI projection and its raw baseline together; never treat an
   inaccessible or malformed initial value as permission to overwrite it. */
export function loadRecipeListSnapshot(): RecipeListSnapshot {
  try {
    const raw = localStorage.getItem(RKEY)
    const parsed: unknown = JSON.parse(raw ?? '[]')
    const recipes = Array.isArray(parsed)
      ? parsed.filter(x => x && typeof x.id === 'string').map(migrateGrind) as Recipe[]
      : []
    return { recipes, raw }
  } catch { return { recipes: [], raw: undefined } }
}

/* Only App's local list mutations use this guarded path. Import/sync keep
   their existing saveRecipes contract. Publish a new baseline only on success. */
export function saveRecipeListChange(
  expected: RecipeListSnapshot, next: Recipe[], favoriteId?: string,
): RecipeListSnapshot | undefined {
  try {
    const raw = localStorage.getItem(RKEY)
    const records = prepareRecipeListChange(expected, next, raw, readStoredDeleted(), favoriteId)
    const savedRaw = JSON.stringify(records)
    // Recheck after reading the deletion map and preparing the write.
    if (localStorage.getItem(RKEY) !== raw) {
      throw new Error('Рецепты изменились в хранилище. Перезагрузите страницу перед сохранением.')
    }
    if (saveRecipes(records)) return { recipes: next, raw: savedRaw }
  } catch (error) {
    reportStorageError(RKEY, error)
  }
}

export function prependRepeatedRecipe(
  recipe: Recipe, source: BrewLog, localDeleted: Tombstones,
  pendingUnrelated: ReadonlyMap<string, number>, reuse?: (existing: Recipe) => boolean,
): { recipes: Recipe[]; deleted: Tombstones; raw: string; recipeId: string } | { error: string } {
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
    const storedRaw = localStorage.getItem(RKEY) ?? '[]'
    const stored: unknown = JSON.parse(storedRaw)
    if (!Array.isArray(stored)) throw new Error()
    const ids = new Set<string>([recipe.id])
    for (const item of stored as unknown[]) {
      if (!item || typeof item !== 'object' || !('id' in item) ||
        typeof item.id !== 'string' || !item.id || ids.has(item.id)) throw new Error()
      ids.add(item.id)
    }
    // Keep existing records as stored. This read/modify/write is not atomic
    // with another tab's write between getItem and setItem.
    const existing = (stored as Recipe[]).find(item => !Object.hasOwn(deleted, item.id) && reuse?.(item))
    if (existing) return { recipes: (stored as Recipe[]).map(migrateGrind), deleted, raw: storedRaw, recipeId: existing.id }
    const next = [recipe, ...(stored as Recipe[])]
    const recipes = next.map(migrateGrind)
    const raw = JSON.stringify(next)
    if (saveRecipes(next)) return { recipes, deleted, raw, recipeId: recipe.id }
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

function wouldLoseOpaqueJournalFields(entries: unknown[]): boolean {
  return entries.some(entry => {
    if (retainsOpaqueCupFields(entry, undefined)) return false
    const [projected] = sanitizeData({ logs: [entry] }).logs
    return !retainsOpaqueCupFields(entry, projected ? logForStorage(projected) : undefined)
  })
}

/* Read the original bytes, not the sanitized projection that App renders.
   Invalid JSON is also protected: a failed read must never become an empty save. */
export function readJournalForBackup(): { entries: BrewLog[]; recoveryRaw: null } | { entries: null; recoveryRaw: string } {
  const { raw, entries } = readJournalSource()
  if (raw !== null && (!Array.isArray(entries) || wouldDiscardOpaqueCurveEvidence({ logs: entries }) || wouldLoseOpaqueJournalFields(entries))) {
    return { entries: null, recoveryRaw: raw }
  }
  return { entries: entries as BrewLog[], recoveryRaw: null }
}

export function readProtectedJournal(): string | null {
  return readJournalForBackup().recoveryRaw
}

export function assertLocalJournalWritable(): void {
  if (readProtectedJournal() !== null) throw new Error(LOCAL_JOURNAL_PROTECTED)
}

type StoredLogId = { id: string }
const hasStoredId = (entry: unknown): entry is StoredLogId =>
  !!entry && typeof entry === 'object' && 'id' in entry && typeof entry.id === 'string'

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
    return !!actual && JSON.stringify(actual) === JSON.stringify(displayed) &&
      (log.method !== 'v60' || (sameWaterRecord(current.waterSnapshot, log.waterSnapshot) &&
        sameWaterRecord(current.waterTrialTarget, log.waterTrialTarget)))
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
    if (raw === null) return writeJSON(DKEY, d)

    const logs: unknown = JSON.parse(raw)
    if (!Array.isArray(logs) || !logs.every(log =>
      log !== null && typeof log === 'object' && typeof log.id === 'string')) {
      throw new Error(LOCAL_JOURNAL_PROTECTED)
    }

    const stored = readStoredDeleted()

    if (!d || typeof d !== 'object' || Array.isArray(d) ||
      !Object.values(d).every(value => typeof value === 'number' && Number.isFinite(value))) {
      throw new Error(LOCAL_JOURNAL_PROTECTED)
    }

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
  | { status: 'deleted'; logs: BrewLog[]; deleted: Tombstones }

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
  return { status: 'deleted', logs, deleted }
}

/* id записей: 20 hex-символов из crypto (getRandomValues работает и без https) */
export const uid = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(10)), x => x.toString(16).padStart(2, '0')).join('')

import { assertJournalMutationHeld } from './journalMutation'
import { isEditableBean } from './recordAdmission'
import { stableJson } from './sync/merge'
type MutableRecord = { id: string; createdAt: number; updatedAt?: number }
type RecordMutation<T> = { kind: 'create'; record: T } | { kind: 'edit'; expected: T; record: T }
type RecordMutationResult<T> = { records: T[] } | { error: string }
type RecordDeletionResult<T> =
  | { status: 'failed'; pendingAt?: number }
  | { status: 'marker_only'; deleted: Tombstones }
  | { status: 'deleted'; deleted: Tombstones; records: T[] }

interface RecordSlot<T extends MutableRecord> {
  key: string
  label: string
  read: () => T[]
  write: (rows: T[]) => boolean
  valid: (row: T) => boolean
}

function readStrictRecords<T extends MutableRecord>(key: string, label: string, valid: (row: unknown) => row is T): T[] {
  const raw: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
  if (!Array.isArray(raw)) throw new Error('Исходные данные повреждены: ' + label)
  const ids = new Set<string>()
  for (const row of raw) {
    if (!valid(row) || ids.has(row.id)) throw new Error('Исходные данные повреждены или несовместимы: ' + label)
    ids.add(row.id)
  }
  return raw as T[]
}

export const readStoredBeans = (): BeanProfile[] => readStrictRecords(BKEY, 'зерно', isEditableBean)
const beanSlot: RecordSlot<BeanProfile> = {
  key: BKEY, label: 'зерно', read: readStoredBeans, write: saveBeans,
  valid: isEditableBean,
}
/** Cooperating writers share the journal lock. Conservatively refuse any
 * existing marker until the global identity contract is resolved (#133). */
function mutateRecord<T extends MutableRecord>(slot: RecordSlot<T>, change: RecordMutation<T>): RecordMutationResult<T> {
  try {
    assertJournalMutationHeld()
    const records = slot.read()
    const deleted = readStoredDeleted()
    const record = change.record
    const id = record.id
    const current = records.find(row => row.id === id)
    if (!id || !Number.isSafeInteger(record.createdAt) || record.createdAt <= 0 || !slot.valid(record)) {
      throw new Error('Некорректные данные: ' + slot.label)
    }
    if (Object.hasOwn(deleted, id)) return { error: 'Идентификатор имеет метку удаления. Сохранение остановлено.' }
    let next: T[]
    if (change.kind === 'create') {
      if (current) return { error: 'Идентификатор уже используется.' }
      const updatedAt = Date.now()
      if (!Number.isSafeInteger(updatedAt) || updatedAt <= 0) throw new Error('Некорректное время сохранения.')
      next = [{ ...record, updatedAt }, ...records]
    } else {
      if (!current || change.expected.id !== id || current.createdAt !== record.createdAt ||
          !Number.isSafeInteger(current.updatedAt ?? 0) || stableJson(current) !== stableJson(change.expected)) {
        return { error: 'Запись изменилась. Сохранение остановлено; обновите запись перед повтором.' }
      }
      const previous = current.updatedAt ?? 0
      const updatedAt = Math.max(Date.now(), previous + 1)
      if (!Number.isSafeInteger(updatedAt) || updatedAt <= previous) throw new Error('Некорректное время сохранения.')
      const saved = { ...current, ...record, updatedAt }
      next = records.map(row => row.id === id ? saved : row)
    }
    if (slot.write(next)) return { records: next }
  } catch (error) {
    reportStorageError(slot.key, error)
  }
  return { error: 'Не удалось сохранить данные: ' + slot.label + '. Проверьте хранилище и повторите попытку.' }
}

/** Existing shared wire marker namespace: refuse locally ambiguous identity.
 * This is not global identity validation across devices. */
function assertRecordDeletionIdentity(id: string, ownKey: string): void {
  for (const key of [RKEY, CKEY, BKEY, LKEY, GRIND_CHECKS_KEY, DIAL_IN_PROFILES_KEY]) {
    if (key === ownKey) continue
    const rows: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (!Array.isArray(rows) || !rows.every(row => hasStoredId(row) && !!row.id) ||
        rows.some(row => row.id === id)) {
      throw new Error('Не удалось подтвердить уникальность идентификатора. Удаление остановлено.')
    }
  }
}

function deleteRecord<T extends MutableRecord>(slot: RecordSlot<T>, expected: T, requestedAt: number): RecordDeletionResult<T> {
  try {
    assertJournalMutationHeld()
    const records = slot.read()
    const deleted = readStoredDeleted()
    const id = expected.id
    if (!id || !Number.isSafeInteger(expected.createdAt) || expected.createdAt <= 0 ||
        !Number.isSafeInteger(expected.updatedAt ?? 0) || !Number.isSafeInteger(requestedAt) ||
        requestedAt <= 0) return { status: 'failed' }
    assertRecordDeletionIdentity(id, slot.key)
    const current = records.find(row => row.id === id)
    const old = Object.hasOwn(deleted, id) ? deleted[id] : undefined
    if (!current) {
      return old !== undefined && old >= (expected.updatedAt ?? 0)
        ? { status: 'deleted', deleted, records }
        : { status: 'failed' }
    }
    if (stableJson(current) !== stableJson(expected)) return { status: 'failed' }
    const timestamp = old !== undefined && old >= (current.updatedAt ?? 0)
      ? old : Math.max(requestedAt, current.updatedAt ?? 0, old ?? 0)
    if (!Number.isSafeInteger(timestamp) || timestamp <= 0) return { status: 'failed' }
    if (old !== timestamp && !saveDeleted({ ...deleted, [id]: timestamp })) {
      return { status: 'failed', pendingAt: timestamp }
    }
    const confirmed = readStoredDeleted()
    if (!Object.hasOwn(confirmed, id) || confirmed[id] < timestamp) return { status: 'failed' }
    const next = records.filter(row => row.id !== id)
    if (!slot.write(next)) return { status: 'marker_only', deleted: confirmed }
    return { status: 'deleted', deleted: confirmed, records: next }
  } catch (error) {
    reportStorageError(slot.key, error)
    return { status: 'failed' }
  }
}

export type BeanMutation =
  | { kind: 'create'; bean: BeanProfile }
  | { kind: 'edit'; expected: BeanProfile; bean: BeanProfile }
export type BeanMutationResult = { beans: BeanProfile[] } | { error: string }
export function mutateStoredBean(change: BeanMutation): BeanMutationResult {
  const result = mutateRecord(beanSlot, change.kind === 'create'
    ? { kind: 'create', record: change.bean }
    : { kind: 'edit', expected: change.expected, record: change.bean })
  return 'error' in result ? result : { beans: result.records }
}

export type BeanDeletionResult =
  | { status: 'failed'; pendingAt?: number }
  | { status: 'marker_only'; deleted: Tombstones }
  | { status: 'deleted'; deleted: Tombstones; beans: BeanProfile[] }
export function deleteStoredBean(expected: BeanProfile, requestedAt: number): BeanDeletionResult {
  const result = deleteRecord(beanSlot, expected, requestedAt)
  return result.status === 'deleted'
    ? { status: 'deleted', deleted: result.deleted, beans: result.records }
    : result
}

/* ---------- Снимок для обмена и копии ---------- */

/* Ключи, которые перезаписывает applyLocalData. Сырой baseline ловит запись
   другой вкладки между отправкой запроса и локальным применением. */
export const SYNC_APPLIED_KEYS = [
  RKEY, CKEY, BKEY, LKEY, DKEY, GRIND_CHECKS_KEY, PHOTO_GRIND_PROFILES_KEY, DIAL_IN_PROFILES_KEY,
] as const

const MISSING = '\u0000missing'

export function readAppliedBaseline(): string[] {
  return SYNC_APPLIED_KEYS.map(key => localStorage.getItem(key) ?? MISSING)
}

export function appliedBaselineChanged(baseline: readonly string[]): boolean {
  if (baseline.length !== SYNC_APPLIED_KEYS.length) return true
  return SYNC_APPLIED_KEYS.some((key, index) => (localStorage.getItem(key) ?? MISSING) !== baseline[index])
}

/* Каждая секция читается отдельно. Раздел, который не удалось прочитать
   безопасно, попадает в unreadable, а не подменяется пустым значением:
   иначе битый JSON выглядел бы как «данных нет». */
export function readDataForBackup(): { data: AppData; unreadable: string[] } {
  const unreadable: string[] = []
  const attempt = <T>(label: string, read: () => T, fallback: T): T => {
    try { return read() } catch { unreadable.push(label); return fallback }
  }
  const validRaw = (label: string, key: string, array: boolean): boolean => {
    try {
      const raw = localStorage.getItem(key)
      if (raw === null) return true
      const parsed: unknown = JSON.parse(raw)
      const valid = array
        ? Array.isArray(parsed)
        : !!parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      if (!valid) throw new Error('bad shape')
      return true
    } catch { unreadable.push(label); return false }
  }

  let recipes: Recipe[] = []
  try {
    const list = loadRecipeListSnapshot()
    if (list.raw === undefined) throw new Error('unreadable')
    recipes = list.recipes
  } catch { unreadable.push('рецепты') }
  const sessions = validRaw('каппинги', CKEY, true) ? attempt('каппинги', loadSessions, []) : []
  const beans = validRaw('зерно', BKEY, true) ? attempt('зерно', readStoredBeans, []) : []
  let logs: BrewLog[] = []
  try {
    const journal = readJournalForBackup()
    // Защищённый журнал: prepareLocalBackupDownload отдаст его байт-в-байт.
    if (journal.entries === null) unreadable.push('журнал')
    else logs = journal.entries
  } catch { unreadable.push('журнал') }
  const grindChecks = validRaw('замеры помола', GRIND_CHECKS_KEY, true) ? attempt('замеры помола', loadChecks, []) : []
  const deleted = validRaw('метки удалений', DKEY, false) ? attempt('метки удалений', readStoredDeleted, {}) : {}
  const dialInProfiles = validRaw('dial-in профили', DIAL_IN_PROFILES_KEY, true) ? attempt('dial-in профили', loadDialInProfiles, []) : []
  const photoProfiles = validRaw('фото-профили', PHOTO_GRIND_PROFILES_KEY, true) ? attempt('фото-профили', loadPhotoProfiles, []) : []

  return {
    data: { recipes, sessions, beans, logs, grindChecks, dialInProfiles, photoProfiles, deleted },
    unreadable,
  }
}
