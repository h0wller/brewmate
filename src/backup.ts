import type { GrinderProfile } from './types'
import { assertRecordCollections } from './recordAdmission'
import { wouldDiscardOpaqueCurveEvidence } from './sync/merge'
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


export function parseBackupJson(text: string): unknown {
  const raw: unknown = JSON.parse(text)
  if (raw !== null && typeof raw === 'object' && Object.hasOwn(raw, 'rawExtractionRecordsRecovery')) {
    throw new Error(
      'Файл содержит необработанные измерения экстракции. Обычный импорт не может восстановить их. ' +
      'Импорт остановлен до сохранения данных. Сохраните исходный файл для восстановления.',
    )
  }
  if (wouldDiscardOpaqueCurveEvidence(raw)) {
    throw new Error(
      'Повреждённая точка кривой содержит provenance неизвестной версии. ' +
      'Импорт остановлен до сохранения данных. Сохраните исходный файл и обновите приложение на совместимую версию.',
    )
  }
  assertRecordCollections(raw)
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
      ? 'Копия из памяти. Необработанные измерения включены отдельно для восстановления; обычный импорт их не применяет.'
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
  return {
    filename: fromMemory ? `brewmate-memory-${exportedAt.slice(0, 10)}.json` : backupFileName(backup.exportedAt),
    text: JSON.stringify(extractionRecovery === null ? backup : { ...backup, rawExtractionRecordsRecovery: extractionRecovery }, null, 2),
    notice,
    recovery: false,
  }
}
