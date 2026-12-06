/** Independent immutable extraction records, keyed by their own IDs. */
export interface ExtractionRecord {
  version: 1
  id: string
  logId: string
  measurement: unknown
}
export function readExtractionRecords(_raw: unknown): ExtractionRecord[] | undefined {
  return undefined
}
export function mergeExtractionRecords(
  _local: ExtractionRecord[] | undefined,
  _remote: ExtractionRecord[] | undefined,
  _liveLogs: readonly { id: string }[],
  _deleted: Readonly<Record<string, number>>,
): ExtractionRecord[] | undefined {
  return undefined
}
