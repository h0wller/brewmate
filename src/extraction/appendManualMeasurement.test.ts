import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ExtractionRecord } from './records'
import { EXTRACTION_RECORDS_KEY } from './storedHistoryReader'
import { appendManualMeasurement, appendMassObservation, MeasurementWriteFailed } from './appendManualMeasurement'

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

describe('mass-only writer has the same immutable and anchored proof as manual TDS',()=>{
  const mass:ExtractionRecord={...record,id:'mass-1',measurement:{version:2,actualDryDose:{grams:14,source:'user_reported',recordedAtMs:21}}}
  it('appends a mass report, leaves V1 immutable, retries without rewriting, rejects same-ID change',()=>{
    let raw=JSON.stringify([record])
    readJournal.mockReturnValue({entries:[cup]});readDeleted.mockReturnValue({})
    const store={getItem:vi.fn(()=>raw),setItem:vi.fn((_key:string,value:string)=>{raw=value})}
    vi.stubGlobal('localStorage',store)
    appendMassObservation(mass)
    expect(JSON.parse(raw)).toEqual([record,mass])
    appendMassObservation(mass)
    expect(store.setItem).toHaveBeenCalledOnce()
    expect(()=>appendMassObservation({...mass,measurement:{version:2,actualDryDose:{grams:13,source:'user_reported',recordedAtMs:21}}})).toThrow()
    expect(store.setItem).toHaveBeenCalledOnce()
    expect(()=>appendManualMeasurement(mass)).toThrow()
  })
  it('rejects attached mass if cup identity changes and never writes an invalid payload',()=>{
    readJournal.mockReturnValue({entries:[{...cup,createdAt:99}]});readDeleted.mockReturnValue({})
    const store={getItem:vi.fn(()=>null),setItem:vi.fn()}
    vi.stubGlobal('localStorage',store)
    expect(()=>appendMassObservation(mass)).toThrow()
    expect(()=>appendMassObservation({...mass,measurement:{version:2,actualDryDose:{grams:0,source:'user_reported',recordedAtMs:21}}})).toThrow()
    expect(store.setItem).not.toHaveBeenCalled()
  })
})
