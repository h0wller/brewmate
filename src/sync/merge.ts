import type { BeanProfile, BrewLog, CuppingSession, Recipe } from '../types'
import { migrateGrind } from '../grinders/grind'
import { capChecks, sanitizeChecks } from '../grind/store'
import type { GrindCheck, PhotoGrindProfile } from '../grind/store'
import { sanitizePhotoProfiles } from '../grind/store'
import type { DialInProfile } from '../beans/dialInProfile'
import { sanitizeDialInProfiles } from '../beans/dialInProfile'
import { isWaterTdsBand } from '../water/tds'
import { sanitizeBrewLogProvenance } from '../brewlog/provenance'
import { carryLogGrindSource, logForStorage } from '../brewlog/grindSource'
import { assertExtractionRecordParents, matchesExtractionCup, matchesExtractionRecordCup, mergeExtractionRecords, readExtractionRecords } from '../extraction/records'
import type { ExtractionRecord, StagedExtraction } from '../extraction/records'

/* id → время удаления (мс). Нужны, чтобы удалённое не «воскресало» при синхронизации */
export type Tombstones = Record<string, number>

export interface AppData {
  recipes: Recipe[]
  sessions: CuppingSession[]
  beans: BeanProfile[]
  logs: BrewLog[]
  grindChecks: GrindCheck[]
  dialInProfiles: DialInProfile[]
  photoProfiles: PhotoGrindProfile[]
  deleted: Tombstones
  /** Optional for pre-feature data; absence must never erase remote records. */
  extractionRecords?: ExtractionRecord[]
}

export type LocalSyncData = AppData & { stagedExtraction?: StagedExtraction }

interface Item { id: string; createdAt?: number; updatedAt?: number }

export const emptyData = (): AppData => ({ recipes: [], sessions: [], beans: [], logs: [], grindChecks: [], dialInProfiles: [], photoProfiles: [], deleted: {} })

/* пометить запись как изменённую сейчас */
export const stamp = <T extends object>(x: T): T & { updatedAt: number } =>
  ({ ...x, updatedAt: Date.now() })

/* Данные из внешнего источника (сервер, файл) берём только в том виде, который похож на наши */
const cleanList = <T extends Item>(v: unknown): T[] =>
  Array.isArray(v)
    ? v.filter((x): x is T => !!x && typeof x === 'object' && typeof (x as Item).id === 'string')
    : []

const cleanDeleted = (v: unknown): Tombstones => {
  const out: Tombstones = {}
  if (v && typeof v === 'object') {
    for (const [id, t] of Object.entries(v)) {
      if (typeof t === 'number' && Number.isFinite(t)) out[id] = t
    }
  }
  return out
}

function sanitizeWaterTdsBand<T extends { waterTdsBand?: unknown }>(item: T): T {
  if (item.waterTdsBand === undefined || isWaterTdsBand(item.waterTdsBand)) return item
  const { waterTdsBand: _invalid, ...clean } = item
  return clean as T
}

function sanitizeBrewLogWaterTdsBand(log: BrewLog): BrewLog {
  const clean = sanitizeWaterTdsBand(log)
  if (log.waterTdsBand === undefined || clean.waterTdsBand !== undefined) return clean

  const provenance = (clean as unknown as { provenance?: unknown }).provenance
  if (!provenance || typeof provenance !== 'object' || Array.isArray(provenance)) return clean
  const record = provenance as Record<string, unknown>
  if (record.version !== 1 || !record.fields || typeof record.fields !== 'object' || Array.isArray(record.fields)) {
    return clean
  }

  const fields = record.fields as Record<string, unknown>
  if (!Object.prototype.hasOwnProperty.call(fields, 'waterTdsBand')) return clean

  const cleanFields = { ...fields }
  delete cleanFields.waterTdsBand
  return { ...clean, provenance: { ...record, fields: cleanFields } } as BrewLog
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isFiniteCurveSample(sample: unknown): boolean {
  return !!sample && typeof sample === 'object' &&
    isFiniteNumber((sample as { t?: unknown }).t) &&
    isFiniteNumber((sample as { g?: unknown }).g)
}

/* A point without finite timer/gram coordinates cannot be plotted or compared; drop it at the data boundary. */
function sanitizeBrewLogCurve(log: BrewLog): BrewLog {
  if (log.curve === undefined) return log
  if (!Array.isArray(log.curve)) return { ...log, curve: undefined }
  const curve = log.curve.filter(isFiniteCurveSample)
  return curve.length === log.curve.length ? log : { ...log, curve }
}

export function sanitizeData(raw: unknown): AppData {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const extractionRecords = readExtractionRecords(Object.hasOwn(r, 'extractionRecords') ? r.extractionRecords : undefined)
  return {
    ...(extractionRecords === undefined ? {} : { extractionRecords }),
    recipes: cleanList<Recipe>(r.recipes).map(item => migrateGrind(sanitizeWaterTdsBand(item))),
    sessions: cleanList<CuppingSession>(r.sessions),
    beans: cleanList<BeanProfile>(r.beans),
    logs: cleanList<BrewLog>(r.logs).map(item => {
      const projected = sanitizeBrewLogProvenance(sanitizeBrewLogCurve(migrateGrind(sanitizeBrewLogWaterTdsBand(item))))
      return carryLogGrindSource(item, projected)
    }),
    grindChecks: sanitizeChecks(r.grindChecks),   // нет в старых копиях и на сервере — тогда пусто
    dialInProfiles: sanitizeDialInProfiles(r.dialInProfiles),
    photoProfiles: sanitizePhotoProfiles(r.photoProfiles),
    deleted: cleanDeleted(r.deleted),
  }
}

export const mergeDeleted = (a: Tombstones, b: Tombstones): Tombstones => {
  const out = new Map(Object.entries(a))
  for (const [id, t] of Object.entries(b)) out.set(id, Math.max(out.get(id) ?? t, t))
  return Object.fromEntries(out)
}

/* Побеждает более свежая правка (updatedAt); при равенстве — локальная запись.
   Запись, удалённая позже последней правки, в результат не попадает. */

function hasOpaqueVersion(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value) &&
    Object.prototype.hasOwnProperty.call(value, 'version') &&
    (value as Record<string, unknown>).version !== 1
}

function hasOpaqueFutureMetadata(log: BrewLog): boolean {
  const provenance = (log as unknown as { provenance?: unknown }).provenance
  if (hasOpaqueVersion(provenance)) return true
  return Array.isArray(log.curve) && log.curve.some(sample => {
    if (typeof sample !== 'object' || sample === null || Array.isArray(sample)) return false
    return hasOpaqueVersion((sample as unknown as Record<string, unknown>).evidence)
  })
}

/* Compare JSON data independent of object-key order and ordinary JSON omission of undefined properties. */
export function stableJson(value: unknown): string {
  if (value === null || (typeof value === 'number' && !Number.isFinite(value))) return 'null'
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']'
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record).filter(key => record[key] !== undefined).sort()
    return '{' + keys.map(key => JSON.stringify(key) + ':' + stableJson(record[key])).join(',') + '}'
  }
  return JSON.stringify(value) ?? 'null'
}

function brewLogContentSignature(log: BrewLog): string {
  // Compare the same retained values that a winning log will serialize.
  // Valid legacy grind has already been canonicalized; malformed retained
  // grind must not be hidden from the opaque conflict guard.
  const { updatedAt: _updatedAt, ...content } = logForStorage(log)
  return stableJson(content)
}

function assertNoOpaqueFutureProvenanceConflict(
  local: BrewLog[],
  remote: BrewLog[],
  deleted: Tombstones,
): void {
  // Compute one signature per record, then aggregate by ID and content.
  // This keeps hostile/imported duplicate-ID groups linear instead of comparing
  // and re-serializing every pair on the main thread.
  const logsById = new Map<string, Map<string, { hasOpaque: boolean; hasActive: boolean }>>()

  for (const log of [...local, ...remote]) {
    const signature = brewLogContentSignature(log)
    let bySignature = logsById.get(log.id)
    if (!bySignature) {
      bySignature = new Map()
      logsById.set(log.id, bySignature)
    }

    let state = bySignature.get(signature)
    if (!state) {
      state = { hasOpaque: false, hasActive: false }
      bySignature.set(signature, state)
    }

    state.hasOpaque ||= hasOpaqueFutureMetadata(log)
    const deletedAt = deleted[log.id]
    // Preserve the previous pairwise rule exactly: a record is superseded
    // only when the tombstone timestamp compares >= its updatedAt.
    const superseded = deletedAt !== undefined && deletedAt >= (log.updatedAt ?? 0)
    state.hasActive ||= !superseded
  }

  for (const bySignature of logsById.values()) {
    if (bySignature.size <= 1) continue
    const states = [...bySignature.values()]
    if (!states.some(state => state.hasOpaque) || !states.some(state => state.hasActive)) continue

    throw new Error(
      'Слияние остановлено: одна и та же запись журнала содержит различающиеся данные и ' +
      'provenance неизвестной версии. Эта версия BrewMate не может безопасно объединить такие копии. ' +
      'Ни одна копия не перезаписана; обновите приложение на совместимую версию на всех устройствах.',
    )
  }
}

function mergeList<T extends Item>(local: T[], remote: T[], dead: Tombstones): T[] {
  const map = new Map<string, T>()
  for (const x of [...remote, ...local]) {
    const cur = map.get(x.id)
    if (!cur || (x.updatedAt ?? 0) >= (cur.updatedAt ?? 0)) map.set(x.id, x)
  }
  return [...map.values()]
    .filter(x => {
      const d = dead[x.id]
      return d === undefined || (x.updatedAt ?? 0) > d
    })
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
}

/* Dial-in snapshots are keyed by grinder + method + bean + roast date + selected TDS band. */
function mergeDialInProfiles(local: DialInProfile[], remote: DialInProfile[], dead: Tombstones): DialInProfile[] {
  const map = new Map<string, DialInProfile>()
  const keyOf = (p: DialInProfile) => JSON.stringify([
    p.grinderId, p.method, p.beanId ?? null, p.roastDate ?? null, p.waterTdsBand ?? null,
  ])
  for (const p of [...remote, ...local]) {
    const key = keyOf(p)
    const current = map.get(key)
    if (!current || p.savedAt >= current.savedAt) map.set(key, p)
  }
  return [...map.values()]
    .filter(p => dead[p.id] === undefined || p.savedAt > dead[p.id])
    .sort((a, b) => b.savedAt - a.savedAt)
}

/* Photo recommendations have no stable id; use grinder + grind size and latest updatedAt. */
function mergePhotoProfiles(local: PhotoGrindProfile[], remote: PhotoGrindProfile[]): PhotoGrindProfile[] {
  const map = new Map<string, PhotoGrindProfile>()
  for (const p of [...remote, ...local]) {
    const key = JSON.stringify([p.grinderId, p.size])
    const current = map.get(key)
    if (!current || p.updatedAt >= current.updatedAt) map.set(key, p)
  }
  return [...map.values()].sort((a, b) => b.updatedAt - a.updatedAt)
}

function assertExtractionCupIdentity(
  records: readonly ExtractionRecord[], ...sources: BrewLog[][]
): void {
  const measuredIds = new Set(records.map(record => record.logId))
  const seen = new Map<string, BrewLog>()
  for (const logs of sources) {
    assertExtractionRecordParents(records, logs)
    for (const log of logs) {
      if (!measuredIds.has(log.id)) continue
      const previous = seen.get(log.id)
      if (previous && (!Number.isFinite(log.createdAt) || !Number.isFinite(log.startedAt) ||
        previous.createdAt !== log.createdAt || previous.startedAt !== log.startedAt)) {
        throw new Error('Слияние измерений остановлено: один идентификатор относится к разным чашкам. Сохраните исходные данные.')
      }
      seen.set(log.id, log)
    }
  }
}

function assertNoOrphanRebinding(source: AppData, other: AppData, surviving: Set<string>, anchored?: Set<string>): void {
  if (!source.extractionRecords?.length) return
  const parents = new Set(source.logs.map(log => log.id))
  const witnessed = new Set(other.extractionRecords?.map(record => record.id))
  if (source.extractionRecords.some(record => surviving.has(record.logId) &&
    !parents.has(record.logId) && !witnessed.has(record.id) && !anchored?.has(record.id))) {
    throw new Error('Слияние измерений остановлено: не удалось подтвердить связь измерения с чашкой. Сохраните исходные данные.')
  }
}

export function mergeData(local: AppData, remote: AppData, staged?: StagedExtraction): AppData {
  const deleted = mergeDeleted(local.deleted, remote.deleted)
  assertNoOpaqueFutureProvenanceConflict(local.logs, remote.logs, deleted)
  const logs = mergeList(local.logs, remote.logs, deleted)
  const extractionRecords = mergeExtractionRecords(local.extractionRecords, remote.extractionRecords, logs, deleted, [...local.logs, ...remote.logs])
  if (extractionRecords !== undefined) {
    assertExtractionCupIdentity([...(local.extractionRecords ?? []), ...(remote.extractionRecords ?? [])], local.logs, remote.logs)
    const surviving = new Set(logs.map(log => log.id))
    const parents = new Map(logs.map(log => [log.id, log]))
    const anchored = new Set(extractionRecords.filter(record => {
      const parent = parents.get(record.logId)
      return !!parent && matchesExtractionRecordCup(record, parent)
    }).map(record => record.id))
    if (staged?.size) {
      for (const record of extractionRecords) {
        const parent = parents.get(record.logId)
        if (!parent || !staged.has(record.id)) continue
        if (!matchesExtractionCup(staged.get(record.id), parent)) {
          throw new Error('Слияние измерений остановлено: не удалось подтвердить связь сохранённого измерения с чашкой.')
        }
        anchored.add(record.id)
      }
    }
    // The immutable union has already verified that any shared ID has identical content.
    assertNoOrphanRebinding(local, remote, surviving, anchored)
    assertNoOrphanRebinding(remote, local, surviving, anchored)
  }
  return {
    ...(extractionRecords === undefined ? {} : { extractionRecords }),
    recipes: mergeList(local.recipes, remote.recipes, deleted),
    sessions: mergeList(local.sessions, remote.sessions, deleted),
    beans: mergeList(local.beans, remote.beans, deleted),
    logs,
    grindChecks: capChecks(mergeList(local.grindChecks, remote.grindChecks, deleted)),
    dialInProfiles: mergeDialInProfiles(local.dialInProfiles, remote.dialInProfiles, deleted),
    photoProfiles: mergePhotoProfiles(local.photoProfiles, remote.photoProfiles),
    deleted,
  }
}

/* Inspect raw data, before sanitization can erase an unknown evidence version.
   Only a completed merge can establish that a tombstone wins with no surviving copy.
   A backup preflight has no merged state and therefore accepts no deletion exception. */
export function wouldDiscardOpaqueCurveEvidence(raw: unknown, merged?: AppData): boolean {
  const root = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown> : {}
  const activeIds = merged ? new Set(merged.logs.map(log => log.id)) : undefined
  if (!Array.isArray(root.logs)) return false
  return root.logs.some(entry => {
    if (!entry || typeof entry !== 'object') return false
    const log = entry as BrewLog
    // cleanList would discard the entire record, including otherwise valid
    // coordinates and log-level provenance. An invalid ID cannot authorize
    // deletion via a coerced tombstone key.
    if (typeof log.id !== 'string') return hasOpaqueFutureMetadata(log)
    const deletedAt = merged && Object.hasOwn(merged.deleted, log.id)
      ? merged.deleted[log.id] : undefined
    if (activeIds && !activeIds.has(log.id) && isFiniteNumber(deletedAt) &&
        isFiniteNumber(log.updatedAt ?? 0) && deletedAt >= (log.updatedAt ?? 0)) {
      return false
    }
    return Array.isArray(log.curve) && log.curve.some(sample =>
      !isFiniteCurveSample(sample) && !!sample && typeof sample === 'object' &&
      hasOpaqueVersion((sample as { evidence?: unknown }).evidence))
  })
}

/* Что кладём на сервер: слитые данные поверх того, что там уже лежало. Поля, которых эта версия приложения
   не знает (их записало более новое приложение на другом устройстве), сохраняем, а не затираем. */
export function buildPayload(remoteRaw: unknown, merged: AppData): Record<string, unknown> {
  const base = remoteRaw && typeof remoteRaw === 'object' && !Array.isArray(remoteRaw)
    ? remoteRaw as Record<string, unknown> : {}

  if (wouldDiscardOpaqueCurveEvidence(base, merged)) {
    throw new Error(
      'Синхронизация остановлена: повреждённая запись журнала содержит provenance неизвестной версии. ' +
      'Данные на сервере не перезаписаны; обновите приложение на совместимую версию.',
    )
  }

  return { ...base, ...merged, logs: merged.logs.map(logForStorage) }
}
