import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ExtractionRecord } from './records'
import { EXTRACTION_RECORDS_KEY } from './storedHistoryReader'
import { appendManualMeasurement, MeasurementWriteFailed } from './appendManualMeasurement'

const { readJournal, readDeleted } = vi.hoisted(() => ({ readJournal: vi.fn(), readDeleted: vi.fn() }))
vi.mock('../journalMutation', () => ({ assertJournalMutationHeld: vi.fn() }))
vi.mock('../storage', () => ({ readJournalForBackup: readJournal, readStoredDeleted: readDeleted }))

const cup = { id: 'cup', createdAt: 10, startedAt: 9, updatedAt: 20 }
const record: ExtractionRecord = { version: 1, id: 'reading', logId: cup.id,
  cupAnchor: { createdAt: cup.createdAt, startedAt: cup.startedAt },
  measurement: { version: 1, readings: [{ source: 'manual', instrument: 'other-refractometer',
    tdsPercent: 1.4, recordedAtMs: 21 }], selectedReadingIndex: 0 },
}

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks() })

describe('manual observation final confirmation', () => {
  it.each(['parent changed','parent deleted','staged','exact'] as const)('checks the live cup and unstaged observation after the write (%s)', mode => {
    let written = false
    let raw: string|null = null
    readJournal.mockImplementation(() => ({ entries: written && mode === 'parent changed'
      ? [{ ...cup, createdAt: 99 }] : [cup] }))
    readDeleted.mockImplementation(() => written && mode === 'parent deleted' ? { [cup.id]: cup.updatedAt } : {})
    const store = {
      getItem: vi.fn((key: string) => key === EXTRACTION_RECORDS_KEY ? raw : null),
      setItem: vi.fn((key: string, value: string) => {
        expect(key).toBe(EXTRACTION_RECORDS_KEY)
        raw=value; written=true
        if(mode==='staged')raw=JSON.stringify({ version: 1, records: [], staged: [{ record, anchor: record.cupAnchor }] })
      }),
    }
    vi.stubGlobal('localStorage', store)
    if(mode==='exact')expect(()=>appendManualMeasurement(record)).not.toThrow()
    else expect(()=>appendManualMeasurement(record)).toThrow(MeasurementWriteFailed)
    expect(store.setItem).toHaveBeenCalledOnce()
  })
})
