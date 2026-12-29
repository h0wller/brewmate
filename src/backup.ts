import { collectRoomReports } from './cupping/roomReportArchive'
import type { BrewLog, GrinderProfile } from './types'
import { wouldDiscardOpaqueCurveEvidence } from './sync/merge'
import type { AppData } from './sync/merge'
import { readJournalForBackup, readStoredDeleted } from './storage'
import { hasHiddenRecipeGrindFields } from './grinders/grind'
import { hasCalibration, sanitizeProfile } from './grinders/profile'
import { sanitizeDialInProfiles, upsertDialInProfile } from './beans/dialInProfile'
import type { DialInProfile } from './beans/dialInProfile'
import { retainsOpaqueCupFields } from './brewlog/opaqueFields'
import { logForStorage } from './brewlog/grindSource'
import { loadWaterProfiles } from './water/profiles'
import { BOTTLES_KEY, loadBottles } from './water/bottles'
import { extractionBackupPayload } from './extraction/backupRecords'
import { EXTRACTION_RECORDS_KEY } from './extraction/storedHistoryReader'
import { collectPersonalBackup, unreadableCva } from './backupPersonal'
import { inspectRawJsonFidelity, RAW_JSON_MAX_LENGTH } from './rawJsonInspection'
import { captureObservationBackup, OBSERVATION_BACKUP_FIELD, readObservationImport } from './brewlog/backupObservations'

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

/** An import must not replace a different live cup just because its ID and
 * updatedAt win the generic merge. Missing legacy anchors are not proof of a collision. */
export function assertNoLiveCupBackupCollision(
  local: AppData['logs'], incoming: AppData['logs'], deleted: AppData['deleted'],
): void {
  const relevant = new Set(incoming.map(cup => cup.id))
  const anchors = new Map<string, { startedAt?: number; createdAt?: number }>()
  const known = (value: number | undefined): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0
  for (const cups of [local, incoming]) {
    for (const cup of cups) {
      if (!relevant.has(cup.id) || (Object.hasOwn(deleted, cup.id) && (cup.updatedAt ?? 0) <= deleted[cup.id])) continue
      const prior = anchors.get(cup.id)
      const createdAt = known(cup.createdAt) ? cup.createdAt : undefined
      const startedAt = known(cup.startedAt) ? cup.startedAt : undefined
      if ((createdAt !== undefined && prior?.createdAt !== undefined && prior.createdAt !== createdAt) ||
          (startedAt !== undefined && prior?.startedAt !== undefined && prior.startedAt !== startedAt)) {
        throw new Error('В копиях найдены разные чашки с одинаковым ID. Импорт остановлен до записи.')
      }
      anchors.set(cup.id, { createdAt: prior?.createdAt ?? createdAt, startedAt: prior?.startedAt ?? startedAt })
    }
  }
}

// Compare the raw input with the records that will actually be serialized.
export function assertOpaqueCupFieldsRetained(
  local: readonly BrewLog[], raw: unknown, merged: AppData,
): void {
  const incoming = raw && typeof raw === 'object' && 'logs' in raw && Array.isArray(raw.logs) ? raw.logs as unknown[] : []
  const winners = new Map(merged.logs.map(cup => [cup.id, logForStorage(cup)]))
  for (const cups of [local, incoming]) {
    for (const value of cups) {
      if (!value || typeof value !== 'object') continue
      const cup = value as BrewLog
      const hasId = typeof cup.id === 'string'
      if (hasId && Object.hasOwn(merged.deleted, cup.id) && (cup.updatedAt ?? 0) <= merged.deleted[cup.id]) continue
      if (!retainsOpaqueCupFields(cup, hasId ? winners.get(cup.id) : undefined)) {
        throw new Error('В журнале есть неизвестные поля чашки, которые нельзя сохранить при слиянии. Импорт остановлен до записи.')
      }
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


const MEASUREMENT_BACKUP_APP = 'brewmate-measurements-backup'

/* These fields are Unix millisecond timestamps used as order/identity anchors.
 * Missing fields remain supported for legacy records; explicit malformed values
 * must not silently become zero, fall back to another stamp, or win a merge.
 * Measurements and opaque fields use decimal fidelity, not this integer rule. */
const MERGE_TIMESTAMPS = {
  recipes: ['createdAt', 'updatedAt'],
  sessions: ['createdAt', 'updatedAt'],
  beans: ['createdAt', 'updatedAt'],
  logs: ['createdAt', 'updatedAt', 'startedAt'],
  grindChecks: ['createdAt', 'updatedAt', 'at'],
  photoProfiles: ['updatedAt'],
  dialInProfiles: ['savedAt'],
} as const

const invalidTimestamp = (field: string) => new Error(
  `В копии есть запись с некорректным полем «${field}». ` +
  'Импорт остановлен до сохранения данных. Исходный файл не изменён.',
)

function assertImportMergeFieldsValid(raw: unknown): void {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
  const r = raw as Record<string, unknown>
  // Sanitizing invalid tombstones into an empty map can resurrect a deleted cup.
  const dead = r.deleted as Record<string, number> | undefined
  if (Object.hasOwn(r, 'deleted') &&
      (!dead || typeof dead !== 'object' || Array.isArray(dead) ||
       !Object.entries(dead).every(([id, value]) => Number.isSafeInteger(value) &&
         !Object.hasOwn(Object.prototype, id)))) throw invalidTimestamp('deleted')

  for (const [key, fields] of Object.entries(MERGE_TIMESTAMPS)) {
    const list = r[key]
    if (!Array.isArray(list)) continue
    const identities = new Map<string, number>()
    for (const item of list) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue
      const obj = item as Record<string, unknown>
      for (const field of fields) {
        if (Object.hasOwn(obj, field) && !Number.isSafeInteger(obj[field])) throw invalidTimestamp(field)
      }
      if (typeof obj.id !== 'string') continue
      const id = obj.id
      // The current merge uses plain-object deletion lookups. A prototype key
      // is not safely representable there; refuse instead of silently dropping it.
      if (Object.hasOwn(Object.prototype, id)) {
        throw new Error('В копии есть несовместимый идентификатор. Импорт остановлен до сохранения данных. Исходный файл не изменён.')
      }
      const created = obj.createdAt
      if (key === 'photoProfiles' || key === 'dialInProfiles' || typeof created !== 'number' || created <= 0) continue
      const updated = typeof obj.updatedAt === 'number' ? obj.updatedAt : key === 'grindChecks' && typeof obj.at === 'number' ? obj.at : 0
      if (dead && Object.hasOwn(dead, id) && updated <= dead[id]) continue
      const previous = identities.get(id)
      if (previous !== undefined && previous !== created) {
        throw new Error('В копии найдены разные записи с одинаковым ID. Импорт остановлен до сохранения данных. Исходный файл не изменён.')
      }
      identities.set(id, created)
    }
  }
}

/** Bound the selected file before allocation. A valid UTF-8 string needs at
 * most three bytes per UTF-16 code unit, plus an optional three-byte BOM. */
export const MAX_BACKUP_FILE_BYTES = RAW_JSON_MAX_LENGTH * 3 + 3
export async function readBackupFile(file: Pick<File, 'size' | 'arrayBuffer'>): Promise<unknown> {
  if (file.size > MAX_BACKUP_FILE_BYTES) {
    throw new Error('Файл слишком большой. Импорт остановлен. Исходный файл не изменён.')
  }
  const buffer = await file.arrayBuffer()
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buffer) }
  catch { throw new Error('Файл не является корректным UTF-8. Исходный файл не изменён.') }
  return parseBackupJson(text)
}

export function parseBackupJson(text: string): unknown {
  // Raw JSON inspection before JSON.parse: detect duplicate keys (including
  // escaped names) and size/depth limits before object decoding erases them.
  const inspection = inspectRawJsonFidelity(text)
  if (inspection === 'ambiguous_json') {
    throw new Error('В копии есть дублирующиеся ключи. Импорт остановлен до сохранения данных. Исходный файл не изменён.')
  }
  if (inspection === 'raw_json_limit') {
    throw new Error('Файл слишком большой или слишком вложенный. Импорт остановлен. Исходный файл не изменён.')
  }
  if (inspection === 'numeric_fidelity') {
    throw new Error('В копии есть число, точность которого нельзя сохранить. Импорт остановлен до сохранения данных. Исходный файл не изменён.')
  }
  if (inspection === 'invalid_json') {
    throw new Error('Некорректный JSON формат. Исходный файл не изменён.')
  }
  const parsed: unknown = JSON.parse(text)
  let raw = parsed
  let observationWrapper = false
  if (parsed && typeof parsed === 'object' && 'app' in parsed && parsed.app === MEASUREMENT_BACKUP_APP) {
    if (!('version' in parsed) || (parsed.version !== 1 && parsed.version !== 2) || !('data' in parsed) ||
        !parsed.data || typeof parsed.data !== 'object' || Array.isArray(parsed.data)) {
      throw new Error('Формат копии измерений не поддерживается. Исходный файл не изменён.')
    }
    observationWrapper = parsed.version === 2
    if (Object.hasOwn(parsed, OBSERVATION_BACKUP_FIELD) || (observationWrapper && Object.keys(parsed).some(key => !['app','version','data'].includes(key)))) {
      throw new Error('Некорректное размещение наблюдений Enso. Импорт остановлен.')
    }
    raw = parsed.data
  }
  const hasObservationSection = !!raw && typeof raw === 'object' && Object.hasOwn(raw, OBSERVATION_BACKUP_FIELD)
  if (observationWrapper !== hasObservationSection) throw new Error('Формат копии наблюдений Enso не поддерживается. Исходный файл не изменён.')
  assertImportMergeFieldsValid(raw)
  if (observationWrapper) readObservationImport(raw)
  if (hasHiddenRecipeGrindFields(raw)) {
    throw new Error('В копии есть несовместимые данные помола рецепта. Импорт остановлен до записи. Сохраните исходный файл и обновите приложение на совместимую версию.')
  }
  if (wouldDiscardOpaqueCurveEvidence(raw)) {
    throw new Error(
      'Повреждённая точка кривой содержит provenance неизвестной версии. ' +
      'Импорт остановлен до сохранения данных. Сохраните исходный файл и обновите приложение на совместимую версию.',
    )
  }
  return raw
}


/* Personal decisions, trial links and CVA live outside AppData and cloud sync: only the local file carries them. */
function personalSection(notices: string[]) {
  try {
    if (unreadableCva()) notices.push('Копия неполная. Личная CVA повреждена и не вошла в файл.')
    if (collectRoomReports().invalid) notices.push('Копия неполная. Некоторые итоги каппинга не удалось прочитать.')
    const personal = collectPersonalBackup()
    return personal.decisions.length || personal.trialSources.length || personal.cva.length || personal.roomReports?.length || (personal.clearedDecisions?.length ?? 0) ? { personal } : {}
  } catch {
    notices.push('Копия неполная. Не удалось прочитать личные решения, связи проб и CVA.')
    return {}
  }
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
  const notices = memoryOnly
    ? ['Копия из памяти: журнал может содержать несохранённые изменения. Храните отдельно исходный файл журнала.']
    : []
  let journal: ReturnType<typeof readJournalForBackup> | undefined
  if (!memoryOnly) {
    try { journal = readJournalForBackup() }
    catch {
      fromMemory = true
      notices.push('Скачана копия из памяти. Исходный журнал недоступен для чтения; полнота копии не подтверждена.')
    }
    if (journal && journal.recoveryRaw !== null) {
      return {
        filename: `brewmate-journal-recovery-${exportedAt.slice(0, 10)}.json`,
        text: journal.recoveryRaw,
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
      notices.push('Включены только сохранённые метки удаления; несохранённые метки исключены.')
    } catch {
      backupData = { ...data, deleted: {} }
      notices.push('Сохранённые метки удаления недоступны или повреждены: метки удаления не включены, копия неполная.')
    }
  }

  const backup = journal?.entries
    ? {
      ...makeBackup({ ...data, logs: [], deleted: readStoredDeleted() }, profile, exportedAt, dialInProfiles),
      // Persisted records are already serialized; retain fields the UI does not project.
      logs: journal.entries,
    }
    : makeBackup(backupData, profile, exportedAt, dialInProfiles)
  let observations: ReturnType<typeof extractionBackupPayload> = {}
  try {
    observations = extractionBackupPayload(localStorage.getItem(EXTRACTION_RECORDS_KEY), backup.logs, backup.deleted, fromMemory)
    if ('rawExtractionRecordsRecovery' in observations) {
      notices.push('Скачана копия с исходными байтами измерений. Обычный импорт этой копии недоступен.')
    } else if ('archivedExtractionRecordsRecovery' in observations) {
      notices.push('Замеры удалённых чашек хранятся в файле отдельно и не применяются при импорте.')
    }
  } catch {
    // Keep a downloadable journal even if this unrelated key cannot be read.
    notices.push('Скачана неполная копия: хранилище измерений недоступно для чтения.')
    fromMemory = true
  }
  // Older importers look only at top-level payload fields and reject empty data.
  // Never put importable cup records beside measurements on that old surface.
  let waterProfiles: ReturnType<typeof loadWaterProfiles> = []
  try {
    waterProfiles = loadWaterProfiles()
  } catch {
    notices.push('Копия неполная. Не удалось прочитать профили воды.')
  }
  let waterConcentrates: ReturnType<typeof loadBottles> = []
  let bottleRaw: string | null | undefined
  const assertBottlesUnchanged = () => {
    if (bottleRaw !== undefined && localStorage.getItem(BOTTLES_KEY) !== bottleRaw) {
      throw new Error('Концентраты изменились во время создания копии. Повторите действие.')
    }
  }
  try {
    const raw = localStorage.getItem(BOTTLES_KEY)
    bottleRaw = raw
    waterConcentrates = loadBottles({ getItem: () => raw })
  } catch {
    // Do not replace an already-required emergency journal backup with a
    // bottle-only recovery file; the bottle has its own recovery action.
    if (!fromMemory && typeof bottleRaw === 'string') {
      assertBottlesUnchanged()
      return {
        filename: `brewmate-concentrates-recovery-${exportedAt.slice(0, 10)}.txt`,
        text: bottleRaw,
        notice: 'Создан файл восстановления концентратов без изменений. Это не полная резервная копия и не файл для обычного импорта. Для остальных данных скачайте отдельную копию из памяти.',
        recovery: true,
      }
    }
    // Preserve the existing explicitly labelled emergency memory fallback if
    // the journal/storage was already unavailable, but never call it complete.
    if (!fromMemory) throw new Error('Не удалось прочитать исходные концентраты. Полная копия не создана.')
    // The failed section is not in this emergency copy. Its late changes
    // cannot invalidate the healthy data that we are actually exporting.
    bottleRaw = undefined
    notices.push('Копия неполная: концентраты не включены. Скачайте исходные данные в разделе воды отдельно.')
  }
  let observationBackup: ReturnType<typeof captureObservationBackup> | undefined
  const unavailableObservations = () => notices.push('Копия неполная: исходные байты наблюдений Enso прочитать не удалось; они не включены. Сохраните их отдельно, когда хранилище будет доступно.')
  try {
    observationBackup = captureObservationBackup(localStorage, { logs: backup.logs, deleted: backup.deleted }, fromMemory)
  } catch (error) {
    // An already-labelled emergency memory copy is still useful when localStorage
    // is inaccessible. A complete persisted backup may never silently omit reports.
    if (!fromMemory) throw error
    unavailableObservations()
  }
  let brewObservations = observationBackup?.section
  const baseContent = { ...backup, ...personalSection(notices), ...observations,
    ...(waterProfiles?.length ? { waterProfiles } : {}), ...(waterConcentrates?.length ? { waterConcentrates } : {}) }
  const serialize = () => {
    const content = { ...baseContent, ...(brewObservations ? { brewObservations } : {}) }
    const extended = !!brewObservations || 'rawExtractionRecordsRecovery' in observations || 'archivedExtractionRecordsRecovery' in observations || Boolean(observations.extractionRecords?.length)
    // Older version-1 readers must reject rather than silently drop reports.
    const text = JSON.stringify(extended ? { app: MEASUREMENT_BACKUP_APP, version: brewObservations ? 2 : 1, data: content } : content, null, 2)
    if (brewObservations && !brewObservations.recovery.length && text.length > RAW_JSON_MAX_LENGTH) {
      throw new Error('Копия наблюдений слишком большая для обычного импорта. Полная копия не создана.')
    }
    return {
      filename: brewObservations ? `brewmate-observations-${exportedAt.slice(0, 10)}.json` : extended ? `brewmate-measurements-${exportedAt.slice(0, 10)}.json` : fromMemory ? `brewmate-memory-${exportedAt.slice(0, 10)}.json` : backupFileName(backup.exportedAt),
      text,
    }
  }
  let download = serialize()
  assertBottlesUnchanged()
  try { observationBackup?.assertUnchanged() }
  catch (error) {
    if (!fromMemory) throw error
    // Do not export the stale/partially witnessed observation section, even as recovery.
    brewObservations = undefined
    unavailableObservations()
    download = serialize()
  }
  if (brewObservations?.archived.length) notices.push('Наблюдения удалённых чашек хранятся в файле отдельно и не применяются при импорте. Сохраните исходный файл.')
  if (brewObservations?.recovery.length) notices.push('В копии есть исходные байты наблюдений Enso для ручного восстановления. Обычный импорт недоступен. Сохраните исходный файл.')
  return {
    ...download,
    notice: notices.join(' ') || 'Резервная копия скачана.',
    recovery: false,
    incomplete: fromMemory,
  }
}
