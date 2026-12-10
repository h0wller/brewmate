import { describe, expect, it } from 'vitest'
import { captureLegacySource } from './legacyPreflight'
import { encodeProtectedCapture, inspectProtectedImportSource, inspectProtectedSource } from './protectedStage'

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
  const stage = encodeProtectedCapture(capture, 10)
  if (stage.status !== 'encoded') throw new Error('test encoding failed')
  reads.length = 0
  return { values, source, reads, capture, raw: stage.raw }
}

describe('protected import source fidelity before domain decoding (#221 B1)', () => {
  it.each([
    [DELETED, '{"retired":9007199254740993}'],
    [DELETED, '{"retired":1e-400}'],
    [DELETED, '{"retired":1.7976931348623158e308}'],
    [LOG, '[{"id":"a","opaque":{"value":0.10000000000000001}}]'],
    [LOG, '[{"id":"a","opaque":{"value":-0}}]'],
    [LOG, '[{"id":"a","opaque":{"value":1e400}}]'],
  ])('refuses lossy numbers before reading current source', (key, value) => {
    const f = fixture(key, value)
    expect(inspectProtectedImportSource(f.raw, f.source)).toEqual({ status: 'blocked', reason: 'numeric_fidelity' })
    expect(f.reads).toEqual([])
    expect([...f.values]).toEqual([[key, value]])
    expect(JSON.parse(f.raw).entries).toEqual(f.capture.entries)
  })

  it('retains raw spellings, requires ordinary source equality, and does not authorize activation', () => {
    const value = '[{"id":"a","dose":15.5,"opaque":{"tds":9.1800,"yield":1.5e1}}]'
    const f = fixture(LOG, value)
    expect(inspectProtectedImportSource(f.raw, f.source)).toEqual({ status: 'observed_source_fidelity_checked' })
    expect(f.values.get(LOG)).toBe(value)
    expect(JSON.parse(f.raw).entries).toEqual(f.capture.entries)
    f.values.set(LOG, value.replace('9.1800', '9.18'))
    expect(inspectProtectedImportSource(f.raw, f.source)).toEqual({ status: 'blocked', reason: 'source_changed' })
  })

  it('preserves existing nonfinite domain diagnostic instead of changing it', () => {
    const f = fixture(DELETED, '{"retired":1e400}')
    expect(inspectProtectedSource(f.raw, f.source)).toEqual({
      status: 'blocked', reason: 'legacy_conflicts',
      findings: [{ key: DELETED, code: 'invalid_markers' }],
    })
    expect(inspectProtectedImportSource(f.raw, f.source)).toEqual({ status: 'blocked', reason: 'numeric_fidelity' })
  })

  it('refuses an envelope number that rounds to the same checksum value', () => {
    const f = fixture(LOG, '[]')
    const altered = f.raw.replace('"capturedAtMs":10', '"capturedAtMs":10.000000000000000001')
    expect(altered).not.toBe(f.raw)
    expect(JSON.parse(altered)).toEqual(JSON.parse(f.raw))
    expect(inspectProtectedImportSource(altered, f.source)).toEqual({ status: 'blocked', reason: 'numeric_fidelity' })
    expect(f.reads).toEqual([])
  })

  it('retains prior ambiguity and missing/corrupt refusal', () => {
    const f = fixture(LOG, '[{"id":"a","id":"b"}]')
    expect(inspectProtectedImportSource(f.raw, f.source)).toEqual({ status: 'blocked', reason: 'ambiguous_json' })
    expect(inspectProtectedImportSource(null, f.source)).toEqual({ status: 'absent' })
    expect(inspectProtectedImportSource('{broken', f.source)).toEqual({ status: 'corrupt' })
    expect(f.reads).toEqual([])
  })
})
