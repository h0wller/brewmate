import type { CuppingLot, Defect } from '../types'
import { uid } from '../storage'

/* ---------- SCA ---------- */
export const QUALITY_ATTRS: { key: string; label: string }[] = [
  { key: 'aroma', label: 'Аромат' },
  { key: 'flavor', label: 'Вкус' },
  { key: 'aftertaste', label: 'Послевкусие' },
  { key: 'acidity', label: 'Кислотность' },
  { key: 'body', label: 'Тело' },
  { key: 'balance', label: 'Баланс' },
  { key: 'overall', label: 'Общее впечатление' },
]

/* ---------- CoE (локальная форма; формула не заявляется официальной) ---------- */
export const COE_ATTRS: { key: string; label: string }[] = [
  { key: 'aroma', label: 'Аромат' },
  { key: 'clean', label: 'Чистота чашки' },
  { key: 'sweet', label: 'Сладость' },
  { key: 'acidity', label: 'Кислотность' },
  { key: 'mouthfeel', label: 'Тело (Mouth feel)' },
  { key: 'flavor', label: 'Вкус' },
  { key: 'aftertaste', label: 'Послевкусие' },
  { key: 'balance', label: 'Баланс' },
  { key: 'overall', label: 'Общее впечатление' },
]

export const CUP_ATTRS = [
  { key: 'sweetness', label: 'Сладость' },
  { key: 'uniformity', label: 'Однородность' },
  { key: 'clean', label: 'Чистота чашки' },
] as const

export type CuppingForm = 'sca' | 'coe'
export type CuppingScoreStatus = 'incomplete' | 'complete' | 'legacy-review'

export interface CuppingScore {
  quality: number | null
  cups: number | null
  defects: number
  defectsReviewed: boolean
  total: number | null
  status: CuppingScoreStatus
  qualityDone: number | null
  qualityRequired: number
  cupsDone: number | null
  cupsRequired: number
}

export const q = (v: number) => String(+v.toFixed(2))

const ATTR_DEFAULT = 7
const CUP_COUNT = 5
const CUP_KEYS: Record<CuppingForm, readonly ('sweetness' | 'uniformity' | 'clean')[]> = {
  sca: ['sweetness', 'uniformity', 'clean'],
  coe: ['uniformity'],
}

export const emptyLot = (name: string): CuppingLot => {
  const quality: Record<string, number | null> = {}
  for (const a of [...QUALITY_ATTRS, ...COE_ATTRS]) quality[a.key] ??= null
  return {
    id: uid(),
    name,
    assessmentVersion: 2,
    quality,
    cups: {
      sweetness: Array(CUP_COUNT).fill(null),
      uniformity: Array(CUP_COUNT).fill(null),
      clean: Array(CUP_COUNT).fill(null),
    },
    defects: [],
    defectsReviewed: false,
    notes: '',
  }
}

export const defectPoints = (d: Defect) =>
  d.intensity * d.cups * (d.type === 'fault' ? 2 : 1)

/**
 * Legacy sessions were saved without any marker distinguishing auto-defaults from user input.
 * Preserve their data, but require a deliberate review before calculating or showing their score.
 */
export function confirmLegacyLot(lot: CuppingLot): CuppingLot {
  if (lot.assessmentVersion === 2) return lot
  const quality = { ...lot.quality }
  for (const a of [...QUALITY_ATTRS, ...COE_ATTRS]) {
    if (typeof quality[a.key] !== 'number' || !Number.isFinite(quality[a.key])) quality[a.key] = ATTR_DEFAULT
  }
  return { ...lot, quality, legacyConfirmed: true, defectsReviewed: true }
}

function score(form: CuppingForm, lot: CuppingLot): CuppingScore {
  const defects = lot.defects.reduce((sum, d) => sum + defectPoints(d), 0)
  const defectsReviewed = lot.defectsReviewed === true
  const attrs = form === 'coe' ? COE_ATTRS : QUALITY_ATTRS
  const cupKeys = CUP_KEYS[form]
  const cupsRequired = cupKeys.length * CUP_COUNT

  if (lot.assessmentVersion !== 2 && lot.legacyConfirmed !== true) {
    return {
      quality: null,
      cups: null,
      defects,
      defectsReviewed,
      total: null,
      status: 'legacy-review',
      qualityDone: null,
      qualityRequired: attrs.length,
      cupsDone: null,
      cupsRequired,
    }
  }

  const qualityValues = attrs.map(a => {
    const value = lot.quality?.[a.key]
    if (value === null || value === undefined) {
      return lot.assessmentVersion !== 2 && lot.legacyConfirmed ? ATTR_DEFAULT : null
    }
    return typeof value === 'number' && Number.isFinite(value) ? value : null
  })
  const qualityValuesComplete = qualityValues.every((value): value is number => value !== null)
  const qualityDone = qualityValues.filter((value): value is number => value !== null).length

  const cupValues = cupKeys.flatMap(key => {
    const values = lot.cups?.[key]
    return Array.isArray(values) && values.length === CUP_COUNT ? values : []
  })
  const cupsDone = cupValues.filter((value): value is boolean => typeof value === 'boolean').length
  const qualityComplete = qualityValuesComplete
  const cupsComplete = cupValues.length === cupsRequired && cupsDone === cupsRequired

  if (!qualityComplete || !cupsComplete || !defectsReviewed) {
    return {
      quality: null,
      cups: null,
      defects,
      defectsReviewed,
      total: null,
      status: 'incomplete',
      qualityDone,
      qualityRequired: attrs.length,
      cupsDone,
      cupsRequired,
    }
  }

  const quality = qualityValues.reduce((sum, value) => sum + value, 0)
  const cups = cupValues.reduce((sum, value) => sum + (value === true ? 2 : 0), 0)
  return {
    quality,
    cups,
    defects,
    defectsReviewed,
    total: quality + cups - defects,
    status: 'complete',
    qualityDone,
    qualityRequired: attrs.length,
    cupsDone,
    cupsRequired,
  }
}

export function scaScore(lot: CuppingLot): CuppingScore {
  return score('sca', lot)
}

export function coeScore(lot: CuppingLot): CuppingScore {
  return score('coe', lot)
}

export const scoreFor = (form: CuppingForm, lot: CuppingLot): CuppingScore =>
  score(form, lot)


/** Any mutation to an existing defect invalidates the user's previous review. */
export function updateLotDefect(
  lot: CuppingLot,
  id: string,
  patch: Partial<Omit<Defect, 'id'>>,
): CuppingLot {
  if (!lot.defects.some(defect => defect.id === id)) return lot
  return {
    ...lot,
    defects: lot.defects.map(defect => defect.id === id ? { ...defect, ...patch } : defect),
    defectsReviewed: false,
  }
}

/** Removing a defect changes the reviewed list and requires confirmation again. */
export function removeLotDefect(lot: CuppingLot, id: string): CuppingLot {
  const defects = lot.defects.filter(defect => defect.id !== id)
  if (defects.length === lot.defects.length) return lot
  return { ...lot, defects, defectsReviewed: false }
}
