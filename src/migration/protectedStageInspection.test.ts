import { describe, expect, it } from 'vitest'
import { DATA_KEYS, EXTRACTION_RECORDS_KEY } from '../storage'
import {
  PROTECTED_STAGE_KEY, encodeProtectedCapture, inspectProtectedStage, stageProtectedCapture,
  type LegacyCapture, type ProtectedStageStore,
} from './protectedStage'

function capture(values: Record<string, string> = {}): LegacyCapture {
  return { status: 'captured', entries: DATA_KEYS.map(key => ({ key, raw: Object.hasOwn(values, key) ? values[key] : null })) }
}

function encoded(input: LegacyCapture, time = 10): string {
  const result = encodeProtectedCapture(input, time)
  if (result.status !== 'encoded') throw new Error('expected encoded stage')
  return result.raw
}

async function existingB1Bytes(input: LegacyCapture): Promise<string> {
  const values = new Map<string, string>()
  const store: ProtectedStageStore = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value) },
  }
  expect(await stageProtectedCapture(input, store, async operation => operation(), { now: () => 10 })).toEqual({ status: 'staged' })
  const raw = values.get(PROTECTED_STAGE_KEY)
  if (raw === undefined) throw new Error('B1 did not stage')
  return raw
}

describe('B2b1 exact B1 envelope and limited inspection', () => {
  it('uses the existing B1 byte format without rewriting opaque metadata or missing values', async () => {
    const input = capture({
      'brewmate.logs.v1': ' [ { "id": "cup", "provenance": { "version": 999, "opaque": "☕" } } ] ',
      [EXTRACTION_RECORDS_KEY]: ' { "version": 1, "records": [], "opaque": [1,2] } ',
      'brewmate.grinder.v1': 'null',
    })
    const before = JSON.stringify(input)
    const raw = encoded(input)
    expect(raw).toBe(await existingB1Bytes(input))
    expect(JSON.parse(raw).entries).toEqual(input.entries)
    expect(JSON.stringify(input)).toBe(before)
    expect(inspectProtectedStage(raw)).toEqual({ status: 'shared_identity_checked' })
  })

  it('requires the same encoded bytes for an exact retry rather than regenerating the capture timestamp', () => {
    const input = capture()
    expect(encoded(input, 10)).toBe(encoded(input, 10))
    expect(encoded(input, 11)).not.toBe(encoded(input, 10))
  })

  it('rejects a foreign capture or an invalid clock without exposing input values', () => {
    const input = capture()
    expect(encodeProtectedCapture(input, NaN)).toEqual({ status: 'invalid_clock' })
    expect(encodeProtectedCapture(input, -1)).toEqual({ status: 'invalid_clock' })
    expect(encodeProtectedCapture({ ...input, entries: [...input.entries].reverse() }, 10)).toEqual({ status: 'invalid_capture' })
    const foreign = { ...input, entries: [...input.entries, { key: 'brewmate.sync.v1', raw: 'synthetic secret' }] }
    expect(encodeProtectedCapture(foreign, 10)).toEqual({ status: 'invalid_capture' })
    const malformed = { ...input, entries: input.entries.map((entry, i) => i === 0 ? Object.defineProperty({ key: entry.key }, 'raw', {
      get() { throw new Error('synthetic private value') },
    }) as typeof entry : entry) }
    expect(encodeProtectedCapture(malformed, 10)).toEqual({ status: 'invalid_capture' })
  })

  it('distinguishes an absent stage from corrupt or checksum-mismatched bytes', async () => {
    expect(inspectProtectedStage(null)).toEqual({ status: 'absent' })
    expect(inspectProtectedStage('{invalid')).toEqual({ status: 'corrupt' })
    const raw = await existingB1Bytes(capture())
    const tampered = JSON.parse(raw)
    tampered.entries[0].raw = '[]'
    expect(inspectProtectedStage(JSON.stringify(tampered))).toEqual({ status: 'corrupt' })
    expect(inspectProtectedStage(JSON.stringify({ ...JSON.parse(raw), unknown: true }))).toEqual({ status: 'corrupt' })
  })

  it('refuses invalid JSON in any allowlisted collection, even outside the shared ID namespace', async () => {
    const raw = await existingB1Bytes(capture({ [EXTRACTION_RECORDS_KEY]: '{private-not-json' }))
    expect(inspectProtectedStage(raw)).toEqual({ status: 'blocked', reason: 'invalid_json' })
  })

  it('refuses cross-collection duplicate IDs without echoing them', async () => {
    const raw = await existingB1Bytes(capture({
      'brewmate.recipes.v1': '[{"id":"private-id","updatedAt":10}]',
      'brewmate.logs.v1': '[{"id":"private-id","updatedAt":20}]',
    }))
    expect(inspectProtectedStage(raw)).toEqual({
      status: 'blocked', reason: 'legacy_conflicts',
      findings: [{ key: 'brewmate.logs.v1', index: 0, code: 'duplicate_id' }],
    })
  })

  it('refuses both live/retired coexistence cases, including legacy GrindCheck revision fallback', async () => {
    const raw = await existingB1Bytes(capture({
      'brewmate.recipes.v1': '[{"id":"retired-a","updatedAt":10}]',
      'brewmate.grindchecks.v1': '[{"id":"retired-b","at":100}]',
      'brewmate.deleted.v1': '{"retired-a":50,"retired-b":50}',
    }))
    expect(inspectProtectedStage(raw)).toEqual({
      status: 'blocked', reason: 'legacy_conflicts', findings: [
        { key: 'brewmate.recipes.v1', index: 0, code: 'marker_covers_record' },
        { key: 'brewmate.grindchecks.v1', index: 0, code: 'record_newer_than_marker' },
      ],
    })
  })

  it('refuses invalid shared collection shapes and nonfinite revisions or markers', async () => {
    const raw = await existingB1Bytes(capture({
      'brewmate.beans.v1': 'null',
      'brewmate.logs.v1': '[{"id":"bad-revision","updatedAt":1e400}]',
      'brewmate.deleted.v1': '{"bad-marker":1e400}',
    }))
    expect(inspectProtectedStage(raw)).toEqual({
      status: 'blocked', reason: 'legacy_conflicts', findings: [
        { key: 'brewmate.deleted.v1', code: 'invalid_markers' },
        { key: 'brewmate.beans.v1', code: 'invalid_collection' },
        { key: 'brewmate.logs.v1', index: 0, code: 'invalid_revision' },
      ],
    })
  })

  it.each(['', ' ', '\u00a0\u2003'])('blocks empty or whitespace-only deletion marker IDs (%j)', async id => {
    const input = JSON.stringify({ [id]: 50 })
    const raw = await existingB1Bytes(capture({ 'brewmate.deleted.v1': input }))
    expect(inspectProtectedStage(raw)).toEqual({
      status: 'blocked', reason: 'legacy_conflicts',
      findings: [{ key: 'brewmate.deleted.v1', code: 'invalid_markers' }],
    })
    expect(JSON.parse(raw).entries.find((entry: { key: string }) => entry.key === 'brewmate.deleted.v1').raw).toBe(input)
  })

  it('keeps spaces around a nonblank marker ID as part of its identity', async () => {
    const raw = await existingB1Bytes(capture({
      'brewmate.recipes.v1': '[{"id":"a","updatedAt":10}]',
      'brewmate.deleted.v1': '{" a ":50}',
    }))
    expect(inspectProtectedStage(raw)).toEqual({ status: 'shared_identity_checked' })
  })

  it('does not interpret a marker with no live record as a reason to remove the marker', async () => {
    const raw = await existingB1Bytes(capture({ 'brewmate.deleted.v1': '{"__proto__":50,"retired-only":20}' }))
    expect(inspectProtectedStage(raw)).toEqual({ status: 'shared_identity_checked' })
    expect(JSON.parse(raw).entries.find((entry: { key: string }) => entry.key === 'brewmate.deleted.v1').raw)
      .toBe('{"__proto__":50,"retired-only":20}')
  })
})
