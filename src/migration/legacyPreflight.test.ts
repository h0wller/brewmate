import { describe, expect, it } from 'vitest'
import { DATA_KEYS, EXTRACTION_RECORDS_KEY } from '../storage'
import { activeBrewSessionKey } from '../brewlog/activeSession'
import { captureLegacySource } from './legacyPreflight'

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
