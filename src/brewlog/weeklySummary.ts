import type { BrewLog } from '../types'
import type { Decision } from './cupDecision'

/** Today plus six previous local calendar days. Never infer brew dates or verdicts. */
export function summarizeWeek(logs: readonly BrewLog[], now: number,
  decisionOf: (log: BrewLog) => Decision | null | undefined) {
  const start = new Date(now)
  start.setHours(0, 0, 0, 0)
  start.setDate(start.getDate() - 6)
  const lots = new Set<string>()
  let cups = 0
  let repeats = 0
  let lastRepeat: BrewLog | undefined
  for (const log of logs) {
    if (!Number.isFinite(log.startedAt) || log.startedAt <= 0 ||
      log.startedAt < start.getTime() || log.startedAt > now) continue
    cups++
    if (log.beanId?.trim()) lots.add(log.beanId.trim())
    if (decisionOf(log) !== 'Повторить') continue
    repeats++
    if (!lastRepeat || log.startedAt > lastRepeat.startedAt) lastRepeat = log
  }
  return { cups, lots: lots.size, repeats, lastRepeat }
}
