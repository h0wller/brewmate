import { readBeanElevation, type BeanElevationM } from '../beans/beanFacts.js'
import { isBeanProcess, readProcessLabelText, type BeanProcess } from '../beans/processLabel.js'

/** Only editable label facts, never model-proposed brewing parameters. */
export interface PackageLabel {
  name: string
  origin: string
  variety?: string
  elevationM?: BeanElevationM
  process?: BeanProcess
  processLabelText?: string
  roastLevel?: 'light' | 'medium' | 'dark'
  roastDate?: string
  notes: string
}

export const EMPTY_PACKAGE_LABEL: PackageLabel = { name: '', origin: '', notes: '' }

export function readPackageLabel(value: unknown, options?: { confirmedProcessLabelText?: boolean }): PackageLabel | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const obj = value as Record<string, unknown>
  const text = (input: unknown, max: number) => typeof input === 'string'
    ? input.replace(/\p{Cc}+/gu, ' ').trim().slice(0, max)
    : ''
  const { process, roastLevel, roastDate } = obj
  const processLabelText = options?.confirmedProcessLabelText ? readProcessLabelText(obj.processLabelText) : undefined
  const variety = text(obj.variety, 140)
  const elevationM = readBeanElevation(obj.elevationM)
  const day = typeof roastDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(roastDate) ? new Date(roastDate + 'T00:00:00Z') : null
  return {
    name: text(obj.name, 120), origin: text(obj.origin, 160), notes: text(obj.notes, 400),
    ...(variety ? { variety } : {}),
    ...(elevationM ? { elevationM } : {}),
    ...(isBeanProcess(process) ? { process } : {}),
    ...(processLabelText ? { processLabelText } : {}),
    ...(roastLevel === 'light' || roastLevel === 'medium' || roastLevel === 'dark' ? { roastLevel } : {}),
    ...(day && Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === roastDate ? { roastDate: day.toISOString().slice(0, 10) } : {}),
  }
}

export const hasPackageLabel = (label: PackageLabel): boolean => Object.values(label).some(Boolean)
