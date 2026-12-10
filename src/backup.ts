import type { GrinderProfile } from './types'
import { assertRecordCollections } from './recordAdmission'
import { sanitizeData, wouldDiscardOpaqueCurveEvidence } from './sync/merge'
import { readExtractionRecords } from './extraction/records'
import type { AppData, LocalSyncData } from './sync/merge'
import { parseExtractionSource, readExtractionSource, readJournalForBackup, readStoredDeleted, readStoredRecipes } from './storage'
import { GRINDER_KEY, hasCalibration, sanitizeProfile } from './grinders/profile'
import { readProfileSnapshot } from './grinders/profileCommit'
import { sanitizeDialInProfiles, upsertDialInProfile } from './beans/dialInProfile'
import type { DialInProfile } from './beans/dialInProfile'
import { logForStorage } from './brewlog/grindSource'

/* Файл резервной копии: все данные для синхронизации + «Моя кофемолка» (она в синхронизацию не входит,
   но терять её при переезде на новый телефон не нужно) */
export function makeBackup(
  data: LocalSyncData,
  profile: GrinderProfile,
  exportedAt = new Date().toISOString(),
  dialInProfiles?: DialInProfile[],
) {
  const { stagedExtraction: _local, ...publicData } = data
  return { app: 'brewmate', version: 1, exportedAt, ...publicData, logs: data.logs.map(logForStorage), grinderProfile: profile, dialInProfiles: sanitizeDialInProfiles(dialInProfiles ?? data.dialInProfiles) }
}

/** Import-only check: differing creation times are not ordinary edits.
 * Legacy missing or equal times do not establish identity; preserve existing merge behavior. */
export function assertNoLiveBeanBackupCollision(local: AppData, incoming: AppData): void {
  const anchoredLiveBean = (data: AppData, bean: AppData['beans'][number]) =>
    Number.isSafeInteger(bean.createdAt) && bean.createdAt > 0 &&
    (!Object.hasOwn(data.deleted, bean.id) || (bean.updatedAt ?? 0) > data.deleted[bean.id])

  const localCreationTimes = new Map<string, Set<number>>()
  for (const bean of local.beans) {
    if (!anchoredLiveBean(local, bean)) continue
    const seen = localCreationTimes.get(bean.id)
    if (seen) seen.add(bean.createdAt)
    else localCreationTimes.set(bean.id, new Set([bean.createdAt]))
  }
  for (const bean of incoming.beans) {
    const seen = localCreationTimes.get(bean.id)
    if (seen && anchoredLiveBean(incoming, bean) && (seen.size !== 1 || !seen.has(bean.createdAt))) {
      throw new Error('В копиях найдены разные записи о зерне с одинаковым ID. Импорт остановлен до записи. Сохраните обе копии.')
    }
  }
}

export function dialInProfilesToRestore(raw: unknown, current: DialInProfile[]): DialInProfile[] {
  const root = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const incoming = sanitizeDialInProfiles(root.dialInProfiles)
  return incoming.reduce((profiles, item) => upsertDialInProfile(profiles, item), sanitizeDialInProfiles(current))
}

export const hasProfile = (p: GrinderProfile): boolean => Boolean(p.grinder) || hasCalibration(p)

/* Кофемолку из файла берём, только если на этом устройстве своя ещё не настроена: настроенную не затираем */
export function profileToRestore(raw: unknown, current: GrinderProfile): GrinderProfile | null {
  if (hasProfile(current)) return null
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  if (!r.grinderProfile || typeof r.grinderProfile !== 'object') return null
  const p = sanitizeProfile(r.grinderProfile)
  return hasProfile(p) ? p : null
}

export const backupFileName = (exportedAt: string) => `brewmate-${exportedAt.slice(0, 10)}.json`


const backupCollections = ['recipes', 'sessions', 'beans', 'logs', 'grindChecks', 'dialInProfiles', 'photoProfiles'] as const
const backupV2PayloadKeys = new Set<string>([
  'app', 'version', 'exportedAt', 'grinderProfile', 'deleted', 'extractionRecords', ...backupCollections,
])
const isJsonObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

function incompatibleBackup(): never {
  throw new Error('Несовместимый формат резервной копии. Импорт остановлен до сохранения данных. Сохраните исходный файл и откройте его в совместимой версии BrewMate.')
}

function unresolvedRecovery(): never {
  throw new Error('Копия содержит необработанные данные восстановления измерений. Обычный импорт остановлен до сохранения данных. Сохраните исходный файл для восстановления.')
}

/** The outer version is a FILE boundary, not a localStorage or sync version.
 * Never mirror known collections at the root: tested legacy clients would
 * accept those collections, discard the observations, and report success.
 * Legacy flat v1 and unversioned imports retain their existing reader.
 */
function unwrapBackupFile(raw: unknown): unknown {
  if (!isJsonObject(raw)) return raw
  if (Object.hasOwn(raw, 'rawExtractionRecordsRecovery')) return unresolvedRecovery()
  if (!Object.hasOwn(raw, 'payload') && (!Object.hasOwn(raw, 'version') || raw.version === 1)) return raw

  if (raw.app !== 'brewmate' || raw.version !== 2 ||
      Object.keys(raw).length !== 3 || !Object.hasOwn(raw, 'payload') ||
      !Object.hasOwn(raw, 'app') || !Object.hasOwn(raw, 'version') ||
      !isJsonObject(raw.payload)) return incompatibleBackup()
  const payload = raw.payload
  if (Object.hasOwn(payload, 'rawExtractionRecordsRecovery')) return unresolvedRecovery()
  if (payload.app !== 'brewmate' || payload.version !== 1 ||
      Object.keys(payload).some(key => !backupV2PayloadKeys.has(key)) ||
      typeof payload.exportedAt !== 'string' || !payload.exportedAt ||
      !backupCollections.every(key => Object.hasOwn(payload, key) && Array.isArray(payload[key])) ||
      !isJsonObject(payload.grinderProfile) || !isJsonObject(payload.deleted) ||
      !Object.values(payload.deleted).every(value => typeof value === 'number' && Number.isFinite(value))) {
    return incompatibleBackup()
  }
  // Validate the immutable envelope, not the interpretation of future measurements.
  // Leave raw nested payloads unchanged; the existing merge boundary checks identity.
  try {
    if (!readExtractionRecords(payload.extractionRecords)?.length) return incompatibleBackup()
  } catch { return incompatibleBackup() }
  return payload
}

export function parseBackupJson(text: string): unknown {
  const file: unknown = JSON.parse(text)
  const raw = unwrapBackupFile(file)
  if (wouldDiscardOpaqueCurveEvidence(raw)) {
    throw new Error(
      'Повреждённая точка кривой содержит provenance неизвестной версии. ' +
      'Импорт остановлен до сохранения данных. Сохраните исходный файл и обновите приложение на совместимую версию.',
    )
  }
  assertRecordCollections(raw)
  // Do not admit a complete v2 archive if the ordinary reader would
  // silently discard any collection row. Compare counts, not field equality:
  // supported legacy migrations and optional-field cleanup remain permitted.
  // Keep the existing opaque-curve refusal above and the v1 reader unchanged.
  if (isJsonObject(file) && file.version === 2 && isJsonObject(raw)) {
    let projected: AppData
    try { projected = sanitizeData(raw) }
    catch { return incompatibleBackup() }
    if (backupCollections.some(key => !Array.isArray(raw[key]) || projected[key].length !== raw[key].length)) {
      return incompatibleBackup()
    }
  }
  return raw
}


/* A protected journal is exported byte-for-byte, not reserialized as a full backup.
   The separate memory copy can preserve unsaved UI work but is not a recovery file. */
export function prepareLocalBackupDownload(
  data: AppData,
  profile: GrinderProfile,
  exportedAt = new Date().toISOString(),
  dialInProfiles?: DialInProfile[],
  memoryOnly = false,
) {
  let fromMemory = memoryOnly
  let notice = memoryOnly
    ? 'Копия из памяти: журнал может содержать несохранённые изменения. Храните отдельно исходный файл журнала.'
    : 'Резервная копия скачана.'
  const backupData: AppData = { ...data, extractionRecords: undefined }
  if (!memoryOnly) {
    let raw: string | null = null
    try {
      const source = readJournalForBackup()
      if ('logs' in source) backupData.logs = source.logs
      else raw = source.protectedRaw
    }
    catch {
      fromMemory = true
      notice = 'Скачана копия из памяти. Исходный журнал недоступен для чтения; полнота копии не подтверждена.'
    }
    if (raw !== null) {
      return {
        filename: `brewmate-journal-recovery-${exportedAt.slice(0, 10)}.json`,
        text: raw,
        notice: 'Скачан исходный журнал без изменений. Это файл восстановления журнала, не полная резервная копия. Не удаляйте его; для других данных скачайте отдельную копию из памяти.',
        recovery: true,
      }
    }
  }

  if (!memoryOnly) {
    try { backupData.recipes = readStoredRecipes() }
    catch {
      fromMemory = true
      notice = 'Скачана копия из памяти. Сохранённые рецепты недоступны; полнота копии не подтверждена. ' + notice
    }
  }

  let extractionRaw: string | null = null
  let extractionRecovery: string | null = null
  try {
    extractionRaw = readExtractionSource()
    backupData.extractionRecords = parseExtractionSource(extractionRaw, backupData.logs)
  } catch {
    if (extractionRaw !== null && !memoryOnly) {
      return {
        filename: `brewmate-extraction-recovery-${exportedAt.slice(0, 10)}.json`,
        text: extractionRaw,
        notice: 'Скачаны исходные измерения без изменений. Это файл восстановления, не полная резервная копия.',
        recovery: true,
      }
    }
    extractionRecovery = extractionRaw
    fromMemory = true
    notice = extractionRecovery !== null
      ? 'Копия из памяти. Необработанные измерения включены отдельно для восстановления; обычный импорт этого файла недоступен.'
      : 'Копия из памяти. Исходные измерения недоступны; полнота копии не подтверждена.'
  }
  // An unconfirmed marker exported today could delete measurements tomorrow.
  try {
    backupData.deleted = readStoredDeleted()
    if (fromMemory) notice += ' Включены только сохранённые метки удаления; несохранённые метки исключены.'
  } catch {
    backupData.deleted = {}
    fromMemory = true
    notice = 'Скачана неполная копия. ' + notice + ' Сохранённые метки удаления недоступны или повреждены: метки удаления не включены.'
  }

  // Profile is device-local. Ordinary export must use committed bytes, not
  // a stale App projection. Keep earlier journal/extraction recovery paths.
  let exportProfile = profile
  if (!memoryOnly) {
    try { exportProfile = readProfileSnapshot().profile }
    catch {
      let rawProfile: string | null = null
      try { rawProfile = localStorage.getItem(GRINDER_KEY) } catch { /* inaccessible */ }
      if (rawProfile !== null) return {
        filename: `brewmate-grinder-recovery-${exportedAt.slice(0, 10)}.raw.txt`,
        text: rawProfile,
        notice: 'Скачан исходный профиль кофемолки без изменений. Это не полная резервная копия; сохраните остальные данные отдельной копией из памяти.',
        recovery: true,
      }
      fromMemory = true
      notice = 'Скачана неполная копия из памяти. Сохранённый профиль кофемолки недоступен. ' + notice
    }
  }
  const backup = makeBackup(backupData, exportProfile, exportedAt, dialInProfiles)
  const payload = extractionRecovery === null ? backup : { ...backup, rawExtractionRecordsRecovery: extractionRecovery }
  const needsV2 = !!backup.extractionRecords?.length || extractionRecovery !== null
  const file = needsV2 ? { app: 'brewmate', version: 2, payload } : payload
  if (needsV2) notice += ' Сохраните исходный файл; открывайте его только в совместимой версии BrewMate.'
  return {
    filename: fromMemory ? `brewmate-memory-${exportedAt.slice(0, 10)}.json` : backupFileName(backup.exportedAt),
    text: JSON.stringify(file, null, 2),
    notice,
    recovery: false,
  }
}
