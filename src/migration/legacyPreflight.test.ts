import { describe, expect, it } from 'vitest'
import { DATA_KEYS, EXTRACTION_RECORDS_KEY } from '../storage'
import { activeBrewSessionKey } from '../brewlog/activeSession'
import { emptyData, mergeData, sanitizeData } from '../sync/merge'
import { captureLegacySource, inspectLegacyConflicts } from './legacyPreflight'

function fixture(initial: [string, string][] = []) {
  const values = new Map(initial)
  const reads: string[] = []
  const source = {
    get length() { return values.size },
    key(index: number) { return [...values.keys()][index] ?? null },
    getItem(key: string) { reads.push(key); return values.get(key) ?? null },
  }
  return { values, reads, source }
}

describe('read-only legacy migration preflight spike', () => {
  it('captures every known data key verbatim, preserving missing keys and opaque metadata, without reading credentials', () => {
    const raw = ' [ { "id": "cup", "provenance": { "version": 999, "opaque": [1,2] } } ] '
    const staged = '{"version":1,"records":[],"staged":[{"record":{"id":"m"},"anchor":null}]}'
    const { values, reads, source } = fixture([
      ['brewmate.logs.v1', raw],
      [EXTRACTION_RECORDS_KEY, staged],
      ['brewmate.deleted.v1', '{"retired":0}'],
      ['brewmate.grinder.v1', 'null'],
      ['brewmate.ai.v1', 'synthetic secret'],
      ['brewmate.sync.v1', 'synthetic credentials'],
      ['unrelated', 'not ours'],
    ])
    const before = [...values]
    expect(captureLegacySource(source)).toEqual({
      status: 'captured',
      entries: DATA_KEYS.map(key => ({ key, raw: values.get(key) ?? null })),
    })
    expect(reads).toEqual([...DATA_KEYS, ...DATA_KEYS])
    expect([...values]).toEqual(before)
  })

  it('blocks on any unfinished session key, including corrupt or orphaned drafts, without reading its contents', () => {
    const key = activeBrewSessionKey('missing/recipe')
    const { values, reads, source } = fixture([[key, 'not json']])
    expect(captureLegacySource(source)).toEqual({ status: 'blocked', reason: 'active_session' })
    expect(reads).toEqual([])
    expect(values.get(key)).toBe('not json')
  })

  it('does not interpret missing data as empty JSON or silently sanitize malformed data', () => {
    const { values, source } = fixture([['brewmate.logs.v1', '{broken']])
    expect(captureLegacySource(source)).toEqual({ status: 'blocked', reason: 'invalid_json' })
    expect(values.get('brewmate.logs.v1')).toBe('{broken')
  })

  it('detects a changed persisted value between the two read passes', () => {
    const key = 'brewmate.recipes.v1'
    const { source, values } = fixture([[key, '[]']])
    const changing = {
      get length() { return source.length },
      key: source.key,
      getItem(k: string) {
        const previous = source.getItem(k)
        if (k === key) values.set(key, '[{"id":"new"}]')
        return previous
      },
    }
    expect(captureLegacySource(changing)).toEqual({ status: 'blocked', reason: 'source_changed' })
    expect(values.get(key)).toBe('[{"id":"new"}]')
  })

  it('blocks if a session appears while data is being read', () => {
    const { source, values } = fixture()
    const changing = {
      get length() { return source.length },
      key: source.key,
      getItem(key: string) {
        values.set(activeBrewSessionKey('new'), '{}')
        return source.getItem(key)
      },
    }
    expect(captureLegacySource(changing)).toEqual({ status: 'blocked', reason: 'active_session' })
    expect(values.get(activeBrewSessionKey('new'))).toBe('{}')
  })

  it('fails closed on storage access errors, rather than producing an empty successful capture', () => {
    const { source } = fixture()
    expect(captureLegacySource({
      ...source,
      getItem() { throw new Error('storage unavailable') },
    })).toEqual({ status: 'blocked', reason: 'read_failed' })
    expect(captureLegacySource({
      ...source,
      get length(): number { throw new Error('storage unavailable') },
    })).toEqual({ status: 'blocked', reason: 'read_failed' })
  })

  it('blocks when storage enumeration changes underneath the scan', () => {
    const { source } = fixture([['unrelated', 'value']])
    expect(captureLegacySource({
      ...source,
      key() { return null },
    })).toEqual({ status: 'blocked', reason: 'source_changed' })
  })
})


describe('read-only shared tombstone diagnostics', () => {
  function inspect(initial: [string, string][]) {
    const { source, values } = fixture(initial)
    const capture = captureLegacySource(source)
    expect(capture.status).toBe('captured')
    if (capture.status !== 'captured') throw new Error('test fixture did not capture')
    const before = JSON.stringify(capture)
    const report = inspectLegacyConflicts(capture)
    expect(JSON.stringify(capture)).toBe(before)
    expect([...values]).toEqual(initial)
    return report
  }

  it('distinguishes records newer than a tombstone from covered records, without changing either', () => {
    expect(inspect([
      ['brewmate.recipes.v1', '[{"id":"stale","updatedAt":10},{"id":"covered","updatedAt":3},{"id":"equal","updatedAt":5},{"id":"legacy"}]'],
      ['brewmate.deleted.v1', '{"stale":5,"covered":5,"equal":5,"legacy":0}'],
    ])).toEqual([
      { key: 'brewmate.recipes.v1', index: 0, code: 'record_newer_than_marker' },
      { key: 'brewmate.recipes.v1', index: 1, code: 'marker_covers_record' },
      { key: 'brewmate.recipes.v1', index: 2, code: 'marker_covers_record' },
      { key: 'brewmate.recipes.v1', index: 3, code: 'marker_covers_record' },
    ])
  })

  it('uses savedAt for dial-in and detects duplicates across the shared ID namespace', () => {
    expect(inspect([
      ['brewmate.recipes.v1', '[{"id":"same"},{"id":"same"}]'],
      ['brewmate.logs.v1', '[{"id":"same"}]'],
      ['brewmate.dial-in-profiles.v1', '[{"id":"dial","savedAt":11}]'],
      ['brewmate.deleted.v1', '{"dial":10}'],
    ])).toEqual([
      { key: 'brewmate.recipes.v1', index: 1, code: 'duplicate_id' },
      { key: 'brewmate.logs.v1', index: 0, code: 'duplicate_id' },
      { key: 'brewmate.dial-in-profiles.v1', index: 0, code: 'record_newer_than_marker' },
    ])
  })

  it('flags malformed shapes, invalid ID and invalid revision instead of sanitizing', () => {
    expect(inspect([
      ['brewmate.recipes.v1', '{}'],
      ['brewmate.cupping.v1', '[null,{"id":""},{"id":"valid","updatedAt":"7"}]'],
      ['brewmate.beans.v1', '[{"id":"bean","updatedAt":1e999}]'],
      ['brewmate.deleted.v1', '{"bad":"5"}'],
    ])).toEqual([
      { key: 'brewmate.deleted.v1', code: 'invalid_markers' },
      { key: 'brewmate.recipes.v1', code: 'invalid_collection' },
      { key: 'brewmate.cupping.v1', index: 0, code: 'invalid_id' },
      { key: 'brewmate.cupping.v1', index: 1, code: 'invalid_id' },
      { key: 'brewmate.cupping.v1', index: 2, code: 'invalid_revision' },
      { key: 'brewmate.beans.v1', index: 0, code: 'invalid_revision' },
    ])
  })

  it('uses the GrindCheck at revision that merge actually uses when updatedAt is absent', () => {
    const check = { id: 'check', at: 100, setting: 5, size: 'medium', d10: 200, d50: 500, d90: 900, n: 1000 }
    const sanitized = sanitizeData({ grindChecks: [check] })
    expect(sanitized.grindChecks.map(c => c.updatedAt)).toEqual([100])
    expect(mergeData(
      { ...emptyData(), grindChecks: sanitized.grindChecks },
      { ...emptyData(), deleted: { check: 50 } },
    ).grindChecks.map(c => c.id)).toEqual(['check'])

    expect(inspect([
      ['brewmate.grindchecks.v1', JSON.stringify([check])],
      ['brewmate.deleted.v1', '{"check":50}'],
    ])).toEqual([
      { key: 'brewmate.grindchecks.v1', index: 0, code: 'record_newer_than_marker' },
    ])
  })

  it('still flags explicit invalid GrindCheck revisions and keeps other malformed checks', () => {
    expect(inspect([
      ['brewmate.grindchecks.v1', '[{"id":"bad","at":100,"updatedAt":"7"},{"id":"noRevision"},null]'],
      ['brewmate.deleted.v1', '{"bad":50,"noRevision":50}'],
    ])).toEqual([
      { key: 'brewmate.grindchecks.v1', index: 0, code: 'invalid_revision' },
      { key: 'brewmate.grindchecks.v1', index: 1, code: 'invalid_revision' },
      { key: 'brewmate.grindchecks.v1', index: 2, code: 'invalid_id' },
    ])
  })

  it('uses own marker properties, not inherited prototype names', () => {
    expect(inspect([
      ['brewmate.grindchecks.v1', '[{"id":"constructor","at":1},{"id":"__proto__","updatedAt":1}]'],
      ['brewmate.deleted.v1', '{"__proto__":0}'],
    ])).toEqual([
      { key: 'brewmate.grindchecks.v1', index: 1, code: 'record_newer_than_marker' },
    ])
  })

  it('does not imply semantic validation of measurements, grinder, or photo profiles', () => {
    expect(inspect([
      [EXTRACTION_RECORDS_KEY, '{"version":999,"opaque":true}'],
      ['brewmate.grinder.v1', 'null'],
      ['brewmate.photo-grind-profiles.v1', '[{"grinderId":"test","size":"fine"}]'],
      ['brewmate.logs.v1', '[{"id":"cup","provenance":{"version":999}}]'],
    ])).toEqual([])
  })
})
