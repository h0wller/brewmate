/** Experimental epoch-ms admission shared by staged import and protected
 * wire snapshots. No storage, network, normalization or calendar validation.
 * Only known identity/order fields are interpreted; other semantic/shape
 * checks remain with the existing domain validators.
 */
export function safeEpochMs(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function dataObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function safePresentClocks(record: Record<string, unknown>, fields: readonly string[]): boolean {
  return fields.every(field => !Object.hasOwn(record, field) || safeEpochMs(record[field]))
}

function safeCupAnchor(record: Record<string, unknown>): boolean {
  return !Object.hasOwn(record, 'cupAnchor') || !dataObject(record.cupAnchor) ||
    safePresentClocks(record.cupAnchor, ['createdAt', 'startedAt'])
}

const CLOCK_COLLECTIONS = [
  'recipes', 'sessions', 'beans', 'logs', 'grindChecks', 'dialInProfiles',
  'photoProfiles', 'deleted', 'extractionRecords', 'retiredExtractionIds',
] as const
export type ClockCollection = typeof CLOCK_COLLECTIONS[number]

/** Missing optional clocks stay absent. Do not sanitize shape, coerce values,
 * recurse into opaque measurements or infer precision from a timestamp.
 * The retirement ledger is wire-only in the current experiment.
 */
export function safeCollectionClocks(collection: ClockCollection, value: unknown): boolean {
  if (collection === 'deleted') {
    return !dataObject(value) || Object.values(value).every(safeEpochMs)
  }
  if (collection === 'retiredExtractionIds') {
    return !dataObject(value) || Object.values(value).every(entry =>
      !dataObject(entry) || (safePresentClocks(entry, ['deletedAt']) && safeCupAnchor(entry)))
  }
  if (!Array.isArray(value)) return true
  return value.every(candidate => {
    if (!dataObject(candidate)) return true
    switch (collection) {
      case 'recipes':
        // Preserve the staged-import rule: one safe successor for +1.
        // This is not a guarantee of lifetime revision arithmetic.
        return safePresentClocks(candidate, ['createdAt', 'updatedAt']) &&
          (!Object.hasOwn(candidate, 'updatedAt') || (candidate.updatedAt as number) < Number.MAX_SAFE_INTEGER)
      case 'beans':
      case 'sessions':
        return safePresentClocks(candidate, ['createdAt', 'updatedAt'])
      case 'logs':
        return safePresentClocks(candidate, ['createdAt', 'updatedAt', 'startedAt'])
      case 'grindChecks':
        return safePresentClocks(candidate, ['at', 'createdAt', 'updatedAt'])
      case 'photoProfiles':
        return safePresentClocks(candidate, ['updatedAt'])
      case 'dialInProfiles':
        return safePresentClocks(candidate, ['savedAt'])
      case 'extractionRecords':
        return safeCupAnchor(candidate)
      default:
        return true
    }
  })
}

/** Only after raw numeric/duplicate validation, inspect present known wire
 * fields. A true result is not shape/transition validity or write permission.
 */
export function safeWireClocks(snapshot: unknown): boolean {
  return dataObject(snapshot) && CLOCK_COLLECTIONS.every(collection =>
    !Object.hasOwn(snapshot, collection) || safeCollectionClocks(collection, snapshot[collection]))
}
