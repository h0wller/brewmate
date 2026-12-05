import type { GrinderProfile } from './types'
import { wouldDiscardOpaqueCurveEvidence } from './sync/merge'
import type { AppData } from './sync/merge'
import { readProtectedJournal } from './storage'
import { hasCalibration, sanitizeProfile } from './grinders/profile'
import { sanitizeDialInProfiles, upsertDialInProfile } from './beans/dialInProfile'
import type { DialInProfile } from './beans/dialInProfile'

/* Файл резервной копии: все данные для синхронизации + «Моя кофемолка» (она в синхронизацию не входит,
   но терять её при переезде на новый телефон не нужно) */
export function makeBackup(
  data: AppData,
  profile: GrinderProfile,
  exportedAt = new Date().toISOString(),
  dialInProfiles?: DialInProfile[],
) {
  return { app: 'brewmate', version: 1, exportedAt, ...data, grinderProfile: profile, dialInProfiles: sanitizeDialInProfiles(dialInProfiles ?? data.dialInProfiles) }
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
  let notice = memoryOnly
    ? 'Копия из памяти: исходный защищённый журнал и несохранённые метки могут отличаться. Храните отдельно исходный файл журнала.'
    : 'Резервная копия скачана.'
  if (!memoryOnly) {
    let raw: string | null = null
    try { raw = readProtectedJournal() }
    catch {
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

  const backup = makeBackup(data, profile, exportedAt, dialInProfiles)
  return {
    filename: memoryOnly ? `brewmate-memory-${exportedAt.slice(0, 10)}.json` : backupFileName(backup.exportedAt),
    text: JSON.stringify(backup, null, 2),
    notice,
    recovery: false,
  }
}
