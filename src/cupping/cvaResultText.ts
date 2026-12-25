// Presentation helpers for the CVA result view. They read a probe and describe it;
// the score itself stays in cva.ts.
import { CVA_DEFECTS, validScale, type CvaRecord } from './cva'
import { plural } from './text'

export { plural } from './text'

/**
 * What still blocks the SCA-104 result, in the order a taster fixes it.
 * Mirrors the conditions of affectiveScore without recomputing the score.
 */
export function affectiveGaps(draft: CvaRecord): string[] {
  const gaps: string[] = []
  const missing = draft.quality.filter(value => !validScale(value, 1, 9)).length
  if (missing) gaps.push(`${missing} ${plural(missing, ['оценка', 'оценки', 'оценок'])} качества`)
  if (!draft.reviewed) gaps.push('подтверждение проверки чашек')
  const defective = draft.defective.filter(Boolean).length
  if (defective && !draft.defect) gaps.push('тип дефекта')
  if (defective < draft.defective.length && draft.defective.some((flag, index) => flag && !draft.uneven[index]))
    gaps.push('неоднородность дефектных чашек')
  return gaps
}

/** Progress sentence for the descriptive scales, e.g. "Заполнено 5 шкал из 7". */
export function descriptiveProgress(draft: CvaRecord): string {
  const done = draft.intensity.filter(value => validScale(value, 0, 15)).length
  return `Заполнено ${done} ${plural(done, ['шкала', 'шкалы', 'шкал'])} из ${draft.intensity.length}`
}

const marked = (flags: boolean[]) =>
  flags.map((flag, index) => flag ? String(index + 1) : null).filter((number): number is string => number !== null)
const cups = (numbers: string[]) => `${numbers.length > 1 ? 'чашки' : 'чашка'} ${numbers.join(', ')}`

/** One line for the five-cup review, or null while no cup is marked and nothing is confirmed. */
export function cupReviewLine(draft: CvaRecord): string | null {
  const uneven = marked(draft.uneven)
  const defective = marked(draft.defective)
  if (!uneven.length && !defective.length) return draft.reviewed ? 'Пять чашек проверены: одинаковые, без дефектов.' : null
  const parts: string[] = []
  if (uneven.length) parts.push(`${uneven.length > 1 ? 'отличаются' : 'отличается'} — ${cups(uneven)}`)
  if (defective.length) parts.push(`с дефектом — ${cups(defective)}`)
  return [
    `Чашки: ${parts.join('; ')}.`,
    defective.length ? (draft.defect ? `Тип дефекта: ${CVA_DEFECTS[draft.defect].toLowerCase()}.` : 'Тип дефекта не указан.') : '',
    draft.reviewed ? 'Проверка пяти чашек подтверждена.' : 'Проверка пяти чашек не подтверждена.',
  ].filter(Boolean).join(' ')
}
