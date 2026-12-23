import { describe, expect, it } from 'vitest'
import { DATA_KEYS } from '../storage'
import { GRIND_CHECKS_KEY, PHOTO_GRIND_PROFILES_KEY } from '../grind/store'
import { GRINDER_KEY } from '../grinders/profile'
import { encodeProtectedCapture, inspectProtectedGrind, type LegacyCapture } from './protectedStage'

const check = { id: 'check-1', at: 100, size: 'medium', setting: 12, d10: 200, d50: 500, d90: 900, n: 50 }
const photo = { grinderId: 'private-grinder', size: 'medium', setting: 12, measuredSetting: 11,
  d50: 500, updatedAt: 200, checkId: 'historic-check' }
const grinder = { grinder: { id: 'private-grinder', label: 'My grinder' }, calibration: { medium: '12 clicks' }, redClix: false }

function stage(values: Record<string, string>): string {
  const capture: LegacyCapture = { status: 'captured', entries: DATA_KEYS.map(key => ({
    key, raw: Object.hasOwn(values, key) ? values[key] : null,
  })) }
  const result = encodeProtectedCapture(capture, 10)
  if (result.status !== 'encoded') throw new Error('test capture could not be encoded')
  return result.raw
}

describe('B2b2b grind evidence and profile inspection', () => {
  it('accepts absent collections and a known valid grinder with opaque raw metadata', () => {
    expect(inspectProtectedGrind(stage({}))).toEqual({ status: 'grind_profile_checked' })
    const opaque = ' ' + JSON.stringify({ ...grinder, future: { v: 999 } }) + ' '
    const raw = stage({ [GRINDER_KEY]: opaque, [PHOTO_GRIND_PROFILES_KEY]: JSON.stringify([photo]),
      [GRIND_CHECKS_KEY]: JSON.stringify([check]) })
    expect(inspectProtectedGrind(raw)).toEqual({ status: 'grind_profile_checked' })
    expect(JSON.parse(raw).entries.find((entry: { key: string }) => entry.key === GRINDER_KEY).raw).toBe(opaque)
  })
  it('passes through earlier envelope and extraction failures', () => {
    expect(inspectProtectedGrind(null)).toEqual({ status: 'absent' })
    expect(inspectProtectedGrind('{bad')).toEqual({ status: 'corrupt' })
    expect(inspectProtectedGrind(stage({ 'brewmate.extraction-records.v1': 'null' })))
      .toEqual({ status: 'blocked', reason: 'pending_or_unsupported_extraction' })
  })
  it('refuses grind check shapes or invalid required values that would be dropped', () => {
    for (const checks of [null, {}, [{ ...check, d50: 0 }], [{ ...check, d10: '200' }], [{ ...check, setting: undefined }]]) {
      const result = inspectProtectedGrind(stage({ [GRIND_CHECKS_KEY]: JSON.stringify(checks) }))
      // Shared identity check rejects non-array collections before the grind-specific check.
      expect(result.status).toBe('blocked')
    }
    expect(inspectProtectedGrind(stage({ [GRIND_CHECKS_KEY]: JSON.stringify([{ ...check, d50: 0 }]) })))
      .toEqual({ status: 'blocked', reason: 'invalid_grind_checks' })
    expect(inspectProtectedGrind(stage({ [GRIND_CHECKS_KEY]: JSON.stringify([{ ...check, source: 'sieve', setting: undefined }]) })))
      .toEqual({ status: 'grind_profile_checked' })
  })
  it('refuses snapshots that would silently exceed existing collection caps', () => {
    const checks = Array.from({ length: 201 }, (_, i) => ({ ...check, id: String(i) }))
    const profiles = Array.from({ length: 101 }, (_, i) => ({ ...photo, grinderId: String(i) }))
    expect(inspectProtectedGrind(stage({ [GRIND_CHECKS_KEY]: JSON.stringify(checks) })))
      .toEqual({ status: 'blocked', reason: 'invalid_grind_checks' })
    expect(inspectProtectedGrind(stage({ [PHOTO_GRIND_PROFILES_KEY]: JSON.stringify(profiles) })))
      .toEqual({ status: 'blocked', reason: 'invalid_photo_profiles' })
  })
  it('uses exact composite identity without arbitrarily resolving duplicate photo profiles', () => {
    for (const second of [photo, { ...photo, updatedAt: 300 }]) {
      expect(inspectProtectedGrind(stage({ [PHOTO_GRIND_PROFILES_KEY]: JSON.stringify([photo, second]) })))
        .toEqual({ status: 'blocked', reason: 'duplicate_photo_profile' })
    }
    expect(inspectProtectedGrind(stage({ [PHOTO_GRIND_PROFILES_KEY]: JSON.stringify([photo,
      { ...photo, grinderId: 'different' }, { ...photo, size: 'fine' }]) })))
      .toEqual({ status: 'grind_profile_checked' })
  })
  it('refuses malformed photo profiles without exposing IDs or guessing a historical check link', () => {
    for (const value of [null, {}, [{ ...photo, checkId: ' ' }], [{ ...photo, grinderId: ' ' }],
      [{ ...photo, d50: 0 }], [{ ...photo, size: 'unknown' }]]) {
      expect(inspectProtectedGrind(stage({ [PHOTO_GRIND_PROFILES_KEY]: JSON.stringify(value) })))
        .toEqual({ status: 'blocked', reason: 'invalid_photo_profiles' })
    }
    expect(inspectProtectedGrind(stage({ [PHOTO_GRIND_PROFILES_KEY]: JSON.stringify([photo]) })))
      .toEqual({ status: 'grind_profile_checked' })
  })
  it('refuses malformed or lossy known grinder fields', () => {
    for (const value of [null, [], {}, { ...grinder, calibration: [] },
      { ...grinder, calibration: { medium: ' 12 ' } }, { ...grinder, calibration: { medium: 'x'.repeat(81) } },
      { ...grinder, calibration: { unknown: '12' } }, { ...grinder, calibration: { fine: 12 } },
      { ...grinder, grinder: { id: ' private ' } }, { ...grinder, grinder: { id: 'x'.repeat(81) } },
      { ...grinder, grinder: { id: 'x', label: 5 } }, { ...grinder, redClix: 'false' }]) {
      expect(inspectProtectedGrind(stage({ [GRINDER_KEY]: JSON.stringify(value) })))
        .toEqual({ status: 'blocked', reason: 'invalid_grinder_profile' })
    }
    expect(inspectProtectedGrind(stage({ [GRINDER_KEY]: '{"calibration":{}}' })))
      .toEqual({ status: 'grind_profile_checked' })
  })
})
