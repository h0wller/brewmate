import type { BrewLog, BrewStep } from '../types'
import type { TrialEvidenceConfidence } from './dialIn'
import type { GrindSize } from '../grinders/size'
import { safeWrite } from '../storageError'
import { hasUserReportedBrewLogField } from '../brewlog/provenance'
import { isWaterTdsBand } from '../water/tds'
import type { WaterTdsBand } from '../water/tds'

/**
 * A dial-in snapshot promoted only by the stricter repeatability heuristic.
 * This is a practical signal, not a causal or statistical proof. It is not the
 * manual grinder calibration and is never silently applied to another bean/roast.
 */
export interface DialInProfile {
  id: string
  grinderId: string
  method: string
  beanId?: string
  beanName?: string
  roastDate?: string
  waterTdsBand?: WaterTdsBand
  sourceLogId: string
  doseG: number
  waterG: number
  tempC: number
  grindSize?: GrindSize
  grinderSetting?: string
  steps: BrewStep[]
  positiveTrials: number
  totalTrials: number
  savedAt: number
}

export const DIAL_IN_PROFILES_KEY = 'brewmate.dial-in-profiles.v1'

export function sanitizeDialInProfiles(raw: unknown): DialInProfile[] {
  if (!Array.isArray(raw)) return []

  // Invalid optional metadata must not discard an otherwise valid learned profile.
  const candidates = raw.flatMap(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return []
    const profile = value as Record<string, unknown>
    if (profile.waterTdsBand === undefined || isWaterTdsBand(profile.waterTdsBand)) {
      return [profile as unknown as DialInProfile]
    }
    const { waterTdsBand: _invalidBand, ...legacyProfile } = profile
    return [legacyProfile as unknown as DialInProfile]
  })

  return candidates.filter((profile): profile is DialInProfile => {
    const p = profile as unknown as Record<string, unknown>
    return typeof p.id === 'string' && typeof p.grinderId === 'string' && p.grinderId.length > 0
      && typeof p.method === 'string' && p.method.length > 0
      && (p.grindSize === undefined || ['extra_fine', 'fine', 'medium_fine', 'medium', 'medium_coarse', 'coarse', 'extra_coarse'].includes(String(p.grindSize)))
      && typeof p.sourceLogId === 'string'
      && typeof p.doseG === 'number' && Number.isFinite(p.doseG) && p.doseG > 0
      && typeof p.waterG === 'number' && Number.isFinite(p.waterG) && p.waterG > 0
      && typeof p.tempC === 'number' && Number.isFinite(p.tempC)
      && typeof p.positiveTrials === 'number' && Number.isFinite(p.positiveTrials)
      && typeof p.totalTrials === 'number' && Number.isFinite(p.totalTrials)
      && Array.isArray(p.steps) && p.steps.every(step => step && typeof step.duration === 'number' && Number.isFinite(step.duration) && typeof step.pourTo === 'number' && Number.isFinite(step.pourTo))
      && typeof p.savedAt === 'number' && Number.isFinite(p.savedAt)
  }).slice(-100)
}
export function upsertDialInProfile(list: DialInProfile[], profile: DialInProfile): DialInProfile[] {
  // Keep separate snapshots for different beans, roast dates and selected TDS bands on one setup.
  return [...list.filter(p => !(
    p.grinderId === profile.grinderId &&
    p.method === profile.method &&
    p.beanId === profile.beanId &&
    p.roastDate === profile.roastDate &&
    p.waterTdsBand === profile.waterTdsBand
  )), profile].slice(-100)
}

export function profileFromRepeatableEvidence(
  log: BrewLog,
  assessment: TrialEvidenceConfidence,
  now = Date.now(),
): DialInProfile | undefined {
  const grinderId = log.grind?.grinder?.id
  const ratingRange = assessment.ratingRange
  const validRatingRange = Boolean(ratingRange &&
    Number.isFinite(ratingRange[0]) && Number.isFinite(ratingRange[1]) &&
    ratingRange[0] >= 1 && ratingRange[1] <= 5 && ratingRange[0] <= ratingRange[1] &&
    ratingRange[1] - ratingRange[0] <= 1)
  if (assessment.status !== 'repeatable' || !Number.isInteger(assessment.ratedTrials) || assessment.ratedTrials < 3 ||
    !Number.isInteger(assessment.balancedTrials) || assessment.balancedTrials !== assessment.ratedTrials ||
    !validRatingRange || !grinderId || !log.trial) return undefined
  if (!log.beanId || !log.beanRoastDate ||
    !hasUserReportedBrewLogField(log, 'rating') ||
    !hasUserReportedBrewLogField(log, 'taste') ||
    log.rating === undefined || log.rating < 1 || log.rating > 5 ||
    log.taste !== 'balanced') return undefined
  return {
    id: `${grinderId}:${log.method}:${log.id}`,
    grinderId,
    method: log.method,
    beanId: log.beanId,
    beanName: log.beanName,
    roastDate: log.beanRoastDate,
    waterTdsBand: log.waterTdsBand,
    sourceLogId: log.id,
    doseG: log.doseG,
    waterG: log.waterG,
    tempC: log.tempC,
    grindSize: log.grind?.size,
    grinderSetting: log.grind?.setting,
    steps: log.steps.map(step => ({ ...step })),
    positiveTrials: assessment.balancedTrials,
    totalTrials: assessment.ratedTrials,
    savedAt: now,
  }
}

export function loadDialInProfiles(): DialInProfile[] {
  try {
    return sanitizeDialInProfiles(JSON.parse(localStorage.getItem(DIAL_IN_PROFILES_KEY) ?? '[]'))
  } catch {
    return []
  }
}

export function saveDialInProfiles(profiles: DialInProfile[]): boolean {
  return safeWrite(localStorage, DIAL_IN_PROFILES_KEY, sanitizeDialInProfiles(profiles))
}

export function saveDialInProfile(profile: DialInProfile): boolean {
  return saveDialInProfiles(upsertDialInProfile(loadDialInProfiles(), profile))
}

export function findDialInProfile(
  list: DialInProfile[],
  grinderId: string | undefined,
  method: string,
  options: {
    matchBean?: boolean
    beanId?: string
    matchRoastDate?: boolean
    roastDate?: string
    matchWaterTdsBand?: boolean
    waterTdsBand?: WaterTdsBand
  } = {},
): DialInProfile | undefined {
  if (!grinderId) return undefined
  const {
    matchBean = false, beanId,
    matchRoastDate = false, roastDate,
    matchWaterTdsBand = false, waterTdsBand,
  } = options
  return list.find(p =>
    p.grinderId === grinderId &&
    p.method === method &&
    (!matchBean || p.beanId === beanId) &&
    (!matchRoastDate || p.roastDate === roastDate) &&
    (!matchWaterTdsBand || p.waterTdsBand === waterTdsBand),
  )
}
