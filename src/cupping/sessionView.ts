// View-model helpers for a classic or CoE session: where it opens, how a lot's
// progress reads and how lots rank. Scoring itself stays in sca.ts.
import type { CuppingLot } from '../types'
import { COE_ATTRS, CUP_ATTRS, QUALITY_ATTRS, scoreFor, type CuppingForm, type CuppingScore } from './sca'
import { fmt } from './text'

export type SessionStep = 'lots' | 'scores' | 'compare' | 'result'

export const SESSION_STEPS: ReadonlyArray<readonly [SessionStep, string]> = [
  ['lots', 'Лоты'],
  ['scores', 'Оценки'],
  ['compare', 'Сравнение'],
  ['result', 'Итог'],
]

type Attribute = { key: string; label: string }

/** The editor bounds of each form. The totals are what a fully rated lot adds up to in sca.ts. */
export const FORM_SPEC: Record<CuppingForm, {
  attrs: readonly Attribute[]
  cupAttrs: readonly { key: 'sweetness' | 'uniformity' | 'clean'; label: string }[]
  min: number
  max: number
  step: number
  maxQuality: number
  maxCups: number
}> = {
  sca: {
    attrs: QUALITY_ATTRS, cupAttrs: CUP_ATTRS, min: 6, max: 10, step: 0.25,
    maxQuality: QUALITY_ATTRS.length * 10, maxCups: CUP_ATTRS.length * 10,
  },
  coe: {
    attrs: COE_ATTRS, cupAttrs: CUP_ATTRS.filter(c => c.key === 'uniformity'), min: 0, max: 10, step: 0.5,
    maxQuality: COE_ATTRS.length * 10, maxCups: 10,
  },
}

/** A lot nobody has touched: nothing rated, no cup judged, no defect, no note. */
export function isPristineLot(lot: CuppingLot): boolean {
  if (Object.values(lot.quality ?? {}).some(value => value !== null && value !== undefined)) return false
  if (Object.values(lot.cups ?? {}).some(flags => Array.isArray(flags) && flags.some(flag => flag !== null))) return false
  if (lot.defects?.length) return false
  if (lot.defectsReviewed) return false
  return !(lot.notes ?? '').trim()
}

const allScores = (lots: readonly CuppingLot[], form: CuppingForm) => lots.map(lot => scoreFor(form, lot))

/** Where a session opens: name untouched lots, continue scoring, or read the result. */
export function openingStep(lots: readonly CuppingLot[], form: CuppingForm): SessionStep {
  if (lots.length && lots.every(isPristineLot)) return 'lots'
  const scores = allScores(lots, form)
  if (scores.length && scores.every(score => score.status === 'complete')) return 'result'
  return 'scores'
}

/** The first lot without a result, in tasting order. */
export function firstOpenLotId(lots: readonly CuppingLot[], form: CuppingForm): string | undefined {
  return lots.find(lot => scoreFor(form, lot).status !== 'complete')?.id
}

/** What is left before a lot gets its result. */
export function lotProgress(score: CuppingScore): string {
  if (score.status === 'complete') return 'оценён полностью'
  if (score.status === 'legacy-review') return 'нужна проверка старой оценки'
  const gaps: string[] = []
  if (score.qualityDone !== score.qualityRequired) gaps.push(`оценки ${score.qualityDone}/${score.qualityRequired}`)
  if (score.cupsDone !== score.cupsRequired) gaps.push(`чашки ${score.cupsDone}/${score.cupsRequired}`)
  if (!score.defectsReviewed) gaps.push('дефекты не проверены')
  return gaps.length === 3 && score.qualityDone === 0 && score.cupsDone === 0 && score.defects === 0
    ? 'не начат' : gaps.join(' · ')
}

/** Short state for a lot tab: its result, or rated scales out of the required ones. */
export function lotTabState(score: CuppingScore): string {
  if (score.total !== null) return fmt(score.total)
  return score.status === 'legacy-review' ? 'проверить' : `${score.qualityDone ?? 0}/${score.qualityRequired}`
}

export type RankedLot = { lot: CuppingLot; index: number; score: CuppingScore }

/** Lots with a result first, best on top; the rest keep tasting order. */
export function rankLots(lots: readonly CuppingLot[], form: CuppingForm): RankedLot[] {
  const rows = lots.map((lot, index) => ({ lot, index, score: scoreFor(form, lot) }))
  const done = rows.filter(row => row.score.status === 'complete')
    .sort((a, b) => (b.score.total ?? 0) - (a.score.total ?? 0))
  return [...done, ...rows.filter(row => row.score.status !== 'complete')]
}

/**
 * The value to single out per attribute in the comparison: the highest among
 * rated lots, unless fewer than two are rated or they all agree.
 */
export function bestValues(lots: readonly CuppingLot[], attrs: readonly Attribute[]): Record<string, number | null> {
  const best: Record<string, number | null> = {}
  for (const attribute of attrs) {
    const rated = lots.map(lot => lot.quality?.[attribute.key]).filter((value): value is number => typeof value === 'number')
    const high = Math.max(...rated)
    best[attribute.key] = rated.length >= 2 && high > Math.min(...rated) ? high : null
  }
  return best
}
