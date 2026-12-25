import type { Grind, GrinderProfile } from '../types'
import type { GrindSize } from './size'
import { GRIND_SIZES } from './size'
import { normalizeGrind, sameGrinderProfile } from './grind'
import { assertNotProtectedRaw, reportStorageError, safeWrite } from '../storageError'
import { findGrinder } from './catalog'
import { allPresetSettings } from './presets'
import { isApproximateSetting } from '../grind/setting'
import type { PhotoGrindProfile } from '../grind/store'

export const GRINDER_KEY = 'brewmate.grinder.v1'
const KEY = GRINDER_KEY

/* Метка ориентировочной настройки: заводские пресеты не проверены, свои значения метки не имеют */
export const APPROX = '≈'

export const emptyProfile = (): GrinderProfile => ({ calibration: {} })

/* Данные из localStorage/файла: берём только то, что похоже на профиль */
export function sanitizeProfile(raw: unknown): GrinderProfile {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const profile = emptyProfile()
  const gr = normalizeGrind({ grinder: r.grinder })?.grinder
  if (gr) profile.grinder = gr
  if (typeof r.redClix === 'boolean') profile.redClix = r.redClix
  const cal = (r.calibration && typeof r.calibration === 'object' ? r.calibration : {}) as Record<string, unknown>
  for (const size of GRIND_SIZES) {
    const v = cal[size]
    if (typeof v === 'string' && v.trim()) profile.calibration[size] = v.trim().slice(0, 80)
  }
  return profile
}

export const PROFILE_PROTECTED = 'Исходные данные профиля кофемолки повреждены. Запись остановлена для сохранения исходных байтов.'

const isValidProfile = (v: unknown): boolean => {
  if (v === null) return true // legacy empty profile
  if (typeof v !== 'object' || Array.isArray(v)) return false
  const r = v as Record<string, unknown>
  if (!Object.keys(r).every(k => ['grinder', 'redClix', 'calibration'].includes(k))) return false
  if (r.redClix !== undefined && typeof r.redClix !== 'boolean') return false
  if (r.calibration !== undefined && (!r.calibration || typeof r.calibration !== 'object' || Array.isArray(r.calibration) ||
    Object.entries(r.calibration).some(([k, value]) => !GRIND_SIZES.includes(k as GrindSize) || typeof value !== 'string'))) return false
  if (r.grinder !== undefined) {
    if (!r.grinder || typeof r.grinder !== 'object' || Array.isArray(r.grinder)) return false
    const g = r.grinder as Record<string, unknown>
    if (!Object.keys(g).every(k => ['id', 'label', 'profileId'].includes(k)) || typeof g.id !== 'string' || typeof g.label !== 'string' ||
      (g.profileId !== undefined && typeof g.profileId !== 'string')) return false
  }
  return true
}

export function assertProfileWritable(): void {
  assertNotProtectedRaw(localStorage, KEY, isValidProfile, PROFILE_PROTECTED)
}

export const loadProfile = (): GrinderProfile => {
  try { return sanitizeProfile(JSON.parse(localStorage.getItem(KEY) ?? 'null')) }
  catch { return emptyProfile() }
}

export function saveProfile(p: GrinderProfile): boolean {
  try {
    assertProfileWritable()
    return safeWrite(localStorage, KEY, p)
  } catch (error) {
    reportStorageError(KEY, error)
    return false
  }
}

/* Настройка пользователя для уровня крупности (если он её указал вручную) */
export const settingFor = (p: GrinderProfile, size: GrindSize): string | undefined =>
  p.calibration[size]

/* Безопасный подбор настройки: числовые factory presets в presets.ts не подтверждены
   источниками и не являются измерениями. Поэтому не выдаём их за рекомендацию рецепта.
   Они доступны отдельно через «Подставить ориентиры»; в рецепте используем ручную калибровку. */
export function smartSettingFor(
  p: GrinderProfile,
  size: GrindSize,
  _coarseness?: number,
  _photoProfiles: PhotoGrindProfile[] = [],
): string | undefined {
  if (!p.grinder) return undefined
  const manual = p.calibration[size]
  if (manual && !isApproximateSetting(manual)) return manual
  // Earlier photo suggestions remain in backup/history, not in new brew instructions.
  return undefined
}

/* Помол для рецепта: уровень + только пользовательская калибровка, если она есть. */
export function grindFor(p: GrinderProfile, size: GrindSize, coarseness?: number, photoProfiles: PhotoGrindProfile[] = []): Grind {
  const g: Grind = { size }
  if (p.grinder) g.grinder = p.grinder
  const setting = smartSettingFor(p, size, coarseness, photoProfiles)
  if (setting) g.setting = setting
  return g
}

/* Ориентиры для всех уровней («≈ N кл.»): то, что подставляет кнопка «Подставить ориентиры» */
export function factoryCalibration(id: string, redClix?: boolean): GrinderProfile['calibration'] {
  const out: GrinderProfile['calibration'] = {}
  const all = allPresetSettings(id, redClix)
  for (const s of GRIND_SIZES) if (all[s]) out[s] = `${APPROX} ${all[s]}`
  return out
}

/* Есть ли у пользователя хоть одна своя настройка */
export const hasCalibration = (p: GrinderProfile): boolean =>
  GRIND_SIZES.some(s => Boolean(p.calibration[s]))

/* Смена кофемолки: настройки прежней модели к новой не подходят — сбрасываем их и Red Clix.
   Тот же id (например, повторный выбор) профиль не трогает. */
export function withGrinder(p: GrinderProfile, id: string, label: string): GrinderProfile {
  if (p.grinder?.id === id) {
    // Only an exact re-selection of an already confirmed personal profile is
    // the same physical grinder. An alias, rename or catalogue model is not.
    if (p.grinder.label === label && sameGrinderProfile(p.grinder, p.grinder)) return p
    return { ...p, grinder: { id, label } }
  }
  return { calibration: {}, grinder: { id, label } }
}

/* RedClix changes the physical click scale. Legacy profiles have a single
   calibration map, without a mode-specific archive. Refuse to move personal
   settings to another scale; no destructive reset or numerical conversion.
   Only the exact generated approximate table can be regenerated. */
export function withRedClix(p: GrinderProfile, next: boolean): GrinderProfile {
  const model = findGrinder(p.grinder?.id)
  if (model?.id !== 'comandante-c40' || Boolean(p.redClix) === next) return p
  let calibration = p.calibration
  if (hasCalibration(p)) {
    const factory = factoryCalibration(model.id, p.redClix)
    const isFactory = GRIND_SIZES.every(s => (p.calibration[s] ?? '') === (factory[s] ?? ''))
    if (!isFactory) return p
    calibration = factoryCalibration(model.id, next)
  }
  // Saved plans have no RedClix witness. Do not retain their physical anchor
  // across an actual scale switch; a new personal profile must be confirmed.
  return { ...p, grinder: { id: model.id, label: model.label }, redClix: next, calibration }
}
