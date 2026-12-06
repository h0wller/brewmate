/** An independently identified, immutable observation of one journal entry.
 * The outer envelope is known; nested measurement versions may be opaque.
 * This module does not interpret opaque payloads or write storage.
 */
export interface ExtractionRecord {
  version: 1
  id: string
  logId: string
  measurement: unknown
}

export interface ExtractionCupAnchor {
  createdAt: number
  startedAt: number
}

/** Storage-only; null means that staging could not witness a parent. */
export type StagedExtraction = ReadonlyMap<string, ExtractionCupAnchor | null>

export function matchesExtractionCup(anchor: ExtractionCupAnchor | null | undefined, log: ExtractionCupAnchor): boolean {
  return !!anchor && anchor.createdAt === log.createdAt && anchor.startedAt === log.startedAt
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)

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
 * requires a finite own marker and absence from the already merged live logs.
 * The caller must provide an authorized deletion snapshot, not a rejected
 * optimistic mutation. Local persistence must verify this at its boundary.
 */
export function mergeExtractionRecords(
  local: ExtractionRecord[] | undefined,
  remote: ExtractionRecord[] | undefined,
  liveLogs: readonly { id: string }[],
  deleted: Readonly<Record<string, number>>,
): ExtractionRecord[] | undefined {
  if (local === undefined && remote === undefined) return undefined
  const records = new Map<string, IndexedRecord>()
  collect(local, records)
  collect(remote, records)
  const liveIds = new Set(liveLogs.map(log => log.id))
  return Array.from(records.values(), item => item.record).filter(record =>
    liveIds.has(record.logId) || !Object.hasOwn(deleted, record.logId) || !Number.isFinite(deleted[record.logId]),
  )
}
