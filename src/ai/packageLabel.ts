/** Only editable label facts, never model-proposed brewing parameters. */
export interface PackageLabel {
  name: string
  origin: string
  process?: 'washed' | 'natural' | 'honey' | 'anaerobic' | 'other'
  roastLevel?: 'light' | 'medium' | 'dark'
  roastDate?: string
  notes: string
}

export const EMPTY_PACKAGE_LABEL: PackageLabel = { name: '', origin: '', notes: '' }

export function readPackageLabel(value: unknown): PackageLabel | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const obj = value as Record<string, unknown>
  const text = (input: unknown, max: number) => typeof input === 'string'
    ? input.replace(/\p{Cc}+/gu, ' ').trim().slice(0, max)
    : ''
  const { process, roastLevel, roastDate } = obj
  const day = typeof roastDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(roastDate) ? new Date(roastDate + 'T00:00:00Z') : null
  return {
    name: text(obj.name, 120), origin: text(obj.origin, 160), notes: text(obj.notes, 400),
    ...(process === 'washed' || process === 'natural' || process === 'honey' || process === 'anaerobic' || process === 'other' ? { process } : {}),
    ...(roastLevel === 'light' || roastLevel === 'medium' || roastLevel === 'dark' ? { roastLevel } : {}),
    ...(day && Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === roastDate ? { roastDate: day.toISOString().slice(0, 10) } : {}),
  }
}

export const hasPackageLabel = (label: PackageLabel): boolean => Object.values(label).some(Boolean)
