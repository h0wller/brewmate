import { repeatPlanFromLog, type RepeatPlan } from '../brewlog/repeatPlan'
import type { Decision } from '../brewlog/cupDecision'
import { hasUserReportedBrewLogField } from '../brewlog/provenance'
import { hasHiddenGrindFieldsInObject, sameGrinderProfile } from '../grinders/grind'
import type { BrewLog, Grind } from '../types'
import type { WaterTdsBand } from '../water/tds'
import { waterSnapshot, type WaterSnapshot } from '../water/profiles'
import { sameWaterRecord } from '../brewlog/waterTrial'
import { repeatWaterContext } from '../brewlog/repeatWater'
import { moccamasterModeForPlan } from '../moccamasterPlan'
import type { MoccamasterMode } from './engine'
import { parseActualSetting } from '../grind/setting'
import { getGrinderScale } from '../grinders/presets'

export interface SameLotContext {
  beanId: string
  roastDate?: string
  method: string
  doseG: number
  grinder?: Grind['grinder']
  waterTdsBand?: WaterTdsBand
  waterPlan?: WaterSnapshot
  moccamasterMode?: MoccamasterMode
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
  return selectEligibleLotPlan(logs, context, decisionFor, false)
}

/** Reference only: the same strict evidence and context gates, but a different recorded plan dose.
 * Never use this result as the repeat action for the currently selected dose.
 */
export function selectOtherDoseLotPlan(
  logs: readonly BrewLog[], context: SameLotContext,
  decisionFor: (log: BrewLog) => Decision | null | undefined,
): SameLotPlan | undefined {
  return selectEligibleLotPlan(logs, context, decisionFor, true)
}

// Preserve a user's own literal dial reading, not an estimated preset or a
// range. Drogheria has no verified factory mapping: its divisions remain manual.
function hasExactMachineSetting(grind: Grind | undefined) {
  const scale = getGrinderScale(grind?.grinder?.id)
  const setting = grind?.setting
  if (!setting) return false
  if (!scale) {
    const manual = grind.grinder?.id === 'eureka-drogheria'
    const numeric = manual
      ? /^\s*(?:\d+(?:[.,]\d+)?|[.,]\d+)\s*(?:дел\.?|делени(?:е|я|й))?\s*$/iu
      : /^\s*(?:\d+(?:[.,]\d+)?|[.,]\d+)\s*$/u
    if (!numeric.test(setting)) return false
  }
  const value = parseActualSetting(setting, scale)
  return value !== null && value >= 0
}

function selectEligibleLotPlan(
  logs: readonly BrewLog[], context: SameLotContext,
  decisionFor: (log: BrewLog) => Decision | null | undefined, otherDose: boolean,
): SameLotPlan | undefined {
  if ((context.method !== 'v60' && context.method !== 'hario-switch' && context.method !== 'moccamaster') || !context.beanId || !Number.isFinite(context.doseG) || context.doseG <= 0) return
  const counts = new Map<string, number>()
  for (const log of logs) {
    if (log && typeof log.id === 'string') counts.set(log.id, (counts.get(log.id) ?? 0) + 1)
  }
  const eligible: SameLotPlan[] = []
  for (const log of logs) {
    if (!log || typeof log.id !== 'string' || !log.id || /\p{Surrogate}/u.test(log.id) || counts.get(log.id) !== 1 ||
        !Number.isSafeInteger(log.createdAt) || log.createdAt <= 0 ||
        !Number.isFinite(log.startedAt) || log.startedAt <= 0 ||
        log.beanId !== context.beanId || log.method !== context.method || (otherDose ? log.doseG === context.doseG : log.doseG !== context.doseG) ||
        log.beanRoastDate !== context.roastDate || (!context.waterPlan && log.waterTdsBand !== context.waterTdsBand)) continue
    const plan = repeatPlanFromLog(log)
    if (!plan || plan.tempC <= 0 || plan.tempC > 100) continue
    // A selected mixture is not interchangeable with a legacy TDS category.
    if (context.waterPlan && (!sameWaterRecord(context.waterPlan, log.waterSnapshot) ||
        !sameWaterRecord(context.waterPlan, plan.waterPlan))) continue
    // For Switch, only offer a complete known plan for explicitly selected water.
    if (context.method === 'hario-switch' && (!context.waterPlan || !waterSnapshot(log.waterSnapshot) ||
        !context.roastDate || plan.steps.some(step => !step.valve) ||
        plan.steps.at(-1)?.pourTo !== plan.waterG)) continue
    // Machine repeats need a known generated mode, explicit actual water, and
    // a personal grinder setting. Do not equate timer/plan with physical execution.
    if (context.method === 'moccamaster' && (!context.waterPlan || !context.roastDate ||
        !context.moccamasterMode || repeatWaterContext(log).kind !== 'same' ||
        log.waterTrialTarget !== undefined || hasHiddenGrindFieldsInObject(log.grind) ||
        moccamasterModeForPlan(plan.steps, plan.waterG) !== context.moccamasterMode ||
        plan.steps.at(-1)?.pourTo !== plan.waterG || !hasExactMachineSetting(plan.grind) ||
        !sameGrinderProfile(plan.grind?.grinder, context.grinder))) continue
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
