import { describe, expect, it } from 'vitest'
import { EXTRACTION_RECORDS_KEY } from '../storage'
import { GRIND_CHECKS_KEY, PHOTO_GRIND_PROFILES_KEY } from '../grind/store'
import { DIAL_IN_PROFILES_KEY } from '../beans/dialInProfile'
import { captureLegacySource } from './legacyPreflight'
import { encodeProtectedCapture, inspectProtectedImportSource, inspectProtectedSource } from './protectedStage'

const LOG = 'brewmate.logs.v1'
const RECIPES = 'brewmate.recipes.v1'
const DELETED = 'brewmate.deleted.v1'
const max = Number.MAX_SAFE_INTEGER
const unsafe = max + 1
const check = { id: 'check', at: 100, size: 'medium', setting: 12.5, d10: 200.1, d50: 500.5, d90: 900.9, n: 50 }
const photo = { grinderId: 'grinder', size: 'medium', setting: 12.5, measuredSetting: 11.5,
  d50: 500.5, updatedAt: 200, checkId: 'historic-check' }
const cup = { id: 'cup', createdAt: 100, startedAt: 90, updatedAt: 110 }
const observation = { version: 1, id: 'observation', logId: cup.id,
  cupAnchor: { createdAt: cup.createdAt, startedAt: cup.startedAt },
  measurement: { version: 999, opaque: { tds: 9.18, updatedAt: 0.125, createdAt: -1, startedAt: unsafe } } }

function fixture(entries: Record<string, string>, capturedAt = 10) {
  const values = new Map(Object.entries(entries))
  const reads: string[] = []
  const source = {
    get length() { return values.size },
    key(index: number) { return [...values.keys()][index] ?? null },
    getItem(key: string) { reads.push(key); return values.get(key) ?? null },
  }
  const capture = captureLegacySource(source)
  if (capture.status !== 'captured') throw new Error('test capture failed')
  const stage = encodeProtectedCapture(capture, capturedAt)
  if (stage.status !== 'encoded') throw new Error('test stage failed')
  reads.length = 0
  return { values, source, reads, capture, raw: stage.raw }
}

function collection(key: string, value: unknown): Record<string, string> {
  return { [key]: JSON.stringify([value]) }
}

const cases: [string, Record<string, string>][] = [
  ['unsafe recipe revision', collection(RECIPES, { id: 'r', updatedAt: unsafe })],
  ['no safe recipe successor', collection(RECIPES, { id: 'r', updatedAt: max })],
  ['fractional recipe revision', collection(RECIPES, { id: 'r', updatedAt: 1.5 })],
  ['negative recipe creation', collection(RECIPES, { id: 'r', createdAt: -1 })],
  ['non-numeric optional creation', collection(RECIPES, { id: 'r', createdAt: '100' })],
  ['unsafe bean revision', collection('brewmate.beans.v1', { id: 'bean', updatedAt: unsafe })],
  ['unsafe cupping creation', collection('brewmate.cupping.v1', { id: 'session', createdAt: unsafe })],
  ['unsafe cup identity', collection(LOG, { ...cup, createdAt: unsafe })],
  ['fractional start time', collection(LOG, { ...cup, startedAt: 90.5 })],
  ['negative log revision', collection(LOG, { ...cup, updatedAt: -1 })],
  ['unsafe marker', { [DELETED]: JSON.stringify({ retired: unsafe }) }],
  ['fractional marker', { [DELETED]: '{"retired":0.5}' }],
  ['negative marker', { [DELETED]: '{"retired":-1}' }],
  ['unsafe grind fallback', collection(GRIND_CHECKS_KEY, { ...check, at: unsafe })],
  ['unsafe grind at even with explicit revisions', collection(GRIND_CHECKS_KEY, { ...check, at: unsafe, createdAt: 10, updatedAt: 20 })],
  ['fractional explicit grind revision', collection(GRIND_CHECKS_KEY, { ...check, updatedAt: 1.5 })],
  ['unsafe photo revision', collection(PHOTO_GRIND_PROFILES_KEY, { ...photo, updatedAt: unsafe })],
  ['unsafe dial-in revision', collection(DIAL_IN_PROFILES_KEY, { id: 'profile', savedAt: unsafe })],
  ['unsafe cup witness', {
    ...collection(LOG, cup),
    ...collection(EXTRACTION_RECORDS_KEY, { ...observation, cupAnchor: { createdAt: unsafe, startedAt: 90 } }),
  }],
]

describe('experimental field-specific timestamp arithmetic (#221 B2)', () => {
  it.each(cases)('refuses %s without reading or rewriting current source', (_name, entries) => {
    const f = fixture(entries)
    expect(inspectProtectedImportSource(f.raw, f.source)).toEqual({ status: 'blocked', reason: 'unsafe_timestamp' })
    expect(f.reads).toEqual([])
    expect([...f.values]).toEqual(Object.entries(entries))
    expect(JSON.parse(f.raw).entries).toEqual(f.capture.entries)
  })

  it.each([unsafe, 10.5])('refuses unsafe stage clock %s', capturedAt => {
    const f = fixture({}, capturedAt)
    expect(inspectProtectedImportSource(f.raw, f.source)).toEqual({ status: 'blocked', reason: 'unsafe_timestamp' })
    expect(f.reads).toEqual([])
    expect(JSON.parse(f.raw).capturedAtMs).toBe(capturedAt)
  })

  it('accepts known integer fields with one safe recipe successor and ordinary fractional measurements', () => {
    const entries = {
      ...collection(RECIPES, { id: 'r', createdAt: 0, updatedAt: max - 1, doseG: 15.5, tempC: 93.5 }),
      ...collection(LOG, { ...cup, finalG: 35.25, opaque: { updatedAt: 0.5 } }),
      ...collection(EXTRACTION_RECORDS_KEY, observation),
      ...collection(GRIND_CHECKS_KEY, check),
      ...collection(PHOTO_GRIND_PROFILES_KEY, photo),
      [DELETED]: JSON.stringify({ retired: max }),
    }
    const f = fixture(entries)
    expect(inspectProtectedImportSource(f.raw, f.source)).toEqual({ status: 'observed_source_fidelity_checked' })
    expect([...f.values]).toEqual(Object.entries(entries))
    expect(JSON.parse(f.raw).entries).toEqual(f.capture.entries)
    expect(Number.isSafeInteger((max - 1) + 1)).toBe(true)
  })

  it('keeps absent optional legacy fields absent', () => {
    const f = fixture(collection(RECIPES, { id: 'r', doseG: 15.5 }))
    expect(inspectProtectedImportSource(f.raw, f.source)).toEqual({ status: 'observed_source_fidelity_checked' })
    expect(JSON.parse(f.raw).entries).toEqual(f.capture.entries)
  })

  it('does not silently reinterpret the existing limited inspector', () => {
    const f = fixture(collection(RECIPES, { id: 'r', updatedAt: max }))
    expect(inspectProtectedSource(f.raw, f.source)).toEqual({ status: 'observed_source_match' })
    f.reads.length = 0
    expect(inspectProtectedImportSource(f.raw, f.source)).toEqual({ status: 'blocked', reason: 'unsafe_timestamp' })
    expect(f.reads).toEqual([])
  })

  it('keeps numeric fidelity and duplicate-key refusals ahead of field checks', () => {
    const f = fixture({
      [RECIPES]: '[{"id":"r","updatedAt":9007199254740991}]',
      [LOG]: '[{"id":"cup","opaque":{"v":9007199254740993}}]',
    })
    expect(inspectProtectedImportSource(f.raw, f.source)).toEqual({ status: 'blocked', reason: 'numeric_fidelity' })
    const g = fixture({ [RECIPES]: '[{"id":"r","updatedAt":1,"updatedAt":2}]' })
    expect(inspectProtectedImportSource(g.raw, g.source)).toEqual({ status: 'blocked', reason: 'ambiguous_json' })
  })
})
