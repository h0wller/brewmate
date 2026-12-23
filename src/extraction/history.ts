import type { BrewLog } from '../types'
import { readJournalForBackup, readStoredDeleted } from '../storage'
import { readStoredExtractionSnapshot } from './storedHistoryReader'
import { assertExtractionRecordParents, matchesExtractionCup, matchesExtractionRecordCup } from './records'
import type { ExtractionRecord } from './records'

type Cup = Pick<BrewLog, 'id' | 'createdAt' | 'startedAt'>
type History = { records: ExtractionRecord[]; warning?: string; unanchored?: boolean }
const forCup = (records: ExtractionRecord[], cup: Cup) => records.filter(record => matchesExtractionRecordCup(record, cup))

/** Strict read: an incompatible collection is not an empty history.
 * A stale displayed cup cannot borrow readings from a different stored cup.
 * Staged recovery-only records stay hidden until the parent is witnessed.
 */
export function readExtractionHistory(cup: Cup): History {
  try {
    const snapshot = readStoredExtractionSnapshot()
    if (!snapshot.records?.some(record => record.logId === cup.id)) return { records: [] }
    const source = readJournalForBackup()
    if (source.entries === null) throw new Error('Исходный журнал несовместим')
    const matches = source.entries.filter(log => log && log.id === cup.id)
    const current = matches[0]
    const deleted = readStoredDeleted()
    if (matches.length !== 1 || !Number.isFinite(current.createdAt) ||
        !Number.isFinite(current.startedAt) || !matchesExtractionCup(cup, current) ||
        (current.updatedAt !== undefined && !Number.isFinite(current.updatedAt)) ||
        (Object.hasOwn(deleted, current.id) && deleted[current.id] >= (current.updatedAt ?? 0))) {
      return { records: [], warning: 'Сохранённая чашка изменилась или удалена. Обновите журнал.' }
    }
    const related = (snapshot.records ?? []).filter(record => record.logId === cup.id)
    assertExtractionRecordParents(related, [current])
    return { records: forCup(related, cup).filter(record =>
      !snapshot.staged.has(record.id) || matchesExtractionCup(snapshot.staged.get(record.id), current)),
      unanchored: related.some(record => !Object.hasOwn(record, 'cupAnchor')) }
  } catch {
    return { records: [], warning: 'Не удалось прочитать сохранённые измерения. Исходные данные не изменены.' }
  }
}

/** Same-document measurement saves do not emit the native storage event. */
export const EXTRACTION_HISTORY_CHANGED = 'brewmate:extraction-history-changed'

export function notifyExtractionHistoryChanged(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(EXTRACTION_HISTORY_CHANGED))
}
