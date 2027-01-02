import { subscribeStorageError, type StorageErrorInfo } from '../storageError'
import { describe, expect, it, vi } from 'vitest'
import { commitExtractionRestore, extractionBackupPayload, extractionImportRecords, planExtractionRestore } from './backupRecords'
import { EXTRACTION_RECORDS_KEY } from './storedHistoryReader'

const cup = { id: 'a', createdAt: 10, startedAt: 9, updatedAt: 20 }
const record = {
  id: 'observation', logId: cup.id, version: 1 as const,
  cupAnchor: { createdAt: 10, startedAt: 9 }, measurement: { version: 9, opaque: [4, { value: 'unchanged' }] },
}

describe('measurement backup boundary', () => {
  it('round-trips an unknown inner version without interpreting it', () => {
    const raw = JSON.stringify([record])
    const file = extractionBackupPayload(raw, [cup], {})
    expect(extractionImportRecords(JSON.parse(JSON.stringify(file)), [cup], {})).toEqual([record])
  })
  it.each(['{broken', '{"version":99}', JSON.stringify([record])])('keeps recovery bytes, not a purported normal backup', raw => {
    const file = extractionBackupPayload(raw, [], {})
    expect(file).toEqual({ rawExtractionRecordsRecovery: raw })
    expect(() => extractionImportRecords(file, [], {})).toThrow(/обычный импорт не применён/)
  })
  it('rejects tombstones at the same timestamp and same-ID cup replacement', () => {
    expect(() => extractionImportRecords({ extractionRecords: [record] }, [cup], { a: 20 })).toThrow()
    expect(() => planExtractionRestore(JSON.stringify([record]), undefined, [{ ...cup, createdAt: 123 }], {})).toThrow()
  })
  it('rejects conflicting immutable-id payloads before writing', () => {
    expect(() => planExtractionRestore(JSON.stringify([record]), [{ ...record, measurement: { version: 9, opaque: [] } }], [cup], {})).toThrow()
  })
  it('final write compares raw bytes and verifies the persisted parent, then retry is idempotent', () => {
    const plan = planExtractionRestore(null, [record], [cup], {})!
    const store = { getItem: vi.fn(() => 'different'), setItem: vi.fn() }
    expect(commitExtractionRestore(plan, store, [cup], {})).toBe(false)
    expect(store.setItem).not.toHaveBeenCalled()
    expect(() => commitExtractionRestore(plan, store, [], {})).toThrow()
    expect(store.setItem).not.toHaveBeenCalled()
    store.getItem.mockReturnValueOnce(null as unknown as string)
    expect(commitExtractionRestore(plan, store, [cup], {})).toBe(true)
    expect(store.setItem).toHaveBeenCalledOnce()
    expect(store.setItem).toHaveBeenCalledWith(EXTRACTION_RECORDS_KEY, JSON.stringify([record]))
    expect(planExtractionRestore(JSON.stringify([record]), [record], [cup], {})).toBeUndefined()
  })
})

it('allows a legacy import after deletion without erasing or resurrecting a dormant observation', () => {
  const saved = JSON.stringify([record])
  const deleted = { a: 20 }
  const unrelated = { ...cup, id: 'b' }
  expect(planExtractionRestore(saved, undefined, [unrelated], deleted, [])).toBeUndefined()
  expect(() => planExtractionRestore(saved, undefined, [{ ...cup, updatedAt: 21 }], deleted, [])).toThrow()
  expect(() => planExtractionRestore(saved, undefined, [unrelated], { a: 2 }, [])).toThrow()
})

it('exports live measurements after deletion while keeping archived raw bytes out of ordinary restore', () => {
  const liveCup = { ...cup, id: 'b' }
  const liveRecord = { ...record, id: 'other-observation', logId: 'b' }
  const raw = JSON.stringify([record, liveRecord])
  const file = extractionBackupPayload(raw, [liveCup], { a: 20 })
  expect(file).toEqual({ extractionRecords: [liveRecord], archivedExtractionRecordsRecovery: raw })
  expect(extractionImportRecords(file, [liveCup], { a: 20 })).toEqual([liveRecord])
})

describe('optional exact readback after an attempted manual write throws',()=>{
  it.each(['exact','missing','changed','unreadable','default'] as const)('reports success only for the opted-in, exact target (%s)',(mode)=>{
    const original={...record,id:'previous'}
    const source=JSON.stringify([original])
    const plan=planExtractionRestore(source,[record],[cup],{})!
    let raw:string|null=source
    let readFails=false
    const store={
      getItem:vi.fn(()=>{if(readFails)throw Error('QA unreadable');return raw}),
      setItem:vi.fn((_key:string,value:string)=>{
        if(mode==='exact'||mode==='default'||mode==='unreadable')raw=value
        if(mode==='changed')raw=JSON.stringify([record]) // lost unrelated opaque record
        if(mode==='unreadable')readFails=true
        throw new DOMException('QA write acknowledgement','QuotaExceededError')
      }),
    }
    const warnings:StorageErrorInfo[]=[]
    const off=subscribeStorageError(e=>warnings.push(e))
    try{
      expect(commitExtractionRestore(plan,store,[cup],{},mode!=='default')).toBe(mode==='exact')
      expect(store.setItem).toHaveBeenCalledOnce()
      expect(warnings).toHaveLength(mode==='exact'?0:1)
      if(mode==='exact')expect(raw).toBe(JSON.stringify([original,record]))
    }finally{off()}
  })
  it('does not attempt a write after raw compare failure, even with exact-recovery opt-in',()=>{
    const plan=planExtractionRestore(null,[record],[cup],{})!
    const store={getItem:vi.fn(()=>JSON.stringify([record])),setItem:vi.fn()}
    expect(commitExtractionRestore(plan,store,[cup],{},true)).toBe(false)
    expect(store.setItem).not.toHaveBeenCalled()
  })
})
