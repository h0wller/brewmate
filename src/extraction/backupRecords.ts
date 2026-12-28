import type { BrewLog } from '../types'
import { reportStorageError, safeWrite } from '../storageError'
import { matchesExtractionRecordCup, mergeExtractionRecords, readExtractionRecords } from './records'
import { EXTRACTION_RECORDS_KEY, parseExtractionSnapshot } from './storedHistoryReader'
import type { ExtractionRecord } from './records'

type Deleted = Readonly<Record<string, number>>
type CupWitness = Pick<BrewLog, 'id' | 'createdAt' | 'startedAt' | 'updatedAt'>

function markerCoversAnchor(record: ExtractionRecord, deleted: Deleted) {
  const marker = Object.hasOwn(deleted, record.logId) ? deleted[record.logId] : undefined
  return marker !== undefined && Number.isFinite(marker) && !!record.cupAnchor &&
    marker >= Math.max(record.cupAnchor.createdAt, record.cupAnchor.startedAt)
}

function assertLiveParents(records: readonly ExtractionRecord[], logs: readonly CupWitness[], deleted: Deleted, dormant = new Set<string>()) {
  const byId = new Map<string, CupWitness[]>()
  for (const log of logs) {
    if (!log || typeof log.id !== 'string') continue
    const matches = byId.get(log.id) ?? []
    matches.push(log)
    byId.set(log.id, matches)
  }
  for (const record of records) {
    const matches = byId.get(record.logId)
    const cup = matches?.[0]
    if (dormant.has(record.id) && !cup && markerCoversAnchor(record, deleted)) continue
    if (dormant.has(record.id)) {
      throw new Error('В копии измерение не подтверждено действующей чашкой. Импорт остановлен до записи.')
    }
    if (matches?.length !== 1 || !cup || !matchesExtractionRecordCup(record, cup) ||
        (cup.updatedAt !== undefined && !Number.isFinite(cup.updatedAt)) ||
        (Object.hasOwn(deleted, cup.id) && deleted[cup.id] >= (cup.updatedAt ?? 0))) {
      throw new Error('В копии измерение не подтверждено действующей чашкой. Импорт остановлен до записи.')
    }
  }
}

export function extractionBackupPayload(raw: string | null, logs: readonly CupWitness[], deleted: Deleted, fromMemory = false) {
  if (raw === null) return {}
  try {
    const snapshot = parseExtractionSnapshot(raw)
    if (fromMemory || snapshot.staged.size) throw new Error()
    const records = snapshot.records ?? []
    const visible = new Set(logs.filter(log => log && typeof log.id === 'string').map(log => log.id))
    const dormant = new Set(records.filter(record =>
      !visible.has(record.logId) && markerCoversAnchor(record, deleted),
    ).map(record => record.id))
    assertLiveParents(records, logs, deleted, dormant)
    // Keep an exact recovery copy without importing deleted observations as live data.
    return dormant.size
      ? { extractionRecords: records.filter(record => !dormant.has(record.id)), archivedExtractionRecordsRecovery: raw }
      : { extractionRecords: records }
  } catch {
    // Diagnostic bytes, never used as an importable collection.
    return { rawExtractionRecordsRecovery: raw }
  }
}

export function extractionImportRecords(raw: unknown, logs: readonly CupWitness[], deleted: Deleted) {
  if (!raw || typeof raw !== 'object') return undefined
  if (Object.hasOwn(raw, 'rawExtractionRecordsRecovery')) {
    throw new Error('В файле есть исходные измерения для ручного восстановления; обычный импорт не применён.')
  }
  if (!Object.hasOwn(raw, 'extractionRecords')) return undefined
  const records = readExtractionRecords((raw as Record<string, unknown>).extractionRecords)
  assertLiveParents(records ?? [], logs, deleted)
  return records
}

export function planExtractionRestore(
  source: string | null, incoming: ExtractionRecord[] | undefined,
  mergedLogs: readonly CupWitness[], deleted: Deleted, currentLogs: readonly CupWitness[] = mergedLogs,
) {
  if (source === null && !incoming?.length) return undefined
  const stored = parseExtractionSnapshot(source)
  // Keep the bytes of a deleted observation, but don't treat it as active or
  // let an import attach it to any cup that reuses the deleted ID.
  const currentIds = new Set(currentLogs.filter(log => log && typeof log.id === 'string').map(log => log.id))
  const dormant = new Set((stored.records ?? []).filter(record =>
    !currentIds.has(record.logId) && markerCoversAnchor(record, deleted),
  ).map(record => record.id))
  assertLiveParents(stored.records ?? [], mergedLogs, deleted, dormant)
  if (!incoming?.length) return undefined
  if (stored.staged.size) throw new Error('Есть незавершённое восстановление измерений. Сначала сохраните исходную копию.')
  assertLiveParents(incoming, mergedLogs, deleted)
  const records = mergeExtractionRecords(stored.records, incoming, [], {}) ?? []
  return records.length === stored.records?.length ? undefined : { source, records, dormant }
}

export function commitExtractionRestore(
  plan: NonNullable<ReturnType<typeof planExtractionRestore>>,
  store: Pick<Storage, 'getItem' | 'setItem'>,
  logs: readonly CupWitness[], deleted: Deleted, confirmExactAfterError = false,
) {
  // Verify separately written parent data before publishing a measurement.
  // This is a conservative two-step check, not an atomic transaction.
  assertLiveParents(plan.records, logs, deleted, plan.dormant)
  if (store.getItem(EXTRACTION_RECORDS_KEY) !== plan.source) return false
  if (!confirmExactAfterError) return safeWrite(store, EXTRACTION_RECORDS_KEY, plan.records)
  // Manual entry can observe the entire intended collection after a missing
  // acknowledgement. Do not report a false failure or write a second time.
  const target = JSON.stringify(plan.records)
  try {
    store.setItem(EXTRACTION_RECORDS_KEY, target)
    return true
  } catch (error) {
    try {
      if (store.getItem(EXTRACTION_RECORDS_KEY) === target) return true
    } catch { /* No reliable confirmation. Preserve the original error. */ }
    reportStorageError(EXTRACTION_RECORDS_KEY, error)
    return false
  }
}
