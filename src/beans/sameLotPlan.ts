import { repeatPlanFromLog, type RepeatPlan } from '../brewlog/repeatPlan'
import type { Decision } from '../brewlog/cupDecision'
import { hasUserReportedBrewLogField } from '../brewlog/provenance'
import { sameGrinderProfile } from '../grinders/grind'
import type { BrewLog, Grind } from '../types'
import type { WaterTdsBand } from '../water/tds'

export interface SameLotContext {
  beanId: string
  roastDate?: string
  method: string
  doseG: number
  grinder?: Grind['grinder']
  waterTdsBand?: WaterTdsBand
}
export interface SameLotPlan {
  log: BrewLog
  plan: RepeatPlan
  evidence: 'repeat' | 'balanced'
}

export function selectSameLotPlan(
  logs: readonly BrewLog[], context: SameLotContext,
  decisionFor: (log: BrewLog) => Decision | null | undefined,
): SameLotPlan | undefined {
  if (context.method !== 'v60' || !context.beanId || !Number.isFinite(context.doseG) || context.doseG <= 0) return
  const counts = new Map<string, number>()
  for (const log of logs) {
    if (log && typeof log.id === 'string') counts.set(log.id, (counts.get(log.id) ?? 0) + 1)
  }
  const eligible: SameLotPlan[] = []
  for (const log of logs) {
    if (!log || typeof log.id !== 'string' || !log.id || /\p{Surrogate}/u.test(log.id) || counts.get(log.id) !== 1 ||
        !Number.isSafeInteger(log.createdAt) || log.createdAt <= 0 ||
        !Number.isFinite(log.startedAt) || log.startedAt <= 0 ||
        log.beanId !== context.beanId || log.method !== context.method || log.doseG !== context.doseG ||
        log.beanRoastDate !== context.roastDate || log.waterTdsBand !== context.waterTdsBand) continue
    const plan = repeatPlanFromLog(log)
    if (!plan || plan.tempC <= 0 || plan.tempC > 100) continue
    // A numeric/labelled setting is useful only on that confirmed physical grinder.
    // Generic grind sizes remain portable when neither cup uses a saved grinder.
    if (plan.grind?.setting || plan.grind?.grinder || context.grinder) {
      if (!sameGrinderProfile(plan.grind?.grinder, context.grinder)) continue
    }
    const decision = decisionFor(log)
    if (decision === 'Доработать' || decision === 'Не повторять' || decision === undefined) continue
    if (decision === 'Повторить') eligible.push({ log, plan, evidence: 'repeat' })
    else if (log.taste === 'balanced' && (log.rating ?? 0) >= 4 &&
      hasUserReportedBrewLogField(log, 'taste') && hasUserReportedBrewLogField(log, 'rating')) {
      eligible.push({ log, plan, evidence: 'balanced' })
    }
  }
  return eligible.sort((a, b) => Number(b.evidence === 'repeat') - Number(a.evidence === 'repeat') ||
    b.log.startedAt - a.log.startedAt)[0]
}
