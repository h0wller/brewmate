import { describe, expect, it } from 'vitest'
import { DATA_KEYS, EXTRACTION_RECORDS_KEY } from '../storage'
import { captureLegacySource } from './legacyPreflight'
import { encodeProtectedCapture, inspectProtectedSource, inspectProtectedStage } from './protectedStage'

const LOG = 'brewmate.logs.v1'
const DELETED = 'brewmate.deleted.v1'

function fixture(key: string, value: string) {
  const values = new Map([[key, value]])
  const reads: string[] = []
  const source = {
    get length() { return values.size },
    key(index: number) { return [...values.keys()][index] ?? null },
    getItem(k: string) { reads.push(k); return values.get(k) ?? null },
  }
  const capture = captureLegacySource(source)
  if (capture.status !== 'captured') throw new Error('test capture failed')
  expect(capture.entries.map(entry => entry.key)).toEqual([...DATA_KEYS])
  const stage = encodeProtectedCapture(capture, 10)
  if (stage.status !== 'encoded') throw new Error('test encoding failed')
  reads.length = 0
  return { values, source, reads, capture, raw: stage.raw }
}

describe('protected stage raw JSON ambiguity (#221 A)', () => {
  it.each([
    ['duplicate marker', DELETED, '{"retired":10,"retired":1}'],
    ['escaped duplicate marker', DELETED, '{"retired":10,"\\u0072etired":1}'],
    ['ambiguous id', LOG, '[{"id":"a","id":"b","updatedAt":1}]'],
    ['nested opaque duplicate', LOG, '[{"id":"a","opaque":{"x":1,"x":2}}]'],
    ['same value duplicate', LOG, '[{"id":"a","opaque":{"x":1,"x":1}}]'],
    ['prototype name duplicate', DELETED, '{"__proto__":1,"__proto__":2}'],
    ['astral escaped duplicate', LOG, '[{"id":"a","opaque":{"🫘":1,"\\ud83e\\uded8":2}}]'],
    ['escaped quote duplicate', LOG, '[{"id":"a","opaque":{"a\\"b":1,"a\\u0022b":2}}]'],
    ['uninterpreted extraction duplicate', EXTRACTION_RECORDS_KEY, '[{"opaque":{"x":1,"x":2}}]'],
  ])('refuses %s without modifying captured bytes', (_label, key, value) => {
    const f = fixture(key, value)
    const raw = f.raw
    expect(inspectProtectedStage(raw)).toEqual({ status: 'blocked', reason: 'ambiguous_json' })
    expect(inspectProtectedSource(raw, f.source)).toEqual({ status: 'blocked', reason: 'ambiguous_json' })
    expect(f.reads).toEqual([])
    expect([...f.values]).toEqual([[key, value]])
    expect(JSON.parse(raw).entries).toEqual(f.capture.entries)
  })

  it.each([
    '[{"id":"a","opaque":[{"x":1},{"x":2}]}]',
    '[{"id":"a","opaque":{"x":1,"nested":{"x":2}}}]',
    '[{"id":"a","opaque":{"a":1," a ":2,"é":3,"e\\u0301":4}}]',
    '[{"id":"a","opaque":{"__proto__":1,"constructor":2}}]',
    '[{"id":"a","opaque":"{\\"x\\":1,\\"x\\":2}"}]',
    '[{"id":"a","opaque":{"\\u0078":1,"y":2},"dose":0.1}]',
  ])('does not confuse distinct keys or literal strings with duplicates', value => {
    const f = fixture(LOG, value)
    expect(inspectProtectedStage(f.raw)).toEqual({ status: 'shared_identity_checked' })
    expect(inspectProtectedSource(f.raw, f.source)).toEqual({ status: 'observed_source_match' })
    expect(f.values.get(LOG)).toBe(value)
  })

  it('refuses an excessively deep raw entry without reading or rewriting the source', () => {
    const deep = '['.repeat(257) + '0' + ']'.repeat(257)
    const value = '[{"id":"a","opaque":' + deep + '}]'
    const f = fixture(LOG, value)
    expect(inspectProtectedStage(f.raw)).toEqual({ status: 'blocked', reason: 'raw_json_limit' })
    expect(inspectProtectedSource(f.raw, f.source)).toEqual({ status: 'blocked', reason: 'raw_json_limit' })
    expect(f.reads).toEqual([])
    expect(f.values.get(LOG)).toBe(value)
    expect(JSON.parse(f.raw).entries).toEqual(f.capture.entries)
  })

  it('refuses a duplicate outer envelope member even if last value preserves checksum', () => {
    const f = fixture(LOG, '[]')
    const ambiguous = '{"version":0,' + f.raw.slice(1)
    expect(JSON.parse(ambiguous)).toEqual(JSON.parse(f.raw))
    expect(inspectProtectedStage(ambiguous)).toEqual({ status: 'corrupt' })
    expect(inspectProtectedSource(ambiguous, f.source)).toEqual({ status: 'corrupt' })
    expect(f.reads).toEqual([])
  })

  it('refuses a duplicate inner envelope-entry member even if last value preserves checksum', () => {
    const f = fixture(LOG, '[]')
    const ambiguous = f.raw.replace('"entries":[{', '"entries":[{"raw":"discarded",')
    expect(ambiguous).not.toBe(f.raw)
    expect(JSON.parse(ambiguous)).toEqual(JSON.parse(f.raw))
    expect(inspectProtectedStage(ambiguous)).toEqual({ status: 'corrupt' })
  })
})
