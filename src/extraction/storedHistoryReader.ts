import { readExtractionRecords } from './records'
import type { ExtractionCupAnchor, ExtractionRecord, StagedExtraction } from './records'

export const EXTRACTION_RECORDS_KEY = 'brewmate.extraction-records.v1'

interface ExtractionSnapshot {
  records?: ExtractionRecord[]
  staged: StagedExtraction
}

export function parseExtractionSnapshot(raw: string | null): ExtractionSnapshot {
  if (raw === null) return { staged: new Map() }
  let parsed: unknown
  try { parsed = JSON.parse(raw) }
  catch { throw new Error('Исходные измерения повреждены. Скачайте файл восстановления.') }
  if (Array.isArray(parsed)) return { records: readExtractionRecords(parsed), staged: new Map() }
  const wrapper = parsed as { version?: unknown; records?: unknown; staged?: unknown } | null
  const invalid = () => new Error('Исходные измерения имеют несовместимый формат. Скачайте файл восстановления.')
  if (!wrapper || wrapper.version !== 1 || !Array.isArray(wrapper.records) ||
      !Array.isArray(wrapper.staged) || !wrapper.staged.length || Object.keys(wrapper).length !== 3) throw invalid()
  const pending = wrapper.staged.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object' || !('record' in entry) || !('anchor' in entry) || Object.keys(entry).length !== 2) throw invalid()
    const anchor = entry.anchor as ExtractionCupAnchor | null
    if (anchor !== null && (!anchor || typeof anchor !== 'object' ||
      !Number.isFinite(anchor.createdAt) || !Number.isFinite(anchor.startedAt) || Object.keys(anchor).length !== 2)) throw invalid()
    return { record: entry.record, anchor }
  })
  const standard = wrapper.records
  const records = readExtractionRecords([...standard, ...pending.map(entry => entry.record)]) ?? []
  if (records.length !== standard.length + pending.length) throw invalid()
  const staged = new Map<string, ExtractionCupAnchor | null>()
  pending.forEach(({ anchor }, i) => staged.set(records[standard.length + i].id, anchor))
  return { records, staged }
}

export const readStoredExtractionSnapshot = () => parseExtractionSnapshot(localStorage.getItem(EXTRACTION_RECORDS_KEY))

/** Older browsers can keep their original journal deletion path only if
 * the measurement store is absent or observably empty. Unreadable or staged
 * measurements are never treated as absent. Recheck at the write boundary. */
export function hasNoStoredExtractionRecords(): boolean {
  try {
    const raw = localStorage.getItem(EXTRACTION_RECORDS_KEY)
    if (raw === null) return true
    const saved: unknown = JSON.parse(raw)
    return Array.isArray(saved) && saved.length === 0
  } catch {
    return false
  }
}
