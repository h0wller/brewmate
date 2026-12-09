// #130 disposable candidate controls, actual storage and merge modules.
import { afterEach, describe, expect, it } from 'vitest'
import { applyLocalData, mergeLocalBackup } from './applyLocal'
import { emptyData } from './merge'
import type { BrewLog } from '../types'
import type { ExtractionRecord } from '../extraction/records'

const journal = 'brewmate.logs.v1'
const marker = 'brewmate.deleted.v1'
const extraction = 'brewmate.extraction-records.v1'
const cup: BrewLog = {
  id: 'qa130-deleted', title: 'V60', method: 'v60', doseG: 15, waterG: 250,
  tempC: 92, steps: [], startedAt: 1, createdAt: 2, updatedAt: 10, durationS: 120,
}
const record: ExtractionRecord = {
  version: 1, id: 'qa130-record', logId: cup.id,
  cupAnchor: { createdAt: cup.createdAt, startedAt: cup.startedAt },
  measurement: { version: 9, opaque: ['retain', 1] },
}
const { cupAnchor: _anchor, ...unanchored } = { ...record, id: 'qa130-unanchored' }
const survivor = { ...cup, id: 'qa130-survivor', createdAt: 5, startedAt: 4, updatedAt: 12 }
const survivorRecord = { ...record, id: 'qa130-surviving-record', logId: survivor.id, cupAnchor: { createdAt: 5, startedAt: 4 } }
const data = (logs: BrewLog[] = [cup], records: ExtractionRecord[] = [record]) =>
  ({ ...emptyData(), logs, extractionRecords: records })
let state: Record<string, string>
function install(failOn?: string, logs: BrewLog[] = [survivor], records: ExtractionRecord[] = [survivorRecord], deleted = { [cup.id]: 20 }) {
  state = { [journal]: JSON.stringify(logs), [extraction]: JSON.stringify(records), [marker]: JSON.stringify(deleted) }
  bind(failOn)
}
function bind(failOn?: string) {
  globalThis.localStorage = {
    getItem: (key: string) => state[key] ?? null,
    setItem(key: string, value: string) {
      if (key === failOn) throw new Error('synthetic quota failure')
      state[key] = value
    },
  } as unknown as Storage
}
const read = (key: string) => JSON.parse(state[key])
const restore = (incoming = data()) => applyLocalData(mergeLocalBackup(emptyData(), incoming), undefined, incoming.logs)
afterEach(() => { delete (globalThis as unknown as {localStorage?: Storage}).localStorage })

describe('backup import parent witness regression #130', () => {
  it('does not reintroduce exactly anchored observations from a stale deleted parent', () => {
    install()
    for (let replay = 0; replay < 2; replay++) {
      expect(restore()).toEqual([])
      expect(read(journal)).toEqual([survivor])
      expect(read(extraction)).toEqual([survivorRecord])
      expect(read(marker)).toEqual({ [cup.id]: 20 })
    }
  })
  it('keeps unanchored observations even with a winning marker and incoming parent', () => {
    install()
    expect(restore(data([cup], [record, unanchored]))).toEqual([])
    expect(read(extraction)).toEqual([survivorRecord, unanchored])
    expect(read(journal)).toEqual([survivor])
  })
  it('does not prune anchored orphan without an incoming parent witness', () => {
    install()
    expect(restore(data([], [record]))).toEqual([])
    expect(read(extraction)).toEqual([survivorRecord, record])
  })
  it('refuses mismatched parent identity before any write', () => {
    install()
    const before = { ...state }
    expect(() => restore(data([{ ...cup, startedAt: 999 }]))).toThrow(/измерен/)
    expect(state).toEqual(before)
  })
  it('keeps a genuinely newer surviving parent and its observation', () => {
    install(undefined, [survivor, { ...cup, updatedAt: 30 }])
    expect(restore()).toEqual([])
    expect(read(journal)).toContainEqual({ ...cup, updatedAt: 30 })
    expect(read(extraction)).toContainEqual(record)
    expect(read(marker)).toEqual({ [cup.id]: 20 })
  })
  it.each([marker, journal])('preserves raw records on failed %s write and prunes only on explicit retry', failOn => {
    install(failOn)
    expect(restore().length).toBeGreaterThan(0)
    expect(read(extraction)).toContainEqual(record)
    expect(read(journal)).toEqual([survivor])
    bind()
    expect(restore()).toEqual([])
    expect(read(extraction)).toEqual([survivorRecord])
    expect(read(marker)).toEqual({ [cup.id]: 20 })
  })
  it('retains existing staged orphan even with matching incoming parent', () => {
    install()
    state[extraction] = JSON.stringify({ version: 1, records: [survivorRecord], staged: [{ record, anchor: record.cupAnchor }] })
    expect(restore()).toEqual([])
    expect(read(extraction)).toEqual({ version: 1, records: [survivorRecord], staged: [{ record, anchor: record.cupAnchor }] })
  })
})
