import { describe, expect, it, vi } from 'vitest'
import { readExtractionRecords, mergeExtractionRecords } from './records'
import type { ExtractionRecord } from './records'
import { buildPayload, emptyData, mergeData, sanitizeData } from '../sync/merge'
import { syncWithStore } from '../sync/sync'
import type { BrewLog } from '../types'
import { makeBackup, parseBackupJson } from '../backup'
import { emptyProfile } from '../grinders/profile'
import { repeatPlanFromLog } from '../brewlog/repeatPlan'

const log: BrewLog = {
  id: 'cup', title: 'V60', method: 'v60', doseG: 15, waterG: 250, tempC: 92,
  steps: [{ duration: 30, pourTo: 250 }], startedAt: 1, durationS: 120, createdAt: 1, updatedAt: 10,
}
const reading = { version: 1, readings: [{ tdsPercent: 1.38, source: 'manual', instrument: 'difluid-r2', recordedAtMs: 10 }], selectedReadingIndex: 0 }
const cupAnchor = { createdAt: log.createdAt, startedAt: log.startedAt }
const record: ExtractionRecord = { version: 1, id: 'measurement-a', logId: log.id, cupAnchor, measurement: reading }
const future: ExtractionRecord = { version: 1, id: 'measurement-future', logId: log.id, cupAnchor, measurement: { version: 2, opaque: { bytes: [1, 2, 3] } } }
const second: ExtractionRecord = { ...record, id: 'measurement-b', measurement: { ...reading, selectedReadingIndex: 0, hint: 'separate observation' } }
const data = (logs: BrewLog[], records?: ExtractionRecord[], deleted = {}) =>
  sanitizeData({ logs, ...(records === undefined ? {} : { extractionRecords: records }), deleted })
const recordsOf = (value: unknown) => (value as { extractionRecords?: ExtractionRecord[] }).extractionRecords

describe('old-client remote payload compatibility (baseline behavior)', () => {
  it('preserves a top-level measurement collection when a pre-feature-shaped client writes a newer log', () => {
    // At RED this runs the exact pre-feature merge.ts behavior. The optional
    // field is explicitly omitted to model the old AppData shape thereafter.
    const remote = { ...emptyData(), logs: [log], extractionRecords: [record, future] }
    const { extractionRecords: _ignored, ...legacyRemote } = remote
    const legacy = mergeData({ ...emptyData(), logs: [{ ...log, notes: 'old client edit', updatedAt: 30 }] }, sanitizeData(legacyRemote))
    const { extractionRecords: _unused, ...legacyMerged } = legacy as typeof legacy & { extractionRecords?: ExtractionRecord[] }
    const payload = buildPayload(remote, legacyMerged)
    expect(payload.extractionRecords).toEqual(remote.extractionRecords)
    expect(payload.logs).toEqual(legacyMerged.logs)
  })
})

describe('independent immutable extraction record contract', () => {
  it('distinguishes an absent collection from an explicit empty collection', () => {
    expect(readExtractionRecords(undefined)).toBeUndefined()
    expect(readExtractionRecords([])).toEqual([])
    expect(mergeExtractionRecords(undefined, undefined, [], {})).toBeUndefined()
  })
  it('preserves complete raw nested unknown versions and additive fields', () => {
    const input = [{ ...future, extension: { more: 'data' } }]
    const before = JSON.stringify(input)
    expect(readExtractionRecords(input)).toEqual(input)
    expect(mergeExtractionRecords(undefined, input, [log], {})).toEqual(input)
    expect(JSON.stringify(input)).toBe(before)
  })
  // Wrap array-valued fixtures: Vitest otherwise spreads each array as args.
  it.each([null, {}, 1, '[]', [null], [{ ...record, version: 2 }],
    [{ ...record, id: '' }], [{ ...record, logId: 7 }],
    [{ ...record, measurement: undefined }], [{ ...record, measurement: { x: Infinity } }],
    [record, { ...record, measurement: { version: 2 } }],
  ].map(raw => ({ raw })))('fails closed on a malformed envelope or divergent duplicate $raw', ({ raw }) => {
    expect(() => readExtractionRecords(raw)).toThrow(/измерен/)
  })
  it('rejects sparse arrays, inherited IDs and non-JSON nested values without dropping them', () => {
    const inherited = Object.create({ id: record.id })
    Object.assign(inherited, { version: 1, logId: record.logId, measurement: reading })
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    for (const raw of [new Array(1), [inherited], [{ ...record, measurement: cyclic }],
      [{ ...record, measurement: Object.assign(new Array(3), { 0: 1, 2: 2 }) }], [{ ...record, measurement: new Date(0) }]]) {
      expect(() => readExtractionRecords(raw)).toThrow(/измерен/)
    }
  })
  it('deduplicates equivalent immutable records independent of object key order', () => {
    const reordered = { measurement: reading, cupAnchor: { startedAt: log.startedAt, createdAt: log.createdAt }, logId: log.id, id: record.id, version: 1 as const }
    expect(mergeExtractionRecords([record], [reordered], [log], {})).toEqual([record])
    expect(readExtractionRecords([record, reordered])).toEqual([record])
  })
  it('unions distinct observations without choosing a winner by log updatedAt', () => {
    const merged = mergeExtractionRecords([record], [second, future], [log], {})
    expect(merged).toHaveLength(3)
    expect(new Set(merged?.map(r => r.id))).toEqual(new Set([record.id, second.id, future.id]))
  })
  it('refuses contradictory copies of a record ID regardless of direction', () => {
    const conflict = { ...record, measurement: { version: 2, opaque: true } }
    expect(() => mergeExtractionRecords([record], [conflict], [log], {})).toThrow(/измерен/)
    expect(() => mergeExtractionRecords([conflict], [record], [log], {})).toThrow(/измерен/)
  })
  it('retains orphan data without a confirmed parent tombstone and prunes a deleted parent only', () => {
    expect(mergeExtractionRecords([record, future], undefined, [], {})).toEqual([record, future])
    expect(mergeExtractionRecords([record, future], undefined, [], { cup: 20 })).toEqual([record, future])
    expect(mergeExtractionRecords([record, future], undefined, [], { cup: 20 }, [log])).toEqual([])
    expect(mergeExtractionRecords([record, future], undefined, [log], { cup: 5 })).toEqual([record, future])
    expect(mergeExtractionRecords([record], undefined, [], Object.create({ cup: 20 }))).toEqual([record])
  })
})

describe('extraction at sync and backup boundaries', () => {
  it('retains sidecar measurements across a newer log with no measurement field in either direction', () => {
    const measured = data([log], [record, future])
    const newer = data([{ ...log, notes: 'newer', updatedAt: 30 }])
    for (const merged of [mergeData(measured, newer), mergeData(newer, measured)]) {
      expect(merged.logs[0].notes).toBe('newer')
      expect(recordsOf(merged)).toEqual([record, future])
      expect(recordsOf(buildPayload({}, merged))).toEqual([record, future])
    }
  })
  it('does not drop an unknown nested version on backup roundtrip or old-format import', () => {
    const measured = data([log], [future, record])
    const backup = makeBackup(measured, emptyProfile())
    const restored = sanitizeData(parseBackupJson(JSON.stringify(backup)))
    expect(recordsOf(restored)).toEqual([future, record])
    expect(recordsOf(mergeData(restored, data([log])))).toEqual([future, record])
    expect(repeatPlanFromLog(restored.logs[0])).not.toHaveProperty('measurement')
    expect(repeatPlanFromLog(restored.logs[0])).not.toHaveProperty('extractionRecords')
  })
  it('rejects malformed collections on import instead of replacing them with empty data', () => {
    expect(() => sanitizeData(parseBackupJson(JSON.stringify({ logs: [log], extractionRecords: { version: 2, opaque: true } })))).toThrow(/измерен/)
  })
  it('honors parent deletion without resurrecting its measurements from an old backup', () => {
    const measured = data([log], [record])
    const deleted = data([], undefined, { cup: 20 })
    const merged = mergeData(measured, deleted)
    expect(merged.logs).toEqual([])
    expect(recordsOf(merged)).toEqual([])
    expect(recordsOf(mergeData(merged, measured))).toEqual([])
    expect(recordsOf(mergeData(measured, data([], undefined, { cup: 5 })))).toEqual([record])
  })
  it('preserves measurements on the first insert and in a stale-log remote update', async () => {
    const local = data([log], [record])
    const remote = { ...emptyData(), logs: [{ ...log, notes: 'remote edit', updatedAt: 30 }], extractionRecords: [future] }
    for (const existing of [null, { data: remote, updatedAt: '2026-01-01T00:00:00.000Z' }]) {
      const insert = vi.fn(async (_row: unknown) => ({ inserted: true }))
      const update = vi.fn(async (_row: unknown) => ({ updated: true }))
      const merged = await syncWithStore('synthetic', local, { read: async () => existing, insert, update })
      const call = (existing ? update : insert).mock.calls[0][0] as { data: unknown }
      expect(recordsOf(call.data)).toEqual(recordsOf(merged))
      expect(recordsOf(merged)).toHaveLength(existing ? 2 : 1)
    }
  })
  it('prunes a deleted parent on first insert, without writing a surviving observation as a new log', async () => {
    const local = data([log], [record], { cup: 20 })
    const insert = vi.fn(async (_row: unknown) => ({ inserted: true }))
    const update = vi.fn(async () => ({ updated: true }))
    const merged = await syncWithStore('synthetic', local, { read: async () => null, insert, update })
    expect(merged.logs).toEqual([])
    expect(recordsOf(merged)).toEqual([])
    expect(insert.mock.calls[0][0]).toMatchObject({ data: { logs: [], extractionRecords: [], deleted: { cup: 20 } } })
    expect(update).not.toHaveBeenCalled()
  })
  it('blocks remote updates for contradictory IDs or unsupported outer envelopes', async () => {
    for (const incoming of [[{ ...record, measurement: { version: 2, opaque: true } }], { version: 9, opaque: true }]) {
      const insert = vi.fn(async () => ({ inserted: true }))
      const update = vi.fn(async () => ({ updated: true }))
      await expect(syncWithStore('synthetic', data([log], [record]), {
        read: async () => ({ data: { logs: [log], extractionRecords: incoming }, updatedAt: '2026-01-01T00:00:00.000Z' }),
        insert, update,
      })).rejects.toThrow(/измерен/)
      expect(update).not.toHaveBeenCalled()
      expect(insert).not.toHaveBeenCalled()
    }
  })
})

describe('durable observation parent identity (A-02/A-04)', () => {
  const anchored = { ...record, cupAnchor: { createdAt: log.createdAt, startedAt: log.startedAt } }
  const replacement = { ...log, createdAt: 21, startedAt: 21, updatedAt: 30 }
  it('refuses a fresh client receiving a legacy-replaced parent and an unchanged observation before PATCH', async () => {
    const remote = data([replacement], [anchored])
    const update = vi.fn(async () => ({ updated: true }))
    const insert = vi.fn(async () => ({ inserted: true }))
    await expect(syncWithStore('synthetic', emptyData(), {
      read: async () => ({ data: remote, updatedAt: '2026-01-01T00:00:00.000Z' }), update, insert,
    })).rejects.toThrow(/чашк/)
    expect(update).not.toHaveBeenCalled()
    expect(insert).not.toHaveBeenCalled()
  })
  it('refuses mismatched parent even if a tombstone would remove it', () => {
    expect(() => mergeData(emptyData(), data([replacement], [anchored], { cup: 40 }))).toThrow(/чашк/)
  })
  it('does not prune an orphan whose parent identity is no longer witnessed', () => {
    const orphan = data([], [anchored], { cup: 40 })
    expect(mergeData(orphan, emptyData()).extractionRecords).toEqual([anchored])
    expect(mergeData(data([log], [anchored]), data([], undefined, { cup: 40 })).extractionRecords).toEqual([])
  })
  it('preserves unanchored legacy raw data without assigning deletion identity', () => {
    const { cupAnchor: _ignored, ...legacy } = record
    expect(mergeData(data([log], [legacy]), data([], undefined, { cup: 40 })).extractionRecords).toEqual([legacy])
    expect(readExtractionRecords([legacy])).toEqual([legacy])
  })
  it.each([{ createdAt: '1', startedAt: 1 }, { createdAt: 1 }, null])('rejects malformed present anchor %j', cupAnchor => {
    expect(() => readExtractionRecords([{ ...record, cupAnchor }])).toThrow(/измерен/)
  })
  it('rejects a reused parent ID as observation ID without silently cleaning it', () => {
    expect(() => readExtractionRecords([{ ...anchored, id: log.id }])).toThrow(/измерен/)
  })
})
