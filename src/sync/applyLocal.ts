import {
  pruneStoredExtractionRecords, readStoredDeleted, readStoredExtractionRecords, readStoredLogs,
  saveBeans, saveDeleted, saveLogs, saveRecipes, saveSessions, stageExtractionRecords,
} from '../storage'
import { saveChecks, savePhotoProfiles } from '../grind/store'
import { saveDialInProfiles } from '../beans/dialInProfile'
import { saveProfile } from '../grinders/profile'
import { runStorageWrites } from '../storageError'
import { assertExtractionCupIdentity, emptyData, mergeData } from './merge'
import type { AppData } from './merge'
import type { BrewLog, GrinderProfile } from '../types'
import { mergeExtractionRecords } from '../extraction/records'

/** Journal changes are acknowledged synchronously. Never send a stale render,
 * permissive read fallback or optimistic deletion marker across this boundary. */
export function readLocalSyncData(data: AppData): AppData {
  return { ...data, logs: readStoredLogs(), deleted: readStoredDeleted(), extractionRecords: readStoredExtractionRecords() }
}

export function mergeLocalBackup(local: AppData, incoming: AppData): AppData {
  const current = readLocalSyncData(local)
  const merged = mergeData(current, incoming)
  // Keep the unpruned union until the imported marker and journal writes succeed.
  return { ...merged, extractionRecords: mergeExtractionRecords(current.extractionRecords, incoming.extractionRecords, [], {}) }
}

/* Локальная запись синхронизированных или импортированных данных.
   Не атомарно: при сбое часть ключей уже записана, поэтому при непустом списке
   вызывающий не сообщает об успехе и не применяет данные в интерфейсе. */
export function applyLocalData(d: AppData & { prunedExtractionParents?: BrewLog[] }, restored?: GrinderProfile): string[] {
  // Reconcile journal/markers again after the network round trip. A newer
  // surviving cup or a confirmed deletion may not be in the response snapshot.
  const current = readLocalSyncData(emptyData())
  if (d.prunedExtractionParents && current.extractionRecords) {
    assertExtractionCupIdentity(current.extractionRecords, d.prunedExtractionParents, current.logs)
  }
  const { logs, deleted } = mergeData(
    current,
    { ...emptyData(), logs: d.logs, deleted: d.deleted, extractionRecords: d.extractionRecords },
  )
  const extraction = 'измерения экстракции'
  if (!stageExtractionRecords(d.extractionRecords)) return [extraction]
  let markerSaved = false
  let journalSaved = false
  return runStorageWrites([
    { key: 'рецепты', write: () => saveRecipes(d.recipes) },
    { key: 'каппинги', write: () => saveSessions(d.sessions) },
    { key: 'зерно', write: () => saveBeans(d.beans) },
    { key: 'метки удалений', write: () => (markerSaved = saveDeleted(deleted)) },
    { key: 'журнал', write: () => (journalSaved = markerSaved && saveLogs(logs)) },
    { key: extraction, write: () => !journalSaved || pruneStoredExtractionRecords() },
    { key: 'замеры помола', write: () => saveChecks(d.grindChecks) },
    { key: 'dial-in профили', write: () => saveDialInProfiles(d.dialInProfiles) },
    { key: 'фото-профили', write: () => savePhotoProfiles(d.photoProfiles) },
    ...(restored ? [{ key: 'профиль кофемолки', write: () => saveProfile(restored) }] : []),
  ])
}
