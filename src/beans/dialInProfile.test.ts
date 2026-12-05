import { afterEach, describe, expect, it, vi } from 'vitest'
import { subscribeStorageError } from '../storageError'
import type { BrewLog } from '../types'
import {
  findDialInProfile, profileFromRepeatableEvidence, sanitizeDialInProfiles, upsertDialInProfile, saveDialInProfile,
} from './dialInProfile'

const log = (p: Partial<BrewLog> = {}): BrewLog => {
  const result: BrewLog = {
    id: 'trial-3',
    title: 'Ethiopia',
    method: 'moccamaster',
    beanId: 'bean-1',
    beanName: 'Ethiopia washed',
    beanRoastDate: '2026-10-01',
    waterTdsBand: 'medium',
    doseG: 20,
    waterG: 320,
    tempC: 93,
    grind: { grinder: { id: 'comandante-c40' }, setting: '28 clicks', size: 'medium_coarse' },
    steps: [{ duration: 240, pourTo: 320 }],
    startedAt: 1,
    durationS: 240,
    createdAt: 1,
    trial: { sourceLogId: 'source-1', variable: 'grind', baselineTaste: 'sour' },
    rating: 5,
    taste: 'balanced',
    ...p,
  }
  if (!Object.prototype.hasOwnProperty.call(p, 'provenance')) {
    result.provenance = {
      version: 1,
      fields: {
        rating: { kind: 'user_reported', capturedAtMs: 1 },
        taste: { kind: 'user_reported', capturedAtMs: 1 },
      },
    }
  }
  return result
}

afterEach(() => vi.unstubAllGlobals())

const repeatableEvidence = {
  status: 'repeatable',
  ratedTrials: 3,
  balancedTrials: 3,
  meanRating: 4.5,
  ratingRange: [4, 5] as [number, number],
  summary: 'repeatable test evidence',
} as const

describe('dial-in profile promotion', () => {
  it('only promotes a strictly repeatable, rated, balanced trial with bean and roast provenance', () => {
    expect(profileFromRepeatableEvidence(log(), repeatableEvidence, 100)).toMatchObject({
      grinderId: 'comandante-c40',
      method: 'moccamaster',
      beanId: 'bean-1',
      roastDate: '2026-10-01',
      waterTdsBand: 'medium',
      sourceLogId: 'trial-3',
      positiveTrials: 3,
      totalTrials: 3,
      savedAt: 100,
    })
    expect(profileFromRepeatableEvidence(log({ beanRoastDate: undefined }), repeatableEvidence)).toBeUndefined()
    expect(profileFromRepeatableEvidence(log({ rating: undefined }), repeatableEvidence)).toBeUndefined()
    expect(profileFromRepeatableEvidence(log({ taste: 'sour' }), repeatableEvidence)).toBeUndefined()
    expect(profileFromRepeatableEvidence(log({ grind: undefined }), repeatableEvidence)).toBeUndefined()
    expect(profileFromRepeatableEvidence(log(), { ...repeatableEvidence, status: 'preliminary' })).toBeUndefined()
    expect(profileFromRepeatableEvidence(log(), { ...repeatableEvidence, balancedTrials: 2 })).toBeUndefined()
    expect(profileFromRepeatableEvidence(log(), { ...repeatableEvidence, ratingRange: [3, 5] })).toBeUndefined()
    expect(profileFromRepeatableEvidence(log(), { ...repeatableEvidence, ratingRange: [Number.NaN, Number.NaN] })).toBeUndefined()
  })


  it('does not promote a profile from legacy populated rating and taste without provenance', () => {
    expect(profileFromRepeatableEvidence(log({ provenance: undefined }), repeatableEvidence, 100)).toBeUndefined()
  })

  it('requires explicit user-reported provenance for rating and taste independently', () => {
    const ratingOnly = log({
      provenance: { version: 1, fields: { rating: { kind: 'user_reported', capturedAtMs: 1 } } },
    })
    const tasteOnly = log({
      provenance: { version: 1, fields: { taste: { kind: 'user_reported', capturedAtMs: 1 } } },
    })
    expect(profileFromRepeatableEvidence(ratingOnly, repeatableEvidence, 100)).toBeUndefined()
    expect(profileFromRepeatableEvidence(tasteOnly, repeatableEvidence, 100)).toBeUndefined()
  })

  it('keeps otherwise identical dial-in snapshots separate by selected TDS band', () => {
    const low = profileFromRepeatableEvidence(log({ waterTdsBand: 'low' }), repeatableEvidence, 100)!
    const high = profileFromRepeatableEvidence(log({ waterTdsBand: 'high' }), repeatableEvidence, 200)!
    const result = upsertDialInProfile(upsertDialInProfile([], low), high)
    expect(result).toHaveLength(2)
    expect(result.map(item => item.waterTdsBand).sort()).toEqual(['high', 'low'])
  })

  it('finds dial-in profiles only when the selected TDS band matches exactly', () => {
    const low = { ...profileFromRepeatableEvidence(log({ waterTdsBand: 'low' }), repeatableEvidence, 100)!, id: 'low' }
    const high = { ...profileFromRepeatableEvidence(log({ waterTdsBand: 'high' }), repeatableEvidence, 200)!, id: 'high' }
    const profiles = [low, high]
    expect(findDialInProfile(profiles, 'comandante-c40', 'moccamaster', {
      matchWaterTdsBand: true, waterTdsBand: 'low',
    })?.id).toBe('low')
    expect(findDialInProfile(profiles, 'comandante-c40', 'moccamaster', {
      matchWaterTdsBand: true, waterTdsBand: 'medium',
    })).toBeUndefined()
    expect(findDialInProfile(profiles, 'comandante-c40', 'moccamaster', {
      matchWaterTdsBand: true, waterTdsBand: undefined,
    })).toBeUndefined()
  })

  it('keeps one active snapshot per grinder and method without changing other combinations', () => {
    const first = profileFromRepeatableEvidence(log(), repeatableEvidence, 100)!
    const replacement = { ...first, id: 'new', sourceLogId: 'trial-4', savedAt: 200 }
    const otherMethod = { ...first, id: 'v60', method: 'v60' }
    const result = upsertDialInProfile([first, otherMethod], replacement)
    expect(result).toHaveLength(2)
    expect(findDialInProfile(result, 'comandante-c40', 'moccamaster')?.sourceLogId).toBe('trial-4')
    expect(findDialInProfile(result, 'comandante-c40', 'v60')?.id).toBe('v60')
    expect(findDialInProfile(result, 'other-grinder', 'moccamaster')).toBeUndefined()
  })

  it('preserves separate profiles for different beans and roast dates on one setup', () => {
    const first = profileFromRepeatableEvidence(log(), repeatableEvidence, 100)!
    const anotherBean = { ...first, id: 'bean-2', beanId: 'bean-2', beanName: 'Kenya', sourceLogId: 'trial-kenya' }
    const anotherRoast = { ...first, id: 'roast-2', roastDate: '2026-10-05', sourceLogId: 'trial-roast-2' }
    const result = upsertDialInProfile([first], anotherBean)
    const all = upsertDialInProfile(result, anotherRoast)
    expect(all).toHaveLength(3)
    expect(findDialInProfile(all, 'comandante-c40', 'moccamaster', { matchBean: true, beanId: 'bean-1', matchRoastDate: true, roastDate: '2026-10-01' })?.sourceLogId).toBe(first.sourceLogId)
    expect(findDialInProfile(all, 'comandante-c40', 'moccamaster', { matchBean: true, beanId: 'bean-2', matchRoastDate: true, roastDate: '2026-10-01' })?.sourceLogId).toBe('trial-kenya')
    expect(findDialInProfile(all, 'comandante-c40', 'moccamaster', { matchBean: true, beanId: 'bean-1', matchRoastDate: true, roastDate: '2026-10-05' })?.sourceLogId).toBe('trial-roast-2')
  })


  it('notifies storage-error subscribers when profile persistence fails', () => {
    const candidate = profileFromRepeatableEvidence(log(), repeatableEvidence, 100)!
    vi.stubGlobal('localStorage', {
      getItem: () => '[]',
      setItem: () => { throw new Error('QuotaExceededError') },
    })
    const errors: { key: string; message: string }[] = []
    const unsubscribe = subscribeStorageError(error => errors.push(error))
    expect(saveDialInProfile(candidate)).toBe(false)
    unsubscribe()
    expect(errors).toEqual([{ key: 'brewmate.dial-in-profiles.v1', message: 'QuotaExceededError' }])
  })

  it('drops only an invalid optional TDS band and preserves the rest of the dial-in profile', () => {
    const valid = profileFromRepeatableEvidence(log({ waterTdsBand: 'high' }), repeatableEvidence, 100)!
    const invalidBand = { ...valid, id: 'legacy-profile', waterTdsBand: 'hard' as unknown as 'low' }
    expect(sanitizeDialInProfiles([invalidBand])).toEqual([{
      ...valid,
      id: 'legacy-profile',
      waterTdsBand: undefined,
    }].map(({ waterTdsBand: _band, ...profile }) => profile))
  })

  it('sanitizes malformed imported profile data', () => {
    const valid = profileFromRepeatableEvidence(log(), repeatableEvidence, 100)!
    expect(sanitizeDialInProfiles([valid, null, { ...valid, doseG: -1 }, { ...valid, grinderId: '' }])).toEqual([valid])
  })
})
