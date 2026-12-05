import type { BeanProfile, BrewLog, CuppingSession, Recipe } from './types'
import { sanitizeData, wouldDiscardOpaqueCurveEvidence } from './sync/merge'
import { migrateGrind } from './grinders/grind'
import type { Tombstones } from './sync/merge'
import { reportStorageError, safeWrite } from './storageError'
import { GRIND_CHECKS_KEY, PHOTO_GRIND_PROFILES_KEY, loadChecks, saveChecks } from './grind/store'
import { GRINDER_KEY } from './grinders/profile'
import { DIAL_IN_PROFILES_KEY } from './beans/dialInProfile'

const RKEY = 'brewmate.recipes.v1'
const CKEY = 'brewmate.cupping.v1'
const BKEY = 'brewmate.beans.v1'
const LKEY = 'brewmate.logs.v1'
const DKEY = 'brewmate.deleted.v1'

/* ключи с пользовательскими данными (без ключей AI и синхронизации — там секреты) */
export const DATA_KEYS = [RKEY, CKEY, BKEY, LKEY, DKEY, GRIND_CHECKS_KEY, PHOTO_GRIND_PROFILES_KEY, DIAL_IN_PROFILES_KEY, GRINDER_KEY]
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

export const loadSessions = (): CuppingSession[] => readList<CuppingSession>(CKEY)
export const saveSessions = (s: CuppingSession[]): boolean => writeJSON(CKEY, s)

export const loadBeans = (): BeanProfile[] => readList<BeanProfile>(BKEY)
export const saveBeans = (b: BeanProfile[]): boolean => writeJSON(BKEY, b)

export const loadLogs = (): BrewLog[] => sanitizeData({ logs: readList<BrewLog>(LKEY) }).logs
export const LOCAL_JOURNAL_PROTECTED = 'Исходный журнал содержит повреждённые или несовместимые данные (в том числе provenance неизвестной версии). Запись журнала и изменение его меток удаления остановлены. Остальные изменения могли сохраниться. Скачайте исходный журнал и обновите приложение на совместимую версию.'
export const LOCAL_JOURNAL_UNREADABLE = 'Не удалось прочитать исходный журнал. Запись журнала и меток удаления остановлена до восстановления доступа к хранилищу.'

/* Read the original bytes, not the sanitized projection that App renders.
   Invalid JSON is also protected: a failed read must never become an empty save. */
export function readProtectedJournal(): string | null {
  let raw: string | null
  try { raw = localStorage.getItem(LKEY) }
  catch { throw new Error(LOCAL_JOURNAL_UNREADABLE) }
  if (raw === null) return null
  let logs: unknown
  try { logs = JSON.parse(raw) }
  catch { return raw }
  return !Array.isArray(logs) || wouldDiscardOpaqueCurveEvidence({ logs }) ? raw : null
}

export function assertLocalJournalWritable(): void {
  if (readProtectedJournal() !== null) throw new Error(LOCAL_JOURNAL_PROTECTED)
}

function writeJournalData(key: string, value: unknown): boolean {
  try {
    assertLocalJournalWritable()
    return writeJSON(key, value)
  } catch (error) {
    reportStorageError(key, error)
    return false
  }
}

export const saveLogs = (l: BrewLog[]): boolean => writeJournalData(LKEY, l)

export const loadDeleted = (): Tombstones => {
  try { return sanitizeData({ deleted: JSON.parse(localStorage.getItem(DKEY) ?? 'null') }).deleted }
  catch { return {} }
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

    const stored: unknown = JSON.parse(localStorage.getItem(DKEY) ?? '{}')
    if (!stored || typeof stored !== 'object' || Array.isArray(stored) ||
      !Object.values(stored).every(value => typeof value === 'number' && Number.isFinite(value))) {
      throw new Error(LOCAL_JOURNAL_PROTECTED)
    }

    const previous = new Map(Object.entries(stored as Tombstones))
    const next = new Map(Object.entries(d))
    let blocked = false
    for (const log of logs) {
      const id: string = log.id
      if (previous.get(id) === next.get(id) && previous.has(id) === next.has(id)) continue
      blocked = true
      if (previous.has(id)) next.set(id, previous.get(id)!)
      else next.delete(id)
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

/* id записей: 20 hex-символов из crypto (getRandomValues работает и без https) */
export const uid = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(10)), x => x.toString(16).padStart(2, '0')).join('')
