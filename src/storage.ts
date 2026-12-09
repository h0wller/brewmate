import type { BeanProfile, BrewLog, CuppingSession, Recipe } from './types'
import { assertJournalMutationHeld } from './journalMutation'
import { mergeDeleted, sanitizeData, stableJson, wouldDiscardOpaqueCurveEvidence } from './sync/merge'
import { migrateGrind } from './grinders/grind'
import { repeatPlanFromLog } from './brewlog/repeatPlan'
import { logForStorage } from './brewlog/grindSource'
import type { AppData, Tombstones } from './sync/merge'
import { reportStorageError, safeWrite } from './storageError'
import { GRIND_CHECKS_KEY, PHOTO_GRIND_PROFILES_KEY, loadChecks, saveChecks } from './grind/store'
import { GRINDER_KEY } from './grinders/profile'
import { DIAL_IN_PROFILES_KEY } from './beans/dialInProfile'
import { assertExtractionRecordParents, matchesExtractionCup, matchesExtractionRecordCup, mergeExtractionRecords, readExtractionRecords } from './extraction/records'
import type { ExtractionCupAnchor, ExtractionRecord, StagedExtraction } from './extraction/records'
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
  try {
    if (key === RKEY || key === BKEY || key === LKEY || key === DKEY || key === EXTRACTION_RECORDS_KEY) assertJournalMutationHeld()
    return safeWrite(localStorage, key, value)
  } catch (error) {
    reportStorageError(key, error)
    return false
  }
}

/* помол раньше был строкой — старые записи приводим к актуальному виду при чтении */
export const loadRecipes = (): Recipe[] => readList<Recipe>(RKEY).map(migrateGrind)
export const saveRecipes = (r: Recipe[]): boolean => writeJSON(RKEY, r)

/** Strict read at coordinated mutation boundaries: a failed read is not an empty list. */
export function readStoredRecipes(): Recipe[] {
  const raw: unknown = JSON.parse(localStorage.getItem(RKEY) ?? '[]')
  if (!Array.isArray(raw)) throw new Error('Исходные рецепты повреждены.')
  const ids = new Set<string>()
  for (const item of raw) {
    if (!hasStoredId(item) || !item.id || ids.has(item.id)) throw new Error('Исходные рецепты повреждены.')
    ids.add(item.id)
  }
  return raw as Recipe[]
}

export type RecipeMutation =
  | { kind: 'create'; recipe: Recipe }
  | { kind: 'edit'; expected: Recipe; recipe: Recipe }
  | { kind: 'favorite'; expected: Recipe; favorite: boolean }

export type RecipeMutationResult = { recipes: Recipe[] } | { error: string }

/** Ordinary intent, never a whole UI snapshot. Both reads and the write occur
 * under the existing origin-wide lock. A deleted ID cannot become a creation,
 * and an edit of the same version must still match its original content. */
export function mutateStoredRecipe(change: RecipeMutation): RecipeMutationResult {
  try {
    assertJournalMutationHeld()
    const recipes = readStoredRecipes()
    const deleted = readStoredDeleted()
    const id = change.kind === 'create' ? change.recipe.id : change.expected.id
    const current = recipes.find(recipe => recipe.id === id)
    const hasMarker = Object.hasOwn(deleted, id)
    let next: Recipe[]
    if (change.kind === 'create') {
      if (!id || current || hasMarker || !Number.isFinite(change.recipe.createdAt)) {
        return { error: 'Рецепт нельзя создать: идентификатор уже использован или данные некорректны.' }
      }
      const updatedAt = Date.now()
      if (!Number.isFinite(updatedAt)) throw new Error('Некорректное время сохранения.')
      next = [{ ...change.recipe, updatedAt }, ...recipes]
    } else {
      if (!current || (hasMarker && deleted[id] >= (current.updatedAt ?? 0))) {
        return { error: 'Рецепт удалён или не найден. Обновите список; изменения не сохранены.' }
      }
      if (!Number.isFinite(current.createdAt) || !Number.isFinite(current.updatedAt ?? 0) ||
          current.createdAt !== change.expected.createdAt ||
          current.updatedAt !== change.expected.updatedAt ||
          stableJson(migrateGrind(current)) !== stableJson(migrateGrind(change.expected))) {
        return { error: 'Рецепт изменился в другой вкладке. Сохранение остановлено; обновите рецепт перед повтором.' }
      }
      const previous = current.updatedAt ?? 0
      const updatedAt = Math.max(Date.now(), previous + 1)
      if (!Number.isFinite(updatedAt) || updatedAt <= previous) throw new Error('Некорректное время сохранения.')
      if (change.kind === 'edit' &&
          (change.recipe.id !== id || change.recipe.createdAt !== current.createdAt)) {
        return { error: 'Рецепт изменился: не удалось подтвердить идентичность.' }
      }
      const saved = change.kind === 'favorite'
        ? { ...current, favorite: change.favorite, updatedAt }
        : { ...current, ...change.recipe, updatedAt }
      next = recipes.map(recipe => recipe.id === id ? saved : recipe)
    }
    const projection = next.map(migrateGrind)
    if (saveRecipes(next)) return { recipes: projection }
  } catch (error) {
    reportStorageError(RKEY, error)
  }
  return { error: 'Не удалось сохранить рецепт. Проверьте хранилище и повторите попытку.' }
}

export type RecipeDeletionResult =
  | { status: 'failed'; pendingAt?: number }
  | { status: 'marker_only'; deleted: Tombstones }
  | { status: 'deleted'; deleted: Tombstones; recipes: Recipe[] }

/** No entity removal before a confirmed marker. A failed second write leaves
 * the recipe and marker available for retry or a subsequent merge. */
export function deleteRecipeEntry(expected: Recipe, requestedAt: number): RecipeDeletionResult {
  try {
    assertJournalMutationHeld()
    const recipes = readStoredRecipes()
    const previous = readStoredDeleted()
    const current = recipes.find(recipe => recipe.id === expected.id)
    const old = Object.hasOwn(previous, expected.id) ? previous[expected.id] : undefined
    if (!current) {
      return old !== undefined && old >= (expected.updatedAt ?? 0)
        ? { status: 'deleted', deleted: previous, recipes: recipes.map(migrateGrind) }
        : { status: 'failed' }
    }
    if (!Number.isFinite(current.createdAt) || current.createdAt !== expected.createdAt ||
      current.updatedAt !== expected.updatedAt || !Number.isFinite(current.updatedAt ?? 0)) {
      throw new Error('Рецепт изменился в другой вкладке. Обновите страницу.')
    }
    const { entries } = readJournalSource()
    // A shared tombstone must never accidentally target a journal entry.
    if (!Array.isArray(entries) || !entries.every(hasStoredId) ||
      entries.some(entry => entry.id === expected.id)) throw new Error(LOCAL_JOURNAL_PROTECTED)
    const timestamp = old !== undefined && old >= (current.updatedAt ?? 0)
      ? old : Math.max(requestedAt, old ?? 0, current.updatedAt ?? 0)
    if (!Number.isFinite(timestamp)) throw new Error('Некорректное время удаления рецепта.')
    const deleted = { ...previous, [expected.id]: timestamp }
    if (old !== timestamp && !saveDeleted(deleted)) return { status: 'failed', pendingAt: timestamp }
    const confirmed = readStoredDeleted()
    if (!Object.hasOwn(confirmed, expected.id) || confirmed[expected.id] < timestamp) {
      throw new Error('Не удалось подтвердить метку удаления рецепта.')
    }
    const next = recipes.filter(recipe => recipe.id !== expected.id)
    if (!saveRecipes(next)) return { status: 'marker_only', deleted: confirmed }
    return { status: 'deleted', deleted: confirmed, recipes: next.map(migrateGrind) }
  } catch (error) {
    reportStorageError(RKEY, error)
    return { status: 'failed' }
  }
}

export function prependRepeatedRecipe(
  recipe: Recipe, source: BrewLog, localDeleted: Tombstones,
  pendingUnrelated: ReadonlyMap<string, number>,
): { recipes: Recipe[]; deleted: Tombstones } | { error: string } {
  try {
    assertJournalMutationHeld()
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
    // Keep existing records as stored. Cooperating current clients share the
    // same lock; this does not protect against legacy clients ignoring it.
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

function readStrictRecords<T extends MutableRecord>(key: string, label: string): T[] {
  const raw: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
  if (!Array.isArray(raw)) throw new Error('Исходные данные повреждены: ' + label)
  const ids = new Set<string>()
  for (const row of raw) {
    if (!hasStoredId(row) || !row.id || ids.has(row.id)) throw new Error('Исходные данные повреждены: ' + label)
    ids.add(row.id)
  }
  return raw as T[]
}

export const readStoredBeans = (): BeanProfile[] => readStrictRecords(BKEY, 'зерно')
export const readStoredSessions = (): CuppingSession[] => readStrictRecords(CKEY, 'каппинг')

const beanSlot: RecordSlot<BeanProfile> = {
  key: BKEY, label: 'зерно', read: readStoredBeans, write: saveBeans,
  valid: bean => typeof bean.name === 'string',
}
const sessionSlot: RecordSlot<CuppingSession> = {
  key: CKEY, label: 'каппинг', read: readStoredSessions, write: saveSessions,
  valid: session => typeof session.title === 'string' && (session.form === 'sca' || session.form === 'coe') &&
    Array.isArray(session.lots) && session.lots.length > 0 &&
    session.lots.every(lot => hasStoredId(lot) && !!lot.id) &&
    new Set(session.lots.map(lot => lot.id)).size === session.lots.length,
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

export type CuppingMutation = RecordMutation<CuppingSession>
export type CuppingMutationResult = RecordMutationResult<CuppingSession>
export type CuppingDeletionResult = RecordDeletionResult<CuppingSession>
export function mutateStoredSession(change: CuppingMutation): CuppingMutationResult {
  return mutateRecord(sessionSlot, change)
}
export function deleteStoredSession(expected: CuppingSession, requestedAt: number): CuppingDeletionResult {
  return deleteRecord(sessionSlot, expected, requestedAt)
}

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

interface ExtractionSnapshot {
  records?: ExtractionRecord[]
  staged: StagedExtraction
}

function parseExtractionSnapshot(raw: string | null): ExtractionSnapshot {
  if (raw === null) return { staged: new Map() }
  let parsed: unknown
  try { parsed = JSON.parse(raw) }
  catch { throw new Error('Исходные измерения повреждены. Скачайте файл восстановления.') }
  if (Array.isArray(parsed)) return { records: readExtractionRecords(parsed), staged: new Map() }
  const wrapper = parsed as { version?: unknown; records?: unknown; staged?: unknown } | null
  const invalid = () => new Error('Исходные измерения имеют несовместимый формат. Скачайте файл восстановления.')
  if (!wrapper || wrapper.version !== 1 || !Array.isArray(wrapper.records) ||
      !Array.isArray(wrapper.staged) || !wrapper.staged.length || Object.keys(wrapper).length !== 3) throw invalid()
  const pending = wrapper.staged.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object' || !('record' in entry) || !('anchor' in entry) || Object.keys(entry).length !== 2) throw invalid()
    const anchor = entry.anchor as ExtractionCupAnchor | null
    if (anchor !== null && (!anchor || typeof anchor !== 'object' ||
      !Number.isFinite(anchor.createdAt) || !Number.isFinite(anchor.startedAt) || Object.keys(anchor).length !== 2)) throw invalid()
    return { record: entry.record, anchor }
  })
  const standard = wrapper.records
  const records = readExtractionRecords([...standard, ...pending.map(entry => entry.record)]) ?? []
  if (records.length !== standard.length + pending.length) throw invalid()
  const staged = new Map<string, ExtractionCupAnchor | null>()
  pending.forEach(({ anchor }, i) => staged.set(records[standard.length + i].id, anchor))
  return { records, staged }
}

export const readStoredExtractionSnapshot = () => parseExtractionSnapshot(readExtractionSource())

function visibleExtractions(snapshot: ExtractionSnapshot, logs: readonly BrewLog[]): ExtractionRecord[] | undefined {
  if (!snapshot.staged.size) return snapshot.records
  const cups = new Map<string, BrewLog | null>()
  for (const log of logs) cups.set(log.id, cups.has(log.id) ? null : log)
  return snapshot.records?.filter(record => {
    if (!snapshot.staged.has(record.id)) return true
    const parent = cups.get(record.logId)
    return !!parent && matchesExtractionCup(snapshot.staged.get(record.id), parent)
  })
}

export function parseExtractionSource(raw: string | null, logs: readonly BrewLog[]): ExtractionRecord[] | undefined {
  const snapshot = parseExtractionSnapshot(raw)
  assertExtractionRecordParents(snapshot.records ?? [], logs)
  const visible = visibleExtractions(snapshot, logs)
  // Regular backup JSON has no place for unresolved local identity anchors.
  if (visible?.length !== snapshot.records?.length) throw new Error('Не удалось подтвердить связь измерений с чашкой.')
  return snapshot.records
}

export function loadExtractionRecords(): ExtractionRecord[] | undefined {
  try {
    const snapshot = readStoredExtractionSnapshot()
    return snapshot.staged.size ? visibleExtractions(snapshot, readStoredLogs()) : snapshot.records
  } catch { return undefined }
}

function saveExtractionRecords(records: ExtractionRecord[], staged: StagedExtraction): boolean {
  if (!staged.size) return writeJSON(EXTRACTION_RECORDS_KEY, records)
  return writeJSON(EXTRACTION_RECORDS_KEY, {
    version: 1,
    records: records.filter(record => !staged.has(record.id)),
    staged: records.filter(record => staged.has(record.id)).map(record => ({ record, anchor: staged.get(record.id) })),
  })
}

/** Before server pruning, preserve an observation and its witnessed parent in one write.
 * Without parent evidence, record an unknown anchor rather than guessing on retry. */
export function stageExtractionRecords(
  incoming: ExtractionRecord[] | undefined,
  sources?: readonly Pick<AppData, 'logs' | 'extractionRecords'>[],
): boolean {
  assertJournalMutationHeld()
  const stored = readStoredExtractionSnapshot()
  const union = mergeExtractionRecords(stored.records, incoming, [], {})
  if (union === undefined) return true
  const staged = new Map(stored.staged)
  if (sources) {
    const witnesses = new Map<string, ExtractionCupAnchor>()
    for (const source of sources) {
      const cups = new Map(source.logs.map(parent => [parent.id, parent]))
      for (const record of source.extractionRecords ?? []) {
        const parent = cups.get(record.logId)
        if (parent && matchesExtractionRecordCup(record, parent)) {
          witnesses.set(record.id, { createdAt: parent.createdAt, startedAt: parent.startedAt })
        }
      }
    }
    for (const record of incoming ?? []) {
      if (staged.has(record.id)) continue
      staged.set(record.id, witnesses.get(record.id) ?? null)
    }
  }
  return (union.length === stored.records?.length && staged.size === stored.staged.size) || saveExtractionRecords(union, staged)
}

// Prune only after the parent and marker writes; a marker-only deletion still has a parent on disk.
export function pruneStoredExtractionRecords(previousParents: readonly BrewLog[], otherWitnesses: readonly BrewLog[] = []): boolean {
  try {
    assertJournalMutationHeld()
    const { records, staged } = readStoredExtractionSnapshot()
    if (!records?.length) return true
    const { entries } = readJournalSource()
    if (!Array.isArray(entries) || !entries.every(hasStoredId)) throw new Error(LOCAL_JOURNAL_PROTECTED)
    const witnesses = [...previousParents, ...otherWitnesses]
    assertExtractionRecordParents(records, [...entries as BrewLog[], ...witnesses])
    const allowed = mergeExtractionRecords(records, undefined, entries, readStoredDeleted(), witnesses) ?? []
    const ids = new Set(allowed.map(record => record.id))
    const previous = new Map(previousParents.map(log => [log.id, log]))
    // On restart, marker + absence is insufficient to delete the only recovery copy:
    // keep the staged orphan until a matching local parent is witnessed and removed.
    const remaining = records.filter(record => {
      if (ids.has(record.id)) return true
      if (!staged.has(record.id)) return false
      const parent = previous.get(record.logId)
      return !parent || !matchesExtractionCup(staged.get(record.id), parent)
    })
    if (remaining.length === records.length) return true
    const remainingIds = new Set(remaining.map(record => record.id))
    return saveExtractionRecords(remaining, new Map([...staged].filter(([id]) => remainingIds.has(id))))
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
    assertJournalMutationHeld()
    if (!matchesExtractionRecordCup(record, expected) || record.id === record.logId || !readExtractionMeasurement(record.measurement)) {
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
    const stored = readStoredExtractionSnapshot()
    assertExtractionRecordParents(stored.records ?? [], entries.filter(hasStoredId) as BrewLog[])
    if (stored.staged.has(record.id) && !matchesExtractionCup(stored.staged.get(record.id), current)) {
      return { error: 'Не удалось подтвердить связь измерения с чашкой.' }
    }
    const records = mergeExtractionRecords(stored.records, [record], [], {})
    if (records && (records.length === stored.records?.length || saveExtractionRecords(records, stored.staged))) {
      return { records: visibleExtractions({ records, staged: stored.staged }, entries.filter(hasStoredId) as BrewLog[]) ?? [] }
    }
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
    assertJournalMutationHeld()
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
    assertJournalMutationHeld()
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
    assertJournalMutationHeld()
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
    assertJournalMutationHeld()
    assertJournalSnapshot(expected)
    readStoredExtractionSnapshot()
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
  if (!pruneStoredExtractionRecords([log])) return { status: 'deleted', logs, deleted, extractionCleanupPending: true }
  return { status: 'deleted', logs, deleted }
}

/* id записей: 20 hex-символов из crypto (getRandomValues работает и без https) */
export const uid = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(10)), x => x.toString(16).padStart(2, '0')).join('')
