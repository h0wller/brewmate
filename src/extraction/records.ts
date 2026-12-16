/** An independently identified, immutable observation of one journal entry.
 * The outer envelope is known; nested measurement versions may be opaque.
 * This module does not interpret opaque payloads or write storage.
 */
export interface ExtractionRecord {
  version: 1
  id: string
  logId: string
  /** Absent only in historical preview records; never infer it. */
  cupAnchor?: ExtractionCupAnchor
  measurement: unknown
}

export interface ExtractionCupAnchor {
  createdAt: number
  startedAt: number
}

/** Storage-only; null means that staging could not witness a parent. */
export type StagedExtraction = ReadonlyMap<string, ExtractionCupAnchor | null>

export function matchesExtractionCup(anchor: ExtractionCupAnchor | null | undefined, log: ExtractionCupAnchor): boolean {
  return !!anchor && Number.isFinite(anchor.createdAt) && Number.isFinite(anchor.startedAt) &&
    anchor.createdAt === log.createdAt && anchor.startedAt === log.startedAt
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)

function isCupAnchor(value: unknown): value is ExtractionCupAnchor {
  return isRecord(value) && Object.hasOwn(value, 'createdAt') && Object.hasOwn(value, 'startedAt') &&
    typeof value.createdAt === 'number' && Number.isFinite(value.createdAt) &&
    typeof value.startedAt === 'number' && Number.isFinite(value.startedAt)
}

type ParentWitness = ExtractionCupAnchor & { id: string; updatedAt?: number }

export function matchesExtractionRecordCup(record: ExtractionRecord, log: ParentWitness): boolean {
  return record.logId === log.id && Object.hasOwn(record, 'cupAnchor') &&
    isCupAnchor(record.cupAnchor) && matchesExtractionCup(record.cupAnchor, log)
}

export function assertExtractionRecordParents(records: readonly ExtractionRecord[], logs: readonly ParentWitness[]): void {
  const anchors = new Map<string, ExtractionRecord[]>()
  for (const record of records) {
    if (!Object.hasOwn(record, 'cupAnchor')) continue
    const group = anchors.get(record.logId) ?? []
    group.push(record)
    anchors.set(record.logId, group)
  }
  for (const log of logs) {
    if (anchors.get(log.id)?.some(record => !matchesExtractionRecordCup(record, log))) {
      throw new Error('Слияние измерений остановлено: сохранённое измерение относится к другой чашке. Сохраните исходные данные.')
    }
  }
}

function invalid(): never {
  throw new Error('Слияние измерений остановлено: несовместимый формат или конфликт идентификаторов. Сохраните исходные данные.')
}

/** Canonical JSON comparison for immutable records. Unlike ordinary JSON
 * stringify, reject non-JSON values instead of dropping or coercing them.
 * Excessive depth fails closed rather than risking a partial rewrite.
 */
function canonical(value: unknown, depth = 0): string {
  if (depth > 128) return invalid()
  if (value === null || typeof value === 'string' || typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value))) return JSON.stringify(value)
  if (Array.isArray(value)) {
    if (Object.keys(value).length !== value.length || Object.getOwnPropertySymbols(value).length) return invalid()
    const parts: string[] = []
    for (let i = 0; i < value.length; i++) {
      if (!Object.hasOwn(value, i)) return invalid()
      parts.push(canonical(value[i], depth + 1))
    }
    return '[' + parts.join(',') + ']'
  }
  if (!isRecord(value)) return invalid()
  const keys = Object.keys(value).sort()
  if (keys.length !== Object.getOwnPropertyNames(value).length || Object.getOwnPropertySymbols(value).length) return invalid()
  return '{' + keys.map(key => JSON.stringify(key) + ':' + canonical(value[key], depth + 1)).join(',') + '}'
}

type IndexedRecord = { record: ExtractionRecord; signature: string }

function collect(raw: unknown, records: Map<string, IndexedRecord>): void {
  if (raw === undefined) return
  if (!Array.isArray(raw)) return invalid()
  for (const entry of raw as unknown[]) {
    if (!isRecord(entry) || !Object.hasOwn(entry, 'version') || entry.version !== 1 ||
        !Object.hasOwn(entry, 'id') || typeof entry.id !== 'string' || !entry.id.trim() ||
        !Object.hasOwn(entry, 'logId') || typeof entry.logId !== 'string' || !entry.logId.trim() ||
        entry.id === entry.logId || (Object.hasOwn(entry, 'cupAnchor') && !isCupAnchor(entry.cupAnchor)) ||
        !Object.hasOwn(entry, 'measurement')) return invalid()
    const signature = canonical(entry)
    const previous = records.get(entry.id)
    if (previous && previous.signature !== signature) return invalid()
    if (!previous) records.set(entry.id, { record: entry as unknown as ExtractionRecord, signature })
  }
}

/** Absent means an older client has no collection, not an instruction to erase.
 * Reject malformed outer envelopes; retain nested unknown JSON verbatim.
 */
export function readExtractionRecords(raw: unknown): ExtractionRecord[] | undefined {
  if (raw === undefined) return undefined
  const records = new Map<string, IndexedRecord>()
  collect(raw, records)
  return Array.from(records.values(), item => item.record)
}

/** Union by immutable observation ID, independent of BrewLog LWW.
 * A missing parent without a tombstone is not proof of deletion. Pruning
 * requires a finite own marker, absence from the merged live logs, and a
 * matching parent witness superseded by that marker. Unanchored records stay raw.
 * The caller must provide an authorized deletion snapshot, not a rejected
 * optimistic mutation. Local persistence must verify this at its boundary.
 */
export function mergeExtractionRecords(
  local: ExtractionRecord[] | undefined,
  remote: ExtractionRecord[] | undefined,
  liveLogs: readonly { id: string }[],
  deleted: Readonly<Record<string, number>>,
  parentWitnesses: readonly ParentWitness[] = [],
): ExtractionRecord[] | undefined {
  if (local === undefined && remote === undefined) return undefined
  const records = new Map<string, IndexedRecord>()
  collect(local, records)
  collect(remote, records)
  const liveIds = new Set(liveLogs.map(log => log.id))
  const witnesses = new Map<string, ParentWitness[]>()
  for (const parent of parentWitnesses) {
    const group = witnesses.get(parent.id) ?? []
    group.push(parent)
    witnesses.set(parent.id, group)
  }
  return Array.from(records.values(), item => item.record).filter(record => {
    if (liveIds.has(record.logId) || !Object.hasOwn(deleted, record.logId) || !Number.isFinite(deleted[record.logId])) return true
    const parents = witnesses.get(record.logId)
    return !parents?.length || !parents.every(parent => matchesExtractionRecordCup(record, parent) &&
      Number.isFinite(parent.updatedAt ?? 0) && deleted[record.logId] >= (parent.updatedAt ?? 0))
  })
}
