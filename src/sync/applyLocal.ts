import {
  pruneStoredExtractionRecords, readStoredDeleted, readStoredExtractionSnapshot, readStoredLogs, readStoredRecipes, readStoredBeans, readStoredSessions,
  saveBeans, saveDeleted, saveLogs, saveRecipes, saveSessions, stageExtractionRecords,
} from '../storage'
import { saveChecks, savePhotoProfiles } from '../grind/store'
import { saveDialInProfiles } from '../beans/dialInProfile'
import { saveProfile } from '../grinders/profile'
import { runStorageWrites } from '../storageError'
import { emptyData, mergeData } from './merge'
import { migrateGrind } from '../grinders/grind'
import type { AppData, LocalSyncData } from './merge'
import type { GrinderProfile } from '../types'
import { mergeExtractionRecords } from '../extraction/records'
import { assertRecordCollections } from '../recordAdmission'

/** Journal changes are acknowledged synchronously. Never send a stale render,
 * permissive read fallback or optimistic deletion marker across this boundary. */
export function readLocalSyncData(data: AppData): LocalSyncData {
  const { records, staged } = readStoredExtractionSnapshot()
  return { ...data, recipes: readStoredRecipes().map(migrateGrind), logs: readStoredLogs(), deleted: readStoredDeleted(), extractionRecords: records, stagedExtraction: staged }
}

export function mergeLocalBackup(local: AppData, incoming: AppData): AppData {
  const current = readLocalSyncData(local)
  const merged = mergeData(current, incoming, current.stagedExtraction)
  // Keep the unpruned union until the imported marker and journal writes succeed.
  return { ...merged, extractionRecords: mergeExtractionRecords(current.extractionRecords, incoming.extractionRecords, [], {}) }
}

/* Локальная запись синхронизированных или импортированных данных.
   Не атомарно: при сбое часть ключей уже записана, поэтому при непустом списке
   вызывающий не сообщает об успехе и не применяет данные в интерфейсе. */
// Import callers pass original parent witnesses only after mergeLocalBackup
// validates the incoming backup under the same journal mutation lock.
export function applyLocalData(d: AppData, restored?: GrinderProfile, importedParents: readonly AppData['logs'][number][] = []): string[] {
  // Reconcile journal/markers again after the network round trip. A newer
  // surviving cup or a confirmed deletion may not be in the response snapshot.
  assertRecordCollections(d)
  readStoredBeans()
  readStoredSessions()
  const current = readLocalSyncData(emptyData())
  const { recipes, logs, deleted } = mergeData(
    current,
    { ...emptyData(), recipes: d.recipes, logs: d.logs, deleted: d.deleted, extractionRecords: d.extractionRecords },
    current.stagedExtraction,
  )
  const extraction = 'измерения экстракции'
  if (!stageExtractionRecords(d.extractionRecords)) return [extraction]
  let markerSaved = false
  let journalSaved = false
  return runStorageWrites([
    { key: 'метки удалений', write: () => (markerSaved = saveDeleted(deleted)) },
    { key: 'рецепты', write: () => markerSaved && saveRecipes(recipes) },
    { key: 'каппинги', write: () => markerSaved && saveSessions(d.sessions) },
    { key: 'зерно', write: () => markerSaved && saveBeans(d.beans) },
    { key: 'журнал', write: () => (journalSaved = markerSaved && saveLogs(logs)) },
    { key: extraction, write: () => !journalSaved || pruneStoredExtractionRecords(current.logs, [...d.logs, ...importedParents]) },
    { key: 'замеры помола', write: () => saveChecks(d.grindChecks) },
    { key: 'dial-in профили', write: () => saveDialInProfiles(d.dialInProfiles) },
    { key: 'фото-профили', write: () => savePhotoProfiles(d.photoProfiles) },
    ...(restored ? [{ key: 'профиль кофемолки', write: () => saveProfile(restored) }] : []),
  ])
}
