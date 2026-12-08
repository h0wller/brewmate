import { describe, expect, it } from 'vitest'
import { DATA_KEYS, EXTRACTION_RECORDS_KEY } from '../storage'
import { encodeProtectedCapture, inspectProtectedSource, type LegacyCapture } from './protectedStage'
import fixtureText from '../../experiments/adr-t0-t1-prototype/protected-contract-fixtures.json?raw'

type Fixture = { label: string; expected: 'ok' | 'invalid_markers' | 'invalid_extraction'; snapshot: Record<string, unknown> }
const fixtures = JSON.parse(fixtureText) as Fixture[]

describe('B+C Judge P2 shared contract fixtures', () => {
  for (const example of fixtures) {
    it(example.label, () => {
      const values = new Map<string, string>([
        ['brewmate.deleted.v1', JSON.stringify(example.snapshot.deleted)],
        ['brewmate.logs.v1', JSON.stringify(example.snapshot.logs)],
      ])
      if (Object.hasOwn(example.snapshot, 'extractionRecords')) {
        values.set(EXTRACTION_RECORDS_KEY, ' ' + JSON.stringify(example.snapshot.extractionRecords) + ' ')
      }
      const capture: LegacyCapture = { status: 'captured', entries: DATA_KEYS.map(key => ({ key, raw: values.get(key) ?? null })) }
      const encoded = encodeProtectedCapture(capture, 10)
      if (encoded.status !== 'encoded') throw new Error('test encoding failed')
      const before = [...values]
      const source = {
        get length() { return values.size },
        key(index: number) { return [...values.keys()][index] ?? null },
        getItem(key: string) { return values.get(key) ?? null },
      }
      const result = inspectProtectedSource(encoded.raw, source)
      if (example.expected === 'ok') expect(result).toEqual({ status: 'observed_source_match' })
      else if (example.expected === 'invalid_markers') expect(result).toEqual({
        status: 'blocked', reason: 'legacy_conflicts', findings: [{ key: 'brewmate.deleted.v1', code: 'invalid_markers' }],
      })
      else expect(result).toEqual({ status: 'blocked', reason: 'invalid_extraction' })
      expect([...values]).toEqual(before)
      expect(JSON.parse(encoded.raw).entries).toEqual(capture.entries)
    })
  }
})
