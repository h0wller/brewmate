import { assertJournalMutationHeld } from '../journalMutation'
import { readJournalForBackup, readStoredDeleted } from '../storage'
import { commitExtractionRestore, planExtractionRestore } from './backupRecords'
import { readExtractionMeasurement, readMassObservation } from './measurement'
import { matchesExtractionRecordCup, readExtractionRecords } from './records'
import type { ExtractionRecord } from './records'
import { EXTRACTION_RECORDS_KEY, readStoredExtractionSnapshot } from './storedHistoryReader'

function readParent(record: ExtractionRecord) {
  const journal = readJournalForBackup()
  if (journal.entries === null) throw new Error('Журнал защищён. Исходные данные не изменены.')
  const deleted = readStoredDeleted()
  const matches = journal.entries.filter(log => log && log.id === record.logId)
  const parent = matches[0]
  if (matches.length !== 1 || !parent || !matchesExtractionRecordCup(record, parent) ||
      (Object.hasOwn(deleted, parent.id) && deleted[parent.id] >= (parent.updatedAt ?? 0))) {
    throw new Error('Чашка изменилась или удалена. Замер не сохранён.')
  }
  return { entries: journal.entries, parent, deleted }
}

export class MeasurementWriteFailed extends Error {}

/** One immutable manual observation. All data comes from fresh local storage
 * inside the existing lock; the form never rewrites the journal or contacts a provider. */
export function appendManualMeasurement(record: ExtractionRecord) {
  appendObservation(record, 'manual')
}

/** Explicit mass-only write uses the same durable transaction and readback. */
export function appendMassObservation(record: ExtractionRecord) {
  appendObservation(record, 'mass')
}

function appendObservation(record: ExtractionRecord, expected: 'manual' | 'ble' | 'mass') {
  assertJournalMutationHeld()
  const entered = readExtractionMeasurement(record.measurement)
  if (expected === 'mass' ? !readMassObservation(record.measurement) : !entered || entered.readings.some(reading => reading.source !== expected)) {
    throw new Error(expected === 'ble' ? 'Измерение с R2 не подтверждено.' : 'Введённые измерения не подтверждены.')
  }
  const { entries, deleted } = readParent(record)
  const source = localStorage.getItem(EXTRACTION_RECORDS_KEY)
  const plan = planExtractionRestore(source, [record], entries, deleted)
  if (plan && !commitExtractionRestore(plan, localStorage, entries, deleted, expected !== 'ble')) {
    throw new MeasurementWriteFailed('Замер не подтверждён в хранилище. Повторите сохранение.')
  }
  if (expected !== 'ble') {
    try {
      // A byte-exact collection witness alone is not enough: independently
      // check the current cup and the complete immutable observation again.
      const { parent } = readParent(record)
      const persisted = readStoredExtractionSnapshot()
      const found = persisted.records?.find(item => item.id === record.id)
      if (!found || persisted.staged.size || !matchesExtractionRecordCup(found, parent) ||
          (parent.updatedAt !== undefined && !Number.isFinite(parent.updatedAt))) throw new Error()
      readExtractionRecords([found, record])
      return
    } catch {
      throw new MeasurementWriteFailed('Замер не подтверждён в хранилище. Повторите сохранение.')
    }
  }
  const { parent } = readParent(record)
  const persisted = readStoredExtractionSnapshot()
  if (!persisted.records?.some(item => item.id === record.id && matchesExtractionRecordCup(item, parent))) {
    throw new Error('Замер не подтверждён в хранилище. Повторите сохранение.')
  }
}

/** A confirmed R2 session is stored exactly like a manual observation, but the
 * persisted record keeps its Bluetooth provenance instead of being relabelled. */
export function appendBleMeasurement(record: ExtractionRecord) {
  appendObservation(record, 'ble')
}
