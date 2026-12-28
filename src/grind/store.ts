import type { GrindSize } from '../grinders/size'
import type { GrinderProfile } from '../types'
import { sameGrinderProfile } from '../grinders/grind'
import { SIEVE_REFERENCES } from './target'
import type { SieveBracket } from './target'
import { GRIND_SIZES } from '../grinders/size'
import type { Taste } from './advise'
import { MIN_PARTICLES, type QualityFlag } from './analyze'
import type { CurvePoint } from './curve'
import { assertNotProtectedRaw, reportStorageError, safeWrite } from '../storageError'

// A model name alone cannot identify a physical grinder or its click scale.
export interface GrindProfileWitness {
  id: string
  label: string
  profileId: string
  redClix: boolean
}

export function confirmedGrindProfile(profile: GrinderProfile): GrindProfileWitness | undefined {
  const grinder = profile.grinder
  if (!sameGrinderProfile(grinder, grinder) || !grinder?.label || !grinder.profileId) return undefined
  return { id: grinder.id, label: grinder.label.trim(), profileId: grinder.profileId, redClix: profile.redClix === true }
}

function readWitness(raw: unknown, grinderId: unknown): GrindProfileWitness | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const w = raw as Record<string, unknown>
  if (!Object.keys(w).every(k => ['id', 'label', 'profileId', 'redClix'].includes(k)) ||
      typeof w.id !== 'string' || w.id !== grinderId || typeof w.label !== 'string' ||
      typeof w.profileId !== 'string' || typeof w.redClix !== 'boolean') return undefined
  return confirmedGrindProfile({ grinder: { id: w.id, label: w.label, profileId: w.profileId }, redClix: w.redClix, calibration: {} })
}

export function sameGrindWitness(a?: GrindProfileWitness, b?: GrindProfileWitness): boolean {
  return !!a && !!b && typeof a.redClix === 'boolean' && typeof b.redClix === 'boolean' &&
    sameGrinderProfile(a, b) && a.redClix === b.redClix
}

/* Замер помола: только числа. Само фото остаётся на телефоне и нигде не сохраняется. */
export interface GrindCheck {
  id: string
  at: number                 // время, мс
  grinderId?: string
  grinderProfile?: GrindProfileWitness // absent = historical/model-only reference, not a physical calibration
  setting?: number           // настройка на шкале; отсутствует у чисто оптического ситового референса
  size: GrindSize            // под какой уровень крупности целились
  d10: number; d50: number; d90: number   // мкм
  n: number                  // сколько частиц посчитано
  taste?: Taste
  logId?: string             // запись журнала, к которой относится замер (если выбрана)
  createdAt?: number         // для слияния при синхронизации; у старых замеров = at
  updatedAt?: number
  source?: 'photo' | 'sieve'
  sieveBracket?: SieveBracket
  rawD50?: number
  calibrationFactor?: number
  flags?: QualityFlag[]      // undefined — не записано (старая запись); [] — записано «флагов нет»
}

export const GRIND_CHECKS_KEY = 'brewmate.grindchecks.v1'
const KEY = GRIND_CHECKS_KEY
const MAX = 200

/* Оставляем самые свежие MAX замеров, порядок — от старых к новым */
export const capChecks = (list: GrindCheck[]): GrindCheck[] =>
  [...list].sort((a, b) => a.at - b.at).slice(-MAX)

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

const QUALITY_FLAGS: readonly QualityFlag[] = ['few_particles', 'too_dense', 'low_resolution', 'clumps']

/* Только полностью известный набор флагов, без дублей. Неизвестный флаг
   или не-массив не доказывает качество. Настоящий [] означает «флагов нет». */
const cleanFlags = (v: unknown): QualityFlag[] | undefined => {
  if (!Array.isArray(v)) return undefined
  const out: QualityFlag[] = []
  for (const f of v) {
    if (!QUALITY_FLAGS.includes(f as QualityFlag)) return undefined
    if (!out.includes(f as QualityFlag)) out.push(f as QualityFlag)
  }
  return out
}

export function sanitizeChecks(raw: unknown): GrindCheck[] {
  if (!Array.isArray(raw)) return []
  const out: GrindCheck[] = []
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue
    const c = r as Record<string, unknown>
    if (typeof c.id !== 'string' || !num(c.at) || !num(c.d10) || !num(c.d50) || !num(c.d90) || !num(c.n)) continue
    if (!num(c.setting) && c.source !== 'sieve') continue
    if (c.d50 <= 0 || !GRIND_SIZES.includes(c.size as GrindSize)) continue
    const flags = cleanFlags(c.flags)
    const witness = readWitness(c.grinderProfile, c.grinderId)
    out.push({
      id: c.id, at: c.at, ...(num(c.setting) ? { setting: c.setting } : {}), size: c.size as GrindSize,
      d10: c.d10, d50: c.d50, d90: c.d90, n: c.n,
      grinderId: typeof c.grinderId === 'string' ? c.grinderId : undefined,
      ...(witness ? { grinderProfile: witness } : {}),
      taste: c.taste === 'sour' || c.taste === 'bitter' || c.taste === 'ok' ? c.taste : undefined,
      logId: typeof c.logId === 'string' ? c.logId : undefined,
      createdAt: num(c.createdAt) ? c.createdAt : c.at,
      updatedAt: num(c.updatedAt) ? c.updatedAt : c.at,
      source: c.source === 'photo' || c.source === 'sieve' ? c.source : undefined,
      sieveBracket: typeof c.sieveBracket === 'string' && Object.hasOwn(SIEVE_REFERENCES, c.sieveBracket) ? c.sieveBracket as SieveBracket : undefined,
      rawD50: num(c.rawD50) && c.rawD50 > 0 ? c.rawD50 : undefined,
      calibrationFactor: num(c.calibrationFactor) && c.calibrationFactor >= 0.55 && c.calibrationFactor <= 1.45 ? c.calibrationFactor : undefined,
      ...(flags ? { flags } : {}),
    })
  }
  return capChecks(out)
}


/* Legacy/model-only sieve observations stay visible but cannot calibrate
   another physical grinder. Incomplete optical evidence is reference only. */
export function sieveReferences(checks: GrindCheck[]): GrindCheck[] {
  return checks.filter(c => c.source === 'sieve' && c.sieveBracket !== undefined && Object.hasOwn(SIEVE_REFERENCES, c.sieveBracket) &&
    typeof c.rawD50 === 'number' && Number.isFinite(c.rawD50) && c.rawD50 > 0 && c.n > 0 &&
    typeof c.calibrationFactor === 'number' && Number.isFinite(c.calibrationFactor) &&
    c.calibrationFactor >= 0.55 && c.calibrationFactor <= 1.45)
}

// Unknown older quality, too few retained particles and blocking warnings
// stay visible in history but cannot supply numerical evidence. Clumps alone
// are permitted because they were excluded from the retained-particle statistics.
function usablePhotoEvidence(c: GrindCheck): boolean {
  return Number.isInteger(c.n) && c.n >= MIN_PARTICLES &&
    Array.isArray(c.flags) && c.flags.every(flag => flag === 'clumps')
}

export function confirmedSieveReferences(checks: GrindCheck[], witness?: GrindProfileWitness): GrindCheck[] {
  return sieveReferences(checks).filter(c => c.grinderId === witness?.id && sameGrindWitness(c.grinderProfile, witness) && usablePhotoEvidence(c))
}

/** No model-wide or cross-profile fallback. An unknown optical correction is 1. */
export function activeCalibrationFactor(checks: GrindCheck[], witness?: GrindProfileWitness): number {
  const selected = confirmedSieveReferences(checks, witness)
  if (!selected.length) return 1
  const factors = selected.map(c => c.calibrationFactor!).sort((a, b) => a - b)
  const middle = Math.floor(factors.length / 2)
  return factors.length % 2 ? factors[middle] : (factors[middle - 1] + factors[middle]) / 2
}

export const GRIND_CHECKS_PROTECTED = 'Исходные данные замеров помола повреждены. Запись остановлена для сохранения исходных байтов.'

/* Every element must be a non-null object with a string id, otherwise the
   stored array contains damaged records and must be preserved, not overwritten. */
const isValidChecksArray = (v: unknown): boolean =>
  Array.isArray(v) && new Set(v.map(x => x?.id)).size === v.length && v.every(x =>
    x && typeof x.id === 'string' && x.id.length > 0 && sanitizeChecks([x]).length === 1 &&
    (x.grinderProfile === undefined || readWitness(x.grinderProfile, x.grinderId) !== undefined) &&
    // Unknown/future flags may be displayed as unknown quality, but writing
    // the normalized projection would destroy their original raw evidence.
    (x.flags === undefined || cleanFlags(x.flags) !== undefined))

export function assertGrindChecksWritable(): void {
  assertNotProtectedRaw(localStorage, KEY, isValidChecksArray, GRIND_CHECKS_PROTECTED)
}

export const loadChecks = (): GrindCheck[] => {
  try { return sanitizeChecks(JSON.parse(localStorage.getItem(KEY) ?? '[]')) } catch { return [] }
}

export const saveChecks = (list: GrindCheck[]): boolean => {
  try {
    assertGrindChecksWritable()
    return safeWrite(localStorage, KEY, capChecks(list))
  } catch (error) {
    reportStorageError(KEY, error)
    return false
  }
}

/* Точки кривой: только пригодные фото одного физического профиля и одной
   оптической поправки. Ситовой D50 — номинал, не наблюдение настройки. Старые
   оценки остаются в истории без пересчёта; по настройке берём свежую из этой группы. */
export function curvePoints(list: GrindCheck[], witness?: GrindProfileWitness, factor = activeCalibrationFactor(list, witness)): CurvePoint[] {
  if (!num(factor) || factor < 0.55 || factor > 1.45) return []
  const bySetting = new Map<number, GrindCheck>()
  for (const c of list) {
    if (c.grinderId !== witness?.id || !sameGrindWitness(c.grinderProfile, witness) || !num(c.setting)) continue
    // Stored D50 already includes its captured correction; do not combine or
    // retrospectively rescale observations from different/unknown corrections.
    if (c.source !== 'photo' || c.calibrationFactor !== factor || !usablePhotoEvidence(c) || !num(c.d50) || c.d50 <= 0) continue
    const prev = bySetting.get(c.setting)
    if (!prev || prev.at <= c.at) bySetting.set(c.setting, c)
  }
  return [...bySetting.values()].map(c => ({ setting: c.setting!, d50: c.d50 }))
}

/* Фото-рекомендация хранится отдельно от ручной калибровки GrinderProfile. */
export interface PhotoGrindProfile {
  grinderId: string
  size: GrindSize
  setting: number
  measuredSetting: number
  d50: number
  updatedAt: number
  checkId: string
}

export const PHOTO_GRIND_PROFILES_KEY = 'brewmate.photo-grind-profiles.v1'

export function sanitizePhotoProfiles(raw: unknown): PhotoGrindProfile[] {
  if (!Array.isArray(raw)) return []
  return raw.filter((v): v is PhotoGrindProfile => {
    if (!v || typeof v !== 'object') return false
    const p = v as Record<string, unknown>
    return typeof p.grinderId === 'string' && p.grinderId.length > 0
      && GRIND_SIZES.includes(p.size as GrindSize)
      && num(p.setting) && num(p.measuredSetting) && num(p.d50) && p.d50 > 0
      && num(p.updatedAt) && typeof p.checkId === 'string'
  }).slice(-100)
}

export function loadPhotoProfiles(): PhotoGrindProfile[] {
  try { return sanitizePhotoProfiles(JSON.parse(localStorage.getItem(PHOTO_GRIND_PROFILES_KEY) ?? '[]')) }
  catch { return [] }
}

export const PHOTO_PROFILES_PROTECTED = 'Исходные данные фото-профилей помола повреждены. Запись остановлена для сохранения исходных байтов.'

/* Every element must be a non-null object with a string grinderId, otherwise
   the stored array contains damaged records and must be preserved. */
const isValidPhotoProfilesArray = (v: unknown): boolean =>
  Array.isArray(v) && v.every(x => sanitizePhotoProfiles([x]).length === 1)

export function assertPhotoProfilesWritable(): void {
  assertNotProtectedRaw(localStorage, PHOTO_GRIND_PROFILES_KEY, isValidPhotoProfilesArray, PHOTO_PROFILES_PROTECTED)
}

export function savePhotoProfiles(profiles: PhotoGrindProfile[]): boolean {
  try {
    assertPhotoProfilesWritable()
    return safeWrite(localStorage, PHOTO_GRIND_PROFILES_KEY, sanitizePhotoProfiles(profiles))
  } catch (error) {
    reportStorageError(PHOTO_GRIND_PROFILES_KEY, error)
    return false
  }
}

export function savePhotoProfile(profile: PhotoGrindProfile): boolean {
  const list = loadPhotoProfiles().filter(p => !(p.grinderId === profile.grinderId && p.size === profile.size))
  return savePhotoProfiles([...list, profile].slice(-100))
}

export function photoProfileFor(grinderId: string | undefined, size: GrindSize): PhotoGrindProfile | undefined {
  if (!grinderId) return undefined
  return loadPhotoProfiles().find(p => p.grinderId === grinderId && p.size === size)
}
