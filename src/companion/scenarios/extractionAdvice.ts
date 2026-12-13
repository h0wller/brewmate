import type { BrewLog } from '../../types'
import { hasUserReportedBrewLogField } from '../../brewlog/provenance'
import { diagnoseNextCup } from '../../beans/dialIn'

/* Use the same one-variable sensory hypothesis as the journal. A rating
 * describes preference, not the cause of the taste or measured extraction. */
export function extractionAdvice(log: BrewLog): string {
  const rating = hasUserReportedBrewLogField(log, 'rating') ? log.rating : undefined
  const taste = hasUserReportedBrewLogField(log, 'taste') ? log.taste : undefined
  const lines: string[] = []
  if (rating !== undefined) {
    const label = rating >= 4 ? 'Хороший результат по вашей оценке' : 'Ваша оценка'
    lines.push(`${label}: ${rating}/5. Оценка сама по себе не устанавливает причину вкуса.`)
  } else if (!taste) {
    lines.push('Нет подтверждённой сенсорной оценки.')
  } else {
    lines.push('Числовая оценка не подтверждена.')
  }

  // The shared weak-cup hypothesis computes a rounded dose increase. Refuse
  // a numeric suggestion when the source or resulting dose is unusable.
  const nextDose = taste === 'weak' ? Math.round(log.doseG * 1.05 * 10) / 10 : undefined
  if (nextDose !== undefined && (!Number.isFinite(log.doseG) || log.doseG < 1 ||
      log.doseG > 500 || !Number.isFinite(nextDose) || nextDose <= log.doseG || nextDose > 500)) {
    lines.push('Проверь дозу кофе в записи. До уточнения не меняй параметры.')
  } else {
    const advice = diagnoseNextCup(log)
    lines.push(advice.title)
    if (advice.confidence === 'starting-point') lines.push('Гипотеза для проверки, не результат измерения.')
    lines.push(advice.reason, advice.action)
    if (taste === 'weak') lines.push('Проверь допустимую загрузку оборудования.')
  }
  if (log.notes) lines.push(`Заметка: «${log.notes.slice(0, 120)}»`)
  return lines.join('\n')
}
