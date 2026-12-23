import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { DATA_KEYS, EXTRACTION_RECORDS_KEY } from '../storage'
import { encodeProtectedCapture, inspectProtectedExtraction, type LegacyCapture } from './protectedStage'

const LOG = 'brewmate.logs.v1'
const DELETED = 'brewmate.deleted.v1'
const cup = { id: 'private-cup', createdAt: 100, startedAt: 200, updatedAt: 300 }
const observation = { version: 1, id: 'private-observation', logId: cup.id,
  cupAnchor: { createdAt: 100, startedAt: 200 },
  measurement: { version: 999, opaque: { arbitrary: ['☕', 2, null] } } }

function stage(values: Record<string, string>): string {
  const capture: LegacyCapture = { status: 'captured', entries: DATA_KEYS.map(key => ({
    key, raw: Object.hasOwn(values, key) ? values[key] : null,
  })) }
  const result = encodeProtectedCapture(capture, 10)
  if (result.status !== 'encoded') throw new Error('test capture could not be encoded')
  return result.raw
}

function withObservation(value: unknown = observation, logs: unknown = [cup]) {
  return stage({ [LOG]: JSON.stringify(logs), [EXTRACTION_RECORDS_KEY]: JSON.stringify([value]) })
}

describe('B2b2a protected extraction identity inspection', () => {
  it('accepts a missing sidecar or explicit empty array as a limited identity check', () => {
    expect(inspectProtectedExtraction(stage({}))).toEqual({ status: 'extraction_identity_checked' })
    expect(inspectProtectedExtraction(stage({ [EXTRACTION_RECORDS_KEY]: '[]' })))
      .toEqual({ status: 'extraction_identity_checked' })
  })

  it('passes through earlier envelope and shared identity failures', () => {
    expect(inspectProtectedExtraction(null)).toEqual({ status: 'absent' })
    expect(inspectProtectedExtraction('{broken')).toEqual({ status: 'corrupt' })
    expect(inspectProtectedExtraction(stage({ [LOG]: '[{"id":"a"},{"id":"a"}]' })))
      .toMatchObject({ status: 'blocked', reason: 'legacy_conflicts' })
    expect(inspectProtectedExtraction(stage({ [EXTRACTION_RECORDS_KEY]: '{broken' })))
      .toEqual({ status: 'blocked', reason: 'invalid_json' })
  })

  it('checks a witnessed immutable observation without interpreting its opaque payload', () => {
    const source = ' [ ' + JSON.stringify(observation) + ' ] '
    const raw = stage({ [LOG]: JSON.stringify([cup]), [EXTRACTION_RECORDS_KEY]: source })
    expect(inspectProtectedExtraction(raw)).toEqual({ status: 'extraction_identity_checked' })
    expect(JSON.parse(raw).entries.find((entry: { key: string }) => entry.key === EXTRACTION_RECORDS_KEY).raw).toBe(source)
  })

  it('rejects invalid outer records without echoing private values', () => {
    for (const bad of [
      null, { ...observation, version: 999 }, { ...observation, id: ' ' },
      { ...observation, id: cup.id }, { ...observation, measurement: undefined },
      { ...observation, cupAnchor: { createdAt: '100', startedAt: 200 } },
    ]) {
      expect(inspectProtectedExtraction(withObservation(bad))).toEqual({ status: 'blocked', reason: 'invalid_extraction' })
    }
    expect(inspectProtectedExtraction(stage({ [LOG]: JSON.stringify([cup]),
      [EXTRACTION_RECORDS_KEY]: '[{"version":1,"id":"m","logId":"private-cup","measurement":1e400}]' })))
      .toEqual({ status: 'blocked', reason: 'invalid_extraction' })
  })

  it('refuses duplicates even when the ordinary merge parser would deduplicate identical records', () => {
    for (const records of [[observation, observation], [observation, { ...observation, measurement: 'changed' }]]) {
      const result = inspectProtectedExtraction(stage({ [LOG]: JSON.stringify([cup]), [EXTRACTION_RECORDS_KEY]: JSON.stringify(records) }))
      expect(result).toEqual({ status: 'blocked', reason: 'duplicate_extraction_id' })
    }
  })

  it('refuses an unanchored, absent, retired, or different parent rather than deriving a new witness', () => {
    const cases = [
      withObservation({ ...observation, cupAnchor: undefined }),
      withObservation(observation, []),
      withObservation(observation, [{ ...cup, createdAt: 101 }]),
      withObservation(observation, [{ ...cup, startedAt: 201 }]),
      withObservation(observation, [{ ...cup, startedAt: undefined }]),
      stage({ [EXTRACTION_RECORDS_KEY]: JSON.stringify([observation]), [DELETED]: JSON.stringify({ [cup.id]: 400 }) }),
    ]
    for (const raw of cases) expect(inspectProtectedExtraction(raw)).toEqual({ status: 'blocked', reason: 'unverified_cup' })
  })

  it('retains staged sidecars for explicit recovery even if a pending witness appears to match', () => {
    for (const value of [
      { version: 1, records: [], staged: [{ record: observation, anchor: observation.cupAnchor }] },
      { version: 1, records: [], staged: [{ record: observation, anchor: null }] },
      { version: 999, records: [] },
      null,
    ]) {
      expect(inspectProtectedExtraction(stage({ [LOG]: JSON.stringify([cup]), [EXTRACTION_RECORDS_KEY]: JSON.stringify(value) })))
        .toEqual({ status: 'blocked', reason: 'pending_or_unsupported_extraction' })
    }
  })

  it('property: only the exact two-field cup witness matches; observation payload does not authorize rebinding', () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 100000 }), fc.integer({ min: 1, max: 100000 }), (a, b) => {
      const log = { ...cup, createdAt: a, startedAt: b }
      const record = { ...observation, cupAnchor: { createdAt: a, startedAt: b } }
      expect(inspectProtectedExtraction(withObservation(record, [log]))).toEqual({ status: 'extraction_identity_checked' })
      expect(inspectProtectedExtraction(withObservation(record, [{ ...log, createdAt: a + 1 }])))
        .toEqual({ status: 'blocked', reason: 'unverified_cup' })
      expect(inspectProtectedExtraction(withObservation(record, [{ ...log, startedAt: b + 1 }])))
        .toEqual({ status: 'blocked', reason: 'unverified_cup' })
    }), { numRuns: 100 })
  })
})
