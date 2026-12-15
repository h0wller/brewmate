import type { BeanProfile } from './types'

const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const id = (v: unknown): v is string => typeof v === 'string' && v.length > 0
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const optionalString = (v: unknown) => v === undefined || typeof v === 'string'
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
