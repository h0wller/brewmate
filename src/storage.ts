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
export const LOCAL_JOURNAL_PROTECTED = 'Исходный журнал содержит повреждённые или несовместимые данные (в том числе provenance неизвестной версии). Запись журнала и меток удаления остановлена. Скачайте исходный журнал и обновите приложение на совместимую версию.'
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
export const saveDeleted = (d: Tombstones): boolean => writeJournalData(DKEY, d)

/* id записей: 20 hex-символов из crypto (getRandomValues работает и без https) */
export const uid = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(10)), x => x.toString(16).padStart(2, '0')).join('')
