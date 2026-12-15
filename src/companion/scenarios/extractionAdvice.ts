import type { BrewLog } from '../../types'
import { diagnoseNextCup } from '../../beans/dialIn'
import { hasUserReportedBrewLogField } from '../../brewlog/provenance'

function nextCupAdvice(log: BrewLog): string {
  if (!hasUserReportedBrewLogField(log, 'taste')) {
    return 'Нет подтверждённой сенсорной оценки вкуса. Отметь вкус в журнале — по одному баллу нельзя выбрать настройку.'
  }
  if (log.taste === 'weak' && (!Number.isFinite(log.doseG) || log.doseG <= 0)) {
    return 'Проверь дозу кофе в журнале. Для расчёта следующей пробы нужна доза в граммах больше нуля.'
  }

  const { reason, action, confidence } = diagnoseNextCup(log)
  const lines = [reason, action]
  if (confidence === 'starting-point') {
    lines.push('Если уже проводишь серию проб, сверь следующий шаг с планом в журнале.')
  }
  return lines.join('\n')
}

export function extractionAdvice(log: BrewLog): string {
  const advice = nextCupAdvice(log)
  return log.notes ? `${advice}\nЗаметка: «${log.notes.slice(0, 120)}»` : advice
}
