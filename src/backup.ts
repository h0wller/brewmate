import type { BeanProfile, GrinderProfile } from './types'
import { stableJson, wouldDiscardOpaqueCurveEvidence } from './sync/merge'
import type { AppData } from './sync/merge'
import { readProtectedJournal, readStoredDeleted } from './storage'
import { hasCalibration, sanitizeProfile } from './grinders/profile'
import { sanitizeDialInProfiles, upsertDialInProfile } from './beans/dialInProfile'
import type { DialInProfile } from './beans/dialInProfile'
import { logForStorage } from './brewlog/grindSource'

/* Файл резервной копии: все данные для синхронизации + «Моя кофемолка» (она в синхронизацию не входит,
   но терять её при переезде на новый телефон не нужно) */
export function makeBackup(
  data: AppData,
  profile: GrinderProfile,
  exportedAt = new Date().toISOString(),
  dialInProfiles?: DialInProfile[],
) {
  return { app: 'brewmate', version: 1, exportedAt, ...data, logs: data.logs.map(logForStorage), grinderProfile: profile, dialInProfiles: sanitizeDialInProfiles(dialInProfiles ?? data.dialInProfiles) }
}

/** Never replace a possibly unsaved edit with the older persisted revision. */
export function assertBeanBackupSnapshotContainsDrafts(rendered: BeanProfile[], stored: BeanProfile[]): void {
  const byId = new Map(stored.map(bean => [bean.id, bean]))
  for (const bean of rendered) {
    const disk = byId.get(bean.id)
    const renderedRevision = bean.updatedAt ?? 0
    const diskRevision = disk?.updatedAt ?? 0
    if (!disk || renderedRevision > diskRevision ||
      (renderedRevision === diskRevision && stableJson(bean) !== stableJson(disk))) {
      throw new Error('Перед импортом сохраните изменения о зерне. Данные в открытой вкладке и хранилище не совпадают; импорт остановлен до записи.')
    }
  }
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
  if (wouldDiscardOpaqueCurveEvidence(raw)) {
    throw new Error(
      'Повреждённая точка кривой содержит provenance неизвестной версии. ' +
      'Импорт остановлен до сохранения данных. Сохраните исходный файл и обновите приложение на совместимую версию.',
    )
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
  if (!memoryOnly) {
    let raw: string | null = null
    try { raw = readProtectedJournal() }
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

  let backupData = data
  if (fromMemory) {
    // Rejected optimistic deletions must never propagate to another client
    // through an emergency memory export.
    try {
      backupData = { ...data, deleted: readStoredDeleted() }
      notice += ' Включены только сохранённые метки удаления; несохранённые метки исключены.'
    } catch {
      backupData = { ...data, deleted: {} }
      notice += ' Сохранённые метки удаления недоступны или повреждены: метки удаления не включены, копия неполная.'
    }
  }

  const backup = makeBackup(backupData, profile, exportedAt, dialInProfiles)
  return {
    filename: fromMemory ? `brewmate-memory-${exportedAt.slice(0, 10)}.json` : backupFileName(backup.exportedAt),
    text: JSON.stringify(backup, null, 2),
    notice,
    recovery: false,
  }
}
