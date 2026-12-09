import type { BeanProfile, CuppingSession } from './types'

const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const id = (v: unknown): v is string => typeof v === 'string' && v.length > 0
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const optionalString = (v: unknown) => v === undefined || typeof v === 'string'
const optionalBoolean = (v: unknown) => v === undefined || typeof v === 'boolean'
const positiveTime = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v > 0
const identity = (v: Record<string, unknown>) => id(v.id) && positiveTime(v.createdAt) &&
  (v.updatedAt === undefined || positiveTime(v.updatedAt))

/** Non-mutating admission, not migration. Unknown extra fields survive.
 * Refuse known fields with incompatible types rather than publish them to UI. */
export function isEditableBean(v: unknown): v is BeanProfile {
  if (!object(v) || !identity(v) || typeof v.name !== 'string') return false
  return ['origin', 'process', 'photoColor', 'roastDate', 'notes'].every(key => optionalString(v[key])) &&
    (v.roastLevel === undefined || v.roastLevel === 'light' || v.roastLevel === 'medium' || v.roastLevel === 'dark') &&
    (v.agtron === undefined || finite(v.agtron))
}

function uniqueRows(rows: unknown[], check: (row: unknown) => boolean): boolean {
  return rows.every(row => object(row) && id(row.id) && check(row)) &&
    new Set(rows.map(row => (row as Record<string, unknown>).id)).size === rows.length
}

function validLot(v: unknown): boolean {
  if (!object(v) || !id(v.id) || typeof v.name !== 'string' ||
      (v.assessmentVersion !== undefined && v.assessmentVersion !== 2) ||
      !optionalBoolean(v.legacyConfirmed) || !optionalBoolean(v.defectsReviewed) || !optionalString(v.notes) ||
      !object(v.quality) || !Object.values(v.quality).every(score => score === null || finite(score)) ||
      !object(v.cups) || !Array.isArray(v.defects)) return false
  const cups = v.cups
  // Preserve incomplete/null ratings and supported legacy boolean arrays.
  // Do not pad, score, coerce or fill any value during admission.
  if (!['sweetness', 'uniformity', 'clean'].every(key => {
    const values = cups[key]
    return Array.isArray(values) && values.length === 5 &&
      values.every(value => value === null || typeof value === 'boolean')
  })) return false
  return uniqueRows(v.defects, defect => object(defect) &&
    (defect.type === 'taint' || defect.type === 'fault') && finite(defect.intensity) && finite(defect.cups))
}

export function isEditableSession(v: unknown): v is CuppingSession {
  return object(v) && identity(v) && typeof v.title === 'string' &&
    (v.form === 'sca' || v.form === 'coe') && Array.isArray(v.lots) &&
    v.lots.length > 0 && uniqueRows(v.lots, validLot)
}

/** Validate raw record collections before any permissive sanitizer or merge.
 * Absent collections are supported in older backups; present incompatible
 * collections must not be silently projected to empty or lose older evidence. */
export function assertRecordCollections(raw: unknown): void {
  if (!object(raw)) return
  for (const [key, label, check] of [
    ['beans', 'зерно', isEditableBean],
    ['sessions', 'каппинг', isEditableSession],
  ] as const) {
    if (!Object.hasOwn(raw, key)) continue
    const rows = raw[key]
    if (!Array.isArray(rows) || !uniqueRows(rows, check)) {
      throw new Error('Несовместимые данные: ' + label + '. Операция остановлена до записи. Сохраните исходную копию.')
    }
  }
}
