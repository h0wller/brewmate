import { hasPrototypeRecordId } from './sync/merge'
import type { AppData } from './sync/merge'
import type { Recipe } from './types'
import { assertCuppingWritable, CKEY, LOCAL_JOURNAL_PROTECTED, loadRecipeListSnapshot, loadSessions, readStoredBeans, readStoredDeleted, readJournalForBackup } from './storage'
import { assertGrindChecksWritable, assertPhotoProfilesWritable, GRIND_CHECKS_KEY, PHOTO_GRIND_PROFILES_KEY, loadChecks, loadPhotoProfiles } from './grind/store'
import { DIAL_IN_PROFILES_KEY, sanitizeDialInProfiles } from './beans/dialInProfile'
import { assertProfileWritable, GRINDER_KEY, loadProfile } from './grinders/profile'
import { hasHiddenGrindFields } from './recipeListStorage'
import { prepareLocalBackupDownload } from './backup'
import type { GrinderProfile } from './types'

const RKEY = 'brewmate.recipes.v1'
export const APPLIED_KEYS = [RKEY, CKEY, 'brewmate.beans.v1', 'brewmate.logs.v1', 'brewmate.deleted.v1',
  GRIND_CHECKS_KEY, PHOTO_GRIND_PROFILES_KEY, DIAL_IN_PROFILES_KEY] as const
const readBaseline = (keys: readonly string[]) => keys.map(key => localStorage.getItem(key))
export const appliedBaselineChanged = (baseline: readonly (string | null)[]) =>
  baseline.length !== APPLIED_KEYS.length || APPLIED_KEYS.some((key, index) => localStorage.getItem(key) !== baseline[index])

/* The display projection is not a warrant to drop malformed stored records. */
export function strictRecipes(backup = false): Recipe[] {
  const snapshot = loadRecipeListSnapshot()
  if (snapshot.raw === undefined) throw new Error('Не удалось прочитать рецепты. Данные не перезаписаны.')
  const raw: unknown = JSON.parse(snapshot.raw ?? '[]')
  if (!Array.isArray(raw) || raw.some(row => !row || typeof row.id !== 'string' || !row.id) ||
    new Set(raw.map(row => row.id)).size !== raw.length) throw new Error('Исходные рецепты повреждены. Данные не перезаписаны.')
  if (!backup && snapshot.recipes.some(row => hasHiddenGrindFields(snapshot.raw, row.id))) throw new Error('В рецептах содержатся неизвестные данные помола. Обмен остановлен; скачайте копию.')
  return backup ? raw as Recipe[] : snapshot.recipes
}

/* Only used by synchronous capture under the journal gate; check the witness
   before and after the readers. The gate only serializes cooperating contexts. */
export function captureJournalSnapshot(assertBeansIdle: () => void, backup = false) {
  assertBeansIdle()
  const baseline = readBaseline(APPLIED_KEYS)
  const journal = readJournalForBackup()
  if (journal.entries === null) throw new Error(LOCAL_JOURNAL_PROTECTED)
  assertCuppingWritable(); assertGrindChecksWritable(); assertPhotoProfilesWritable()
  const dialRaw: unknown = JSON.parse(localStorage.getItem(DIAL_IN_PROFILES_KEY) ?? '[]')
  if (!Array.isArray(dialRaw) || dialRaw.some(row => sanitizeDialInProfiles([row]).length !== 1)) throw new Error('Исходные dial-in профили повреждены. Данные не перезаписаны.')
  const data: AppData = {
    recipes: strictRecipes(backup), sessions: loadSessions(), beans: readStoredBeans(), logs: journal.entries,
    grindChecks: loadChecks(), photoProfiles: loadPhotoProfiles(), dialInProfiles: sanitizeDialInProfiles(dialRaw), deleted: readStoredDeleted(),
  }
  // data.deleted is already sanitized, which silently drops a "__proto__" marker: check the raw bytes.
  if (!backup && hasPrototypeRecordId({ deleted: JSON.parse(localStorage.getItem('brewmate.deleted.v1') ?? '{}') })) {
    throw new Error('В локальных метках удаления есть несовместимый идентификатор. Обмен остановлен до записи.')
  }
  if (appliedBaselineChanged(baseline)) throw new Error('Данные изменились во время чтения. Повторите действие.')
  return { data, baseline }
}

export function captureFreshProfile(): GrinderProfile {
  const raw = localStorage.getItem(GRINDER_KEY)
  assertProfileWritable()
  const profile = loadProfile()
  if (localStorage.getItem(GRINDER_KEY) !== raw) throw new Error('Профиль кофемолки изменился. Повторите действие.')
  return profile
}

/* Preserve protected journal recovery and the explicitly-labelled memory copy.
   Never synthesize empty sections and then present them as a full backup. */
export function prepareFreshBackup(memory: AppData, profile: GrinderProfile, memoryOnly = false) {
  if (memoryOnly) return prepareLocalBackupDownload(memory, profile, undefined, memory.dialInProfiles, true)
  let journal
  try { journal = readJournalForBackup() }
  catch { return prepareLocalBackupDownload(memory, profile, undefined, memory.dialInProfiles) }
  if (journal.recoveryRaw !== null) return prepareLocalBackupDownload(memory, profile)
  // A backup is of confirmed persisted records, even with an unsaved bean draft.
  const snapshot = captureJournalSnapshot(() => {}, true)
  const profileRaw = localStorage.getItem(GRINDER_KEY)
  const currentProfile = captureFreshProfile()
  const result = prepareLocalBackupDownload(snapshot.data, currentProfile, undefined, snapshot.data.dialInProfiles)
  if (appliedBaselineChanged(snapshot.baseline) || localStorage.getItem(GRINDER_KEY) !== profileRaw) throw new Error('Данные изменились во время создания копии. Повторите действие.')
  return result
}
