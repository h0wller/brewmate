import { fromDose, scaleSteps } from '../recipeScale'
import { sameGrinderProfile } from '../grinders/grind'
import { findGrinder } from '../grinders/catalog'
import { getGrinderScale } from '../grinders/presets'
import { parseActualSetting } from '../grind/setting'
import type { BrewLog, Grind, Recipe } from '../types'
import { repeatPlanFromLog, type RepeatPlan } from './repeatPlan'
import { waterSnapshot, type WaterSnapshot } from '../water/profiles'
import { sameWaterRecord } from './waterTrial'
import { largestClosedPour } from './switchCapacity'
import { analyzeBrewEvidence } from './brewEvidence'
import { proposeV60PourExperiment, type PourExperimentDirection } from './v60PourExperiment'
import { stableJson } from '../sync/merge'

export const decisions = ['Не повторять', 'Доработать', 'Повторить'] as const
export type Decision = typeof decisions[number]

/** A local trial request may proceed without saving a repeat decision; an
 * explicit no-repeat or an unreadable decision is always a veto. */
export function canOpenGuidedTrial(choice: Decision | null | undefined) {
  return choice !== undefined && choice !== 'Не повторять'
}

// Keep personal intent out of BrewLog, ratings, sensory evidence and sync.
export const decisionKey = (log: BrewLog) => 'brewmate.decision.v1.' + JSON.stringify([log.id, log.createdAt])
export const sourceKey = (recipeId: string) => 'brewmate.trial-source.v1.' + recipeId
/* Явное снятие хранится в том же ключе отдельным значением: одна запись, без отдельного маркера. */
export const DECISION_CLEARED_VALUE = '__brewmate_cleared__'

export function readDecision(log: BrewLog, read = (key: string) => localStorage.getItem(key)): Decision | null | undefined {
  try {
    const raw = read(decisionKey(log))
    if (raw === null || raw === DECISION_CLEARED_VALUE) return null
    return decisions.find(option => option === raw)
  } catch { return undefined }
}

export function saveDecision(log: BrewLog, previous: Decision | null, next: Decision | null) {
  if (readDecision(log) !== previous) return false
  try {
    // Одна запись: снятие пишет sentinel в тот же ключ. Сбой записи сохраняет прежнее значение.
    localStorage.setItem(decisionKey(log), next === null ? DECISION_CLEARED_VALUE : next)
    return readDecision(log) === next
  } catch { return false }
}

/** `doseOnlyG` (Switch) keeps water and steps; `doseG` rescales them by the ratio. */
export type TrialField = 'doseG' | 'doseOnlyG' | 'waterG' | 'tempC' | 'grind' | 'waterPlan' | 'pourSteps'
type TrialValue = number | string | WaterSnapshot | undefined

// A catalogue model is not a physical grinder identity. The brewer can
// explicitly confirm the same device for a manual Moccamaster experiment.
export function needsManualMoccamasterGrinder(plan: RepeatPlan) {
  return plan.method === 'moccamaster' && !!plan.grind?.setting?.trim() &&
    !!plan.grind.grinder?.id && !plan.grind.grinder.profileId
}

export function canAdjustGrind(plan: RepeatPlan, grinder?: Grind['grinder'], confirmedSameGrinder = false) {
  // A Switch setting can be recorded by hand without attaching today's grinder.
  if (plan.method === 'hario-switch')
    return !plan.grind?.grinder || sameGrinderProfile(plan.grind.grinder, grinder)
  return (plan.method === 'v60' || plan.method === 'moccamaster') && !!plan.grind?.setting?.trim() &&
    (sameGrinderProfile(plan.grind.grinder, grinder) || (confirmedSameGrinder && needsManualMoccamasterGrinder(plan)))
}

export function sameSetting(left: string, right: string) {
  const key = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ').replace(/(\d),(?=\d)/g, '$1.')
  return key(left) === key(right)
}

/** Only expand spelling equivalence on one identified physical scale.
 * Keep raw text and legacy guard semantics; never infer a setting or convert units. */
export function sameSettingOnProfile(left: string, right: string, saved?: Grind['grinder'], current?: Grind['grinder']) {
  if (sameSetting(left, right)) return true
  if (!sameGrinderProfile(saved, current)) return false
  const model = findGrinder(saved?.id)
  // Filter logs do not record the Red Clix mode. Do not equate its alternate notation.
  if (!model || model.id === 'comandante-c40') return false
  const scale = getGrinderScale(model.id)
  // Drogheria has manual divisions but no preset scale; accept only whole division notation.
  const divisions = /^(?:\d+(?:[.,]\d+)?|[.,]\d+)\s*(?:дел\.?|делени(?:е|я|й)|divisions?)?$/iu
  if (!scale && (model.id !== 'eureka-drogheria' || !divisions.test(left.trim()) || !divisions.test(right.trim()))) return false
  if (scale?.unit === 'мкм') return false
  const a = parseActualSetting(left, scale), b = parseActualSetting(right, scale)
  if (a === null || b === null || a < 0 || a !== b || scale?.unit === 'кл.' && !Number.isSafeInteger(a)) return false
  const range = scale?.dialRange?.match(/^(\d+(?:\.\d+)?)\s*[–-]\s*(\d+(?:\.\d+)?)(?=\s|$)/)
  // Non-numeric catalogue scales do not establish numeric equivalence.
  return range ? a >= Number(range[1]) && a <= Number(range[2]) : !scale && model.id === 'eureka-drogheria'
}

export function validChange(plan: RepeatPlan, field: TrialField, value: TrialValue,
  grinder?: Grind['grinder'], sourceWater?: WaterSnapshot, confirmedSameGrinder = false) {
  if (field === 'pourSteps') return (value === 'more' || value === 'fewer') && proposeV60PourExperiment(plan, value).kind === 'experiment'
  if (field === 'waterPlan') return plan.method === 'v60' && !!waterSnapshot(value) && !sameWaterRecord(sourceWater, value)
  if (field === 'grind') {
    return canAdjustGrind(plan, grinder, confirmedSameGrinder) && typeof value === 'string' && value.trim().length > 0 &&
      value.length <= 200 && !sameSettingOnProfile(plan.grind?.setting ?? '', value, plan.grind?.grinder, grinder)
  }
  if (field === 'doseOnlyG') {
    // New guided fallback must have a complete readable source plan. The
    // existing manual doseG scaling contract is intentionally unchanged.
    if (plan.method !== 'hario-switch' || typeof value !== 'number' || !Number.isFinite(value) ||
      value <= 0 || value >= plan.doseG) return false
    const source = repeatPlanFromLog({ ...plan, id: '', createdAt: 0 })
    return !!source && (plan.waterPlan === undefined || source.waterPlan !== undefined) && largestClosedPour(plan) !== undefined
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value === plan[field]) return false
  if (plan.method === 'hario-switch') {
    if (field === 'tempC') return false
    const waterG = field === 'waterG' ? value : Math.round(value * (plan.waterG / plan.doseG))
    return waterG > 0 && Number.isSafeInteger(waterG)
  }
  return field === 'doseG' || (field === 'tempC' && plan.method === 'v60' && value <= 100)
}

export function makeTrial(plan: RepeatPlan, value: TrialValue, id: string, createdAt: number,
  field: TrialField, grinder?: Grind['grinder'], sourceWater?: WaterSnapshot, confirmedSameGrinder = false): Recipe | undefined {
  if (!validChange(plan, field, value, grinder, sourceWater, confirmedSameGrinder)) return
  const name = plan.title.replace(/^Повтор · /, '').replace(/^Стартовый V60 · 15 г$/, 'Стартовый V60')
  const recipe = { ...plan, id, createdAt, title: 'Проба · ' + name }
  if (field === 'pourSteps' && (value === 'more' || value === 'fewer')) {
    const experiment = proposeV60PourExperiment(plan, value)
    return experiment.kind === 'experiment' ? { ...recipe, steps: experiment.plan.steps } : undefined
  }
  if (field === 'grind' && typeof value === 'string') {
    return { ...recipe, ...(plan.grind?.grinder && !needsManualMoccamasterGrinder(plan) ? { grindTrial: true } : {}), grind: { ...plan.grind, setting: value.trim() } }
  }
  if (field === 'waterPlan') {
    const target = waterSnapshot(value)
    return { ...recipe, waterPlan: target, waterTrialTarget: target }
  }
  if (field === 'doseOnlyG' && typeof value === 'number') return { ...recipe, doseG: value }
  if (plan.method === 'hario-switch' && typeof value === 'number') {
    const scaled = field === 'doseG'
      ? fromDose({ water: plan.waterG, steps: plan.steps }, plan.waterG / plan.doseG, value)
      : { waterG: value, steps: scaleSteps(plan.steps, plan.waterG, value) }
    return { ...recipe, ...scaled }
  }
  return { ...recipe, [field]: value }
}

// Match the complete projected plan, including valve timings and planned water.
// A linked cup can differ from its source in more than the chosen variable.
export function switchTrialField(source: RepeatPlan, next: RepeatPlan) {
  if (source.method !== 'hario-switch' || next.method !== source.method) return
  // A tiny scaled dose can round back to exactly the original water and
  // steps. Classify the actual unchanged plan, not an unobservable intent.
  const sameWaterAndSteps = source.waterG === next.waterG && JSON.stringify(source.steps) === JSON.stringify(next.steps)
  const fields: TrialField[] = source.doseG !== next.doseG
    ? (sameWaterAndSteps ? ['doseOnlyG', 'doseG'] : ['doseG', 'doseOnlyG'])
    : source.waterG !== next.waterG ? ['waterG'] : ['grind']
  return fields.find(field => {
    const value = field === 'grind' ? next.grind?.setting : field === 'waterG' ? next.waterG : next.doseG
    const expected = makeTrial(source, value, '', 0, field, next.grind?.grinder)
    const plan = expected && repeatPlanFromLog(expected)
    return !!plan && JSON.stringify(plan) === JSON.stringify({ ...next, title: plan.title })
  })
}

function sourceIdentity(log: BrewLog, kind: 'trial' | 'repeat' = 'trial') {
  // Keep the original two-part trial identity for existing unfinished trials.
  return JSON.stringify(kind === 'repeat' ? [log.id, log.createdAt, kind] : [log.id, log.createdAt])
}

export function isRepeatOf(recipeId: string, log: BrewLog) {
  return localStorage.getItem(sourceKey(recipeId)) === sourceIdentity(log, 'repeat')
}

export function linkSource(recipeId: string, log: BrewLog, kind: 'trial' | 'repeat' = 'trial') {
  try {
    const key = sourceKey(recipeId)
    if (localStorage.getItem(key) !== null) return false
    const identity = sourceIdentity(log, kind)
    localStorage.setItem(key, identity)
    if (localStorage.getItem(key) !== identity) return false
    return () => {
      try {
        if (localStorage.getItem(key) === identity) localStorage.removeItem(key)
      } catch { /* The unlinked recipe ID is never reused. */ }
    }
  } catch { return false }
}

// Timer routes also open from Today, Recipes and bookmarks, bypassing the journal.
export function isLinkedGrindTrial(recipe: Recipe, history: BrewLog[]) {
  if (recipe.method === 'hario-switch' || recipe.method === 'moccamaster') return recipe.grindTrial === true
  if (recipe.method !== 'v60') return false
  // New recipes keep the safety requirement even after importing a backup or
  // losing the source cup. The older two-part link can only classify a trial
  // from its source; if the source cannot be proven, require a profile match.
  if (recipe.grindTrial === true) return true
  if (!recipe.grind?.setting) return false
  let raw: string | null
  try { raw = localStorage.getItem(sourceKey(recipe.id)) }
  catch { return false }
  if (!raw) return false
  let link: unknown
  try { link = JSON.parse(raw) }
  catch { return true }
  if (Array.isArray(link) && link.length === 3 && link[2] === 'repeat') return false
  const sources = history.filter(row => sourceIdentity(row) === raw)
  return sources.length !== 1 || !sources[0].grind?.setting ||
    !sameSetting(sources[0].grind.setting, recipe.grind.setting)
}

// A series follows many links. An index avoids scanning the whole journal for every cup.
export function trialSource(log: { recipeId?: string; id?: string }, history: BrewLog[] | ReadonlyMap<string, BrewLog | undefined>,
  read = (key: string) => localStorage.getItem(key)) {
  if (!log.recipeId) return
  try {
    const raw = read(sourceKey(log.recipeId))
    if (!raw) return
    if (!Array.isArray(history)) {
      const link: unknown = JSON.parse(raw)
      const row = Array.isArray(link) && history.get(link[0])
      return row && row.id !== log.id && (sourceIdentity(row) === raw || sourceIdentity(row, 'repeat') === raw)
        ? row : undefined
    }
    const matches = history.filter(row => row.id !== log.id && (
      sourceIdentity(row) === raw || sourceIdentity(row, 'repeat') === raw
    ))
    return matches.length === 1 ? matches[0] : undefined
  } catch { return }
}

/** Regenerate both permitted variants: a different plan or a changed second
 * variable must never be treated as the same pending pour experiment. */
export function pourTrialDirection(source: RepeatPlan, next: RepeatPlan | undefined): PourExperimentDirection | undefined {
  if (!next || source.method !== 'v60' || next.method !== 'v60') return
  return (['more', 'fewer'] as const).find(direction => {
    const proposal = proposeV60PourExperiment(source, direction)
    return proposal.kind === 'experiment' && stableJson(proposal.plan) === stableJson({ ...next, title: source.title })
  })
}

// A local link identifies the source, but an edited recipe may no longer be
// a one-variable trial. Compare only repeatable plan fields, never outcomes.
export function unfinishedTrials(source: BrewLog, recipes: Recipe[], history: BrewLog[], grinder?: Grind['grinder']) {
  const plan = repeatPlanFromLog(source)
  if (!plan) return []
  const pending: Recipe[] = []
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const { id } of recipes) {
    if (seen.has(id)) duplicates.add(id)
    seen.add(id)
  }
  const completed = new Set(history.map(row => row.recipeId))
  const identity = sourceIdentity(source)
  for (const recipe of recipes) {
    if (!recipe.id || duplicates.has(recipe.id) || completed.has(recipe.id) ||
        recipe.method !== plan.method || recipe.beanId !== plan.beanId) continue
    try {
      if (localStorage.getItem(sourceKey(recipe.id)) !== identity) continue
    } catch { return [] }
    const next = repeatPlanFromLog(recipe)
    if (!next) continue
    if (source.method === 'hario-switch') {
      const field = switchTrialField(plan, next)
      if (!field || (field === 'grind' && !canAdjustGrind(plan, grinder))) continue
      pending.push(recipe)
      continue
    }
    if (source.method === 'v60' && stableJson(next.steps) !== stableJson(plan.steps)) {
      // A pour trial never carries the water-experiment marker (BrewTimer
      // would copy it into the saved cup). Also compare the raw retained
      // plan fields: the repeat projection deliberately strips future data.
      const lossless = (raw: Recipe | BrewLog, projected: RepeatPlan) =>
        (['steps', 'grind', 'waterPlan'] as const).every(key =>
          stableJson(raw[key]) === stableJson(projected[key]))
      if (recipe.waterTrialTarget === undefined &&
          analyzeBrewEvidence(source).plan?.source === 'recipe-snapshot' &&
          lossless(source, plan) && lossless(recipe, next) && pourTrialDirection(plan, next)) {
        pending.push(recipe)
      }
      continue
    }
    const target = waterSnapshot(recipe.waterTrialTarget)
    if (target) {
      if (!validChange(plan, 'waterPlan', target, grinder, source.waterSnapshot) ||
          !sameWaterRecord(target, recipe.waterPlan) ||
          JSON.stringify({ ...next, title: plan.title, waterPlan: plan.waterPlan }) !== JSON.stringify(plan)) continue
      pending.push(recipe)
      continue
    }
    const field = next.doseG !== plan.doseG ? 'doseG' : next.tempC !== plan.tempC ? 'tempC' : 'grind'
    const value = field === 'grind' ? next.grind?.setting : next[field]
    if (value === undefined || !validChange(plan, field, value, grinder, undefined, field === 'grind' && needsManualMoccamasterGrinder(plan))) continue
    // Restore only the setting, so a change of grinder or grind size also rejects the trial.
    const restored = field === 'grind'
      ? { ...next, grind: { ...next.grind, setting: plan.grind?.setting } }
      : { ...next, [field]: plan[field] }
    if (JSON.stringify({ ...restored, title: plan.title }) !== JSON.stringify(plan)) continue
    pending.push(recipe)
    if (source.method !== 'v60') break
  }
  return pending
}

export const tasteImprovements = ['too-strong', 'too-weak', 'sour', 'bitter', 'astringent', 'low-sweetness'] as const
export type TasteImprove = typeof tasteImprovements[number]
export type TasteClarify = 'sharp' | 'soft' | 'harsh' | 'dry'
export type TasteFlow = 'slow' | 'normal' | 'fast' | 'timer-left-running' | 'unknown'

export interface TasteAnswers {
  liked: string[]
  // An explicit, local answer about the flow, not a sensor measurement.
  flow?: TasteFlow
  improve?: TasteImprove
  clarify?: TasteClarify
}

/** A recorded taste seeds a clarification, it is not asked again. */
export function improveFromTaste(taste: BrewLog['taste']): TasteImprove | undefined {
  if (taste === 'sour') return 'sour'
  if (taste === 'bitter') return 'bitter'
  if (taste === 'weak') return 'too-weak'
}

export type TasteProposal =
  | {
      kind: 'trial'
      field: TrialField
      value: number
      title: string
      was: string
      next: string
      unchanged: string[]
      compare: string
      why: string
      capacity?: string
    }
  | { kind: 'question'; question: string; options: { value: TasteClarify; label: string }[] }
  | { kind: 'manual-grind'; field: 'grind'; title: string; was: string; next: string; unchanged: string[]; compare: string; why: string; actionLabel?: string; confirmSameGrinder?: boolean }
  | { kind: 'none'; title: string; reason: string; needsGrinder?: boolean; repeatTiming?: boolean }

/** A sensory comparison in a finished portion, independent of the next-brew
 * proposal. No plan, dose, extraction or measurement is modified. */
export type InCupTasteProposal =
  | { kind: 'confirm-intensity' }
  | { kind: 'confirm-cup' }
  | { kind: 'in-cup'; beverageG: number; addedWaterG: number; compare: string }

export function proposeInCupTasteTrial(answers: TasteAnswers, explicitlyIntense?: boolean,
  cupAvailable?: boolean, method?: string): InCupTasteProposal | undefined {
  // Moccamaster: a voluntary A/B of the finished cup tests concentration,
  // not extraction. Liked strength is a constraint, not permission to dilute.
  if (method === 'moccamaster' && answers.improve === 'astringent') {
    if (answers.liked.includes('strength')) return
    if (cupAvailable !== true) return { kind: 'confirm-cup' }
    return { kind: 'in-cup', beverageG: 100, addedWaterG: 15, compare: answers.liked.length ? 'сухость, крепость и понравившиеся свойства' : 'сухость и крепость' }
  }
  if (answers.improve !== 'too-strong') {
    const canClarify = (answers.improve === 'sour' && answers.clarify === 'sharp') ||
      answers.improve === 'low-sweetness' || (answers.improve === 'bitter' && answers.clarify !== 'dry')
    if (!canClarify) return
    if (explicitlyIntense !== true) return { kind: 'confirm-intensity' }
  }
  if (cupAvailable !== true) return { kind: 'confirm-cup' }
  const compare = answers.improve === 'sour' ? 'кислотность и крепость'
    : answers.improve === 'low-sweetness' ? 'сладость и крепость'
      : answers.improve === 'bitter' ? 'горечь и крепость' : 'вкус и крепость'
  return { kind: 'in-cup', beverageG: 100, addedWaterG: 5, compare }
}

const round1 = (value: number) => Math.round(value * 10) / 10

export type TasteTiming = { kind: 'unknown' } | { kind: 'ordinary' | 'overrun' | 'early'; planS: number; timerS: number }

/** A conservative product guard for a major recorded timer deviation; not an
 * extraction target or contact measurement. Use the same lossless saved-plan
 * and timer evidence guard as the visible analysis. */
export function assessTasteTiming(log: BrewLog, plan: RepeatPlan, evidence = analyzeBrewEvidence(log).timer): TasteTiming {
  const { recordedS, deviationS } = evidence
  if (recordedS === null || deviationS === null || recordedS <= 0 ||
      stableJson(repeatPlanFromLog(log)?.steps) !== stableJson(plan.steps)) return { kind: 'unknown' }
  const planS = recordedS - deviationS
  if (planS <= 0 || !Number.isFinite(planS)) return { kind: 'unknown' }
  const boundary = Math.max(60, planS * 0.5)
  return { kind: deviationS >= boundary ? 'overrun' : deviationS <= -boundary ? 'early' : 'ordinary', planS, timerS: recordedS }
}

// Optional operator report for a delayed Switch brew. This is transient
// guidance context, not valve telemetry or a persisted observation.
export const switchDelayChoices = [
  ['hold','Дольше держал клапан закрытым'], ['drain','Медленный слив после открытия'],
  ['both','Оба этапа'], ['unknown','Не могу определить'], ['timer','Таймер остался включён'],
] as const
export type SwitchDelayPhase = typeof switchDelayChoices[number][0]

export function proposeSwitchTimingRepeat(plan: RepeatPlan, timing: TasteTiming, goal: TasteImprove | undefined,
  phase?: SwitchDelayPhase): TasteProposal | undefined {
  if (plan.method !== 'hario-switch' || timing.kind !== 'overrun' || !goal) return
  const context = phase === 'hold' ? 'Ты отметил более долгую выдержку при закрытом клапане.'
    : phase === 'drain' ? 'Ты отметил медленный слив после открытия клапана.'
    : phase === 'both' ? 'Ты отметил задержку обоих этапов.'
    : phase === 'timer' ? 'Ты отметил, что таймер оставался включён. Фактическое время не подтверждено.'
    : 'Какой этап затянулся, пока неизвестно.'
  return { kind:'none', title:'Сначала повтори исходный план', repeatTiming:true,
    reason:context + ' По таймеру нельзя измерить время каждого этапа. Повтори план без изменений; фактическую воду выбери заново. Отметь открытие клапана и готовность напитка.' }
}

// A positive raw legacy duration is not a trusted timer. Only use its major
// discrepancy with the independently proven saved plan to withhold advice.
export type UnconfirmedMoccamasterDuration = { rawS:number; planS:number }
export function unconfirmedMoccamasterDuration(log:BrewLog,plan:RepeatPlan,evidence=analyzeBrewEvidence(log)):UnconfirmedMoccamasterDuration|undefined {
  const planS=evidence.plan?.durationS
  if(log.method!=='moccamaster'||plan.method!=='moccamaster'||evidence.plan?.source!=='recipe-snapshot'||evidence.timer.recordedS!==null||
    typeof planS!=='number'||!Number.isFinite(planS)||planS<=0||!Number.isFinite(log.durationS)||log.durationS<=0||
    stableJson(repeatPlanFromLog(log)?.steps)!==stableJson(plan.steps)||log.durationS-planS<Math.max(60,planS*.5))return undefined
  return {rawS:log.durationS,planS}
}

// A voluntary report, not measurements of machine feed or drawdown.
export const moccamasterDelayChoices = [
  ['feed','Кофеварка дольше подавала воду'], ['drain','Вода медленно стекала после подачи'],
  ['both','Оба этапа'], ['unknown','Не могу определить'], ['timer','Таймер остался включён'],
] as const
export type MoccamasterDelayPhase = typeof moccamasterDelayChoices[number][0]

export function proposeMoccamasterTimingRepeat(plan:RepeatPlan,timing:TasteTiming,goal:TasteImprove|undefined,
  flow:TasteFlow|undefined,phase?:MoccamasterDelayPhase,unconfirmed?:UnconfirmedMoccamasterDuration):TasteProposal|undefined {
  if(plan.method!=='moccamaster'||!goal)return undefined
  const repeat=(reason:string):TasteProposal=>({kind:'none',title:'Сначала повтори исходный план',repeatTiming:true,reason})
  if(unconfirmed&&timing.kind==='unknown')return repeat('Повтори план без изменений; фактическую воду выбери заново. Отметь готовность напитка.')
  if(timing.kind!=='overrun'||(flow!=='slow'&&flow!=='fast'))return undefined
  if(flow==='fast')return repeat('Ты отметил более быстрый цикл, а таймер вышел за план. Причина неизвестна. Повтори план без изменений; фактическую воду выбери заново.')
  const context = phase==='feed'?'Ты отметил более долгую подачу воды.'
    : phase==='drain'?'Ты отметил медленный слив после подачи.'
    : phase==='both'?'Ты отметил задержку обоих этапов.'
    : phase==='timer'?'Ты отметил, что таймер оставался включён. Фактическое время не подтверждено.'
    : 'Какой этап затянулся, пока неизвестно.'
  return repeat(context+' По таймеру нельзя измерить этапы. Повтори план без изменений; фактическую воду выбери заново. Отметь конец подачи и готовность напитка.')
}

// More body is not necessarily more perceived intensity. These methods
// require an explicit preference before the existing stronger trial.
export const bodyStrengthQuestion='Крепость нравится. Хочешь более плотное ощущение во рту при той же крепости или более насыщенный напиток?'
export const bodyStrengthChoices=[['same','Плотнее, та же крепость'],['more','Насыщеннее'],['unknown','Не уверен']] as const
export type BodyStrengthChoice=typeof bodyStrengthChoices[number][0]
export function hasBodyStrengthConflict(plan:RepeatPlan,answers:TasteAnswers):boolean {
  return (plan.method==='v60'||plan.method==='hario-switch'||plan.method==='moccamaster')&&answers.improve==='too-weak'&&answers.liked.includes('strength')
}
export type BodyStrengthGate={kind:'ask'|'wait'|'allow'|'timing'}|{kind:'control';reason:string}
export function assessBodyStrengthGate(plan:RepeatPlan,answers:TasteAnswers,timing:TasteTiming,choice:BodyStrengthChoice|undefined,
  context:{planVerified:boolean;observationAvailable:boolean;savedDisagreement:boolean;methodTimingPriority?:boolean}):BodyStrengthGate|undefined {
  if(!hasBodyStrengthConflict(plan,answers))return undefined
  // Do not supersede established timing and flow guards. The generic early
  // repeat is V60-only; other methods with an early timer need safe control.
  if(context.methodTimingPriority||timing.kind==='overrun'||answers.flow==='timer-left-running'||(plan.method==='v60'&&timing.kind==='early'))return {kind:'timing'}
  if(context.savedDisagreement||!context.observationAvailable)return {kind:'control',reason:'Сохранённые ответы требуют проверки. Повтори исходный план или настрой пробу вручную.'}
  if(timing.kind!=='ordinary'||!context.planVerified||(answers.flow!==undefined&&answers.flow!=='normal'))
    return {kind:'control',reason:'Сопоставимое выполнение не подтверждено. Повтори исходный план или настрой пробу вручную.'}
  // Switch/Moccamaster have no ordinary-flow questionnaire. Missing report
  // is not a measured normal flow and does not become an asserted fact.
  if(plan.method==='v60'&&answers.flow===undefined)return {kind:'wait'}
  if(choice===undefined)return {kind:'ask'}
  if(choice==='more')return {kind:'allow'}
  return {kind:'control',reason:choice==='same'
    ?'Не могу гарантировать более плотное тело при той же крепости. Повтори исходный план для сравнения или настрой вручную.'
    :'Не буду менять крепость без выбора. Повтори исходный план или настрой вручную.'}
}

/** A sensory report conflicting with the directional fast-flow hypothesis. */
export function hasSlowSharpAcidity(plan:RepeatPlan,answers:TasteAnswers):boolean {
  return plan.method==='v60'&&answers.flow==='slow'&&answers.improve==='sour'&&answers.clarify==='sharp'
}

/** Fast reported drawdown with bitterness does not support a slow-flow grind correction. */
export function hasFastBitterFlow(plan:RepeatPlan,answers:TasteAnswers):boolean {
  return plan.method==='v60'&&answers.flow==='fast'&&answers.improve==='bitter'
}

/**
 * One next cup from a short taste request. It only uses fields the existing
 * trial rules accept and never turns a single taste word into a diagnosis.
 */
export function proposeTasteTrial(plan: RepeatPlan, answers: TasteAnswers,
  grinder?: Grind['grinder'], timing?: TasteTiming): TasteProposal {
  const facts = `Кофе ${plan.doseG} г · вода ${plan.waterG} г`
  const trial = (field: TrialField, value: number, title: string, why: string): TasteProposal => {
    if (!validChange(plan, field, value, grinder)) return {
      kind: 'none', title: 'Не могу предложить числовой шаг',
      reason: 'План или текущие настройки не позволяют изменить это безопасно. Выбери другую переменную или настрой вручную.',
    }
    const next = makeTrial(plan, value, 'preview', 0, field, grinder)
    if (!next) return { kind: 'none', title: 'Не могу предложить числовой шаг', reason: 'Проверка выполнимости не прошла.' }
    let note: string | undefined
    if (plan.method === 'hario-switch' && field === 'waterG') {
      const before = largestClosedPour(plan)
      const after = largestClosedPour(next)
      const bothKnown = before !== undefined && after !== undefined
      if (next.waterG > plan.waterG && (!bothKnown || after > before)) {
        // More water does not fit for sure; less coffee at the same water adds nothing to the funnel.
        const dose = round1(plan.doseG * 0.95)
        if (validChange(plan, 'doseOnlyG', dose)) return trial('doseOnlyG', dose, title,
          'Залив увеличивать не предлагаю, поэтому меняем только кофе: вода, шаги и клапан те же. Помол по плану не меняется; фактические клики этим не подтверждены. Крепость может снизиться; вкус, тело и экстракция не гарантированы.')
        return {
          kind: 'none', title: 'Не предлагаю увеличивать залив',
          reason: (bothKnown ? `Закрытый залив: ${before} → ${after} г. ` : '') +
            'Вместимость воронки не подтверждена.',
        }
      }
      const targets = next.steps.map((step, i) => `${plan.steps[i].pourTo} → ${step.pourTo} г`).join(' · ')
      note = `Вода по шагам (накопительно): ${targets}.`
      if (bothKnown && before !== after) note += ` Закрытый залив: ${before} → ${after} г (максимум за одно закрытие).`
    }
    return {
      kind: 'trial', field, value, title,
      was: facts,
      next: `Кофе ${next.doseG} г · вода ${next.waterG} г${next.tempC !== plan.tempC ? ` · ${plan.tempC} → ${next.tempC} °C` : ''}`,
      unchanged: field === 'tempC'
        ? [`доза ${plan.doseG} г`, `вода ${plan.waterG} г`, 'помол', 'шаги пролива']
        : field === 'waterG'
          ? [`доза ${plan.doseG} г`, plan.tempC > 0 ? `температура ${plan.tempC} °C` : 'температура не указана', 'помол', 'время шагов и клапан']
          : [`вода ${plan.waterG} г`, ...(field === 'doseOnlyG' ? ['шаги и клапан'] : []), plan.tempC > 0 ? `температура ${plan.tempC} °C` : 'температура не указана', field === 'doseOnlyG' ? 'помол по плану не меняется' : 'помол', ...(field === 'doseOnlyG' ? [] : ['шаги пролива'])],
      compare: plan.method === 'moccamaster' && answers.improve === 'too-strong' && answers.liked.includes('aroma')
        ? 'Сравни вкус и крепость с исходной чашкой. Сохранился ли аромат?'
        : answers.improve === 'too-weak'
          ? 'Сравни насыщенность и тело с исходной чашкой; другие параметры не меняй.'
          : field === 'waterG'
            ? 'Сравни крепость и вкус с исходной чашкой; помол и температуру не меняй.'
            : 'Сравни вкус и крепость с исходной чашкой; другие параметры не меняй.',
      why, ...(note ? { capacity: note } : {}),
    }
  }

  if (!answers.improve) return {
    kind: 'none', title: 'Сначала выбери, что улучшить',
    reason: 'Ответ необязателен для сохранения чашки, но без него я не придумываю цифры.',
  }
  // Only an explicit observation can support a directional V60 flow experiment.
  // The timer is not an observation of the water path or contact time.
  const slower = answers.flow === 'slow'
  const faster = answers.flow === 'fast'
  const v60 = plan.method === 'v60'
  // An early stop cannot establish the actual brew duration. Even a reported
  // quick drawdown does not establish that the saved plan was fully executed.
  // Repeat the unchanged baseline before changing another variable.
  if (v60 && timing?.kind === 'early') return {
    kind: 'none', title: 'Сначала повтори исходный план', repeatTiming: true,
    reason: 'Таймер значительно раньше плана. По нему нельзя определить, когда напиток был готов и сколько длился контакт. Повтори план без изменения дозы, объёма воды, температуры и помола; фактическую воду выбери заново. Отметь фактическое завершение.',
  }
  if (hasSlowSharpAcidity(plan,answers)) return {
    kind:'none', title:'Контрольная проба без изменений', repeatTiming:true,
    reason:'Ты отметил медленный слив и резкую кислотность. Причина по этим признакам не ясна. Повтори исходный план; фактическую воду выбери заново. Сравни кислотность и слив.',
  }
  const confirmedCoarser = v60 && slower && (answers.improve === 'bitter' || answers.improve === 'astringent')
  const finer = v60 && faster && answers.improve === 'sour' && answers.clarify === 'sharp'
  if (confirmedCoarser || finer) {
    if (!plan.grind?.setting?.trim()) return {
      kind: 'none', title: 'Сначала нужна исходная настройка помола',
      reason: 'Ты описал фактический слив, но исходная настройка той же кофемолки не подтверждена. Не переношу число на чужую шкалу. Запиши исходную настройку, прежде чем менять помол.',
    }
    if (!canAdjustGrind(plan, grinder)) return {
      kind: 'none', title: 'Настройка записана, но совпадение кофемолок не подтверждено',
      reason: 'Не переношу число на чужую шкалу. Для контрольной чашки укажи настройку текущей кофемолки. Сравни вкус и слив.',
      needsGrinder: !!grinder,
    }
    const direction = finer ? 'мельче' : 'крупнее'
    return {
      kind: 'manual-grind', field: 'grind', title: 'Попробуй помол чуть ' + direction, was: plan.grind.setting,
      next: 'На той же кофемолке настрой чуть ' + direction + '. Введи новое значение по её шкале.',
      actionLabel: 'Заварить пробу · помол ' + direction,
      unchanged: [`доза ${plan.doseG} г`, `вода ${plan.waterG} г`, plan.tempC > 0 ? `температура ${plan.tempC} °C` : 'температура не указана', 'вода и план проливов'],
      compare: finer ? 'Сравни кислотность, сладость и реальный слив.' : 'Сравни горечь, сухость и реальный слив.',
      why: finer ? 'Ты отметил быстрый слив и резкую кислотность. Чуть более мелкий помол — гипотеза, не диагноз.'
        : 'Ты отметил медленный слив и горечь или сухость. Чуть более крупный помол — гипотеза, не диагноз.',
    }
  }
  if (timing?.kind === 'overrun' || answers.flow === 'timer-left-running' || timing?.kind === 'unknown' && (slower || faster)) {
    if (v60 && faster && answers.improve === 'sour' && !answers.clarify) return {
      kind: 'question', question: 'Кислота резкая, как лимон, или мягкая, как ягоды?',
      options: [{ value: 'sharp', label: 'Резкая' }, { value: 'soft', label: 'Мягкая' }],
    }
    if (slower || faster) return {
      kind: 'none', title: 'Сначала уточни, что изменилось во вкусе',
      reason: v60
        ? 'Крепость, горечь, сухость и кислотность — разные ощущения. Выбери точную цель: медленный слив с горечью или сухостью и быстрый слив с резкой кислотностью требуют разных проб. Без этой связи не меняю дозу автоматически.'
        : 'Ты отметил отличие фактического процесса. У этого метода время таймера не отделяет этапы приготовления. Уточни, какой этап длился иначе, и не меняй несколько параметров одновременно.',
    }
    return {
      kind: 'none', title: 'Сначала повтори исходный план', repeatTiming: true,
      reason: answers.flow === 'timer-left-running'
        ? 'Таймер оставался включён после готовности: фактическое время не подтверждено. Повтори план без изменения дозы, объёма воды, температуры и помола; фактическую воду выбери заново. Останови таймер, когда напиток будет готов.'
        : 'Таймер сильно вышел за план. Пока неизвестно, изменился сам процесс или только время записи. Повтори план без изменения дозы, объёма воды, температуры и помола; фактическую воду выбери заново. Отметь фактическое завершение.',
    }
  }
  if (hasFastBitterFlow(plan,answers)) {
    const compare = 'Сравни горечь, слив' + (answers.liked.includes('fruit') ? ' и фруктовость' : '') + '.'
    const context = 'Ты отметил быстрый слив и горечь. Причина горечи не ясна. '
    if (!canAdjustGrind(plan,grinder)) return {
      kind:'none', title:'Сначала нужна новая базовая чашка', needsGrinder:!!grinder,
      reason:context+'Исходная настройка той же кофемолки не подтверждена. Не переношу старое число. Укажи текущую настройку и фактическую воду для контрольной чашки. '+compare,
    }
    return {
      kind:'none', title:'Контрольная проба без изменений', repeatTiming:true,
      reason:context+'Повтори исходный план без изменения параметров; фактическую воду выбери заново. '+compare,
    }
  }
  // A small explicit temperature experiment is a hypothesis, not a diagnosis
  // from taste or TDS. A verified ordinary timer plus reported normal flow
  // avoids proposing it while a major timing discrepancy is unresolved.
  const sharpAcid = answers.improve === 'sour' && answers.clarify === 'sharp'
  if (v60 && timing?.kind === 'ordinary' && answers.flow === 'normal' && plan.tempC > 0 && plan.tempC <= 100 &&
      (answers.improve === 'bitter' || answers.improve === 'astringent' || sharpAcid)) {
    const next = plan.tempC + (sharpAcid ? 1 : -1)
    if (validChange(plan, 'tempC', next, grinder)) return trial('tempC', next,
      sharpAcid ? 'Попробуй воду чуть горячее' : 'Попробуй воду чуть прохладнее',
      sharpAcid ? 'Ты отметил резкую кислотность и равномерный слив. +1 °C по плану — пробная гипотеза; сравни кислотность и сладость, не меняя остальное.'
        : 'Ты отметил горечь или сухость и равномерный слив. −1 °C по плану — пробная гипотеза; сравни горечь, сухость и сладость, не меняя остальное.')
  }
  const likedFlavor = answers.liked.includes('flavor')
  if (answers.improve === 'too-strong') {
    if (plan.method === 'hario-switch') {
      const value = Math.round(plan.waterG * 1.05)
      return trial('waterG', value, 'Проверить менее крепкую чашку',
        `Крепко — это про интенсивность, не обязательно про недоэкстракцию. Проверим, изменится ли насыщенность при увеличении воды без изменения дозы${likedFlavor ? '; сравним, сохранился ли вкус, который понравился' : ''}.`)
    }
    const value = round1(plan.doseG * 0.95)
    return trial('doseG', value, 'Проверить менее крепкую чашку',
      `Крепко — это про интенсивность, не обязательно про недоэкстракцию. Проверим, изменится ли насыщенность при меньшей дозе и той же воде${likedFlavor ? '; сравним, сохранился ли вкус, который понравился' : ''}.`)
  }
  if (answers.improve === 'too-weak') {
    if (plan.method === 'hario-switch') {
      const value = Math.round(plan.waterG * 0.95)
      return trial('waterG', value, 'Проверить более насыщенную чашку',
        'Меньше воды при той же дозе — гипотеза о большей концентрации. Плотность тела оцени по вкусу; это не гарантия и не диагноз экстракции.')
    }
    const value = round1(plan.doseG * 1.05)
    return trial('doseG', value, 'Проверить более насыщенную чашку',
      'Больше кофе при той же воде — гипотеза о большей концентрации. Плотность тела оцени по вкусу; это не гарантия и не диагноз экстракции.')
  }
  if (answers.improve === 'sour' && !answers.clarify) return {
    kind: 'question', question: 'Кислота резкая, как лимон, или мягкая, как ягоды?',
    options: [{ value: 'sharp', label: 'Резкая' }, { value: 'soft', label: 'Мягкая' }],
  }
  // Total brew time cannot distinguish immersion from drawdown. Ask the brewer
  // to check the flow instead of inferring it from a timer or a taste label.
  const flow = plan.method === 'hario-switch'
    ? 'Оцени слив после открытия клапана при той же выдержке. '
    : ''
  const filter = plan.method === 'v60' || plan.method === 'hario-switch'
  const coarser = flow + 'Если слив был медленным и фильтр забивался, попробуй чуть крупнее. Измени только помол. Это гипотеза.'
  if (plan.method === 'moccamaster' &&
      (answers.improve === 'bitter' || answers.improve === 'astringent' ||
       (answers.improve === 'sour' && answers.clarify === 'sharp'))) {
    const finer = answers.improve === 'sour'
    const confirmSameGrinder = needsManualMoccamasterGrinder(plan)
    if (!plan.grind?.setting?.trim() || (!confirmSameGrinder && !canAdjustGrind(plan, grinder))) {
      return { kind: 'none', title: 'Сначала нужна исходная настройка помола',
        reason: 'Запиши настройку той же кофемолки в исходной чашке. Не переношу число на чужую шкалу.', needsGrinder: true }
    }
    const direction = finer ? 'мельче' : 'крупнее'
    return { kind: 'manual-grind', field: 'grind',
      title: 'Попробуй помол чуть ' + direction, was: plan.grind.setting,
      next: 'На своей кофемолке настрой чуть ' + direction + '. Введи новое значение по её шкале.',
      actionLabel: 'Заварить пробу · помол ' + direction, confirmSameGrinder,
      unchanged: [`доза ${plan.doseG} г`, `вода ${plan.waterG} г`, 'температура', 'цикл кофеварки'],
      compare: finer ? 'Сравни кислотность и сладость двух чашек.' : 'Сравни горечь, сухость и сладость двух чашек.',
      why: finer ? 'Резкая кислота может быть признаком недостаточной экстракции. Проверь одной пробой, не меняя остальное.'
        : 'Горечь или сухость могут усиливаться при слишком мелком помоле, но также зависят от крепости и зерна. Это обратимая проба, не диагноз.' }
  }
  // Astringency is a tactile sensation, not a kind of bitterness. Legacy
  // answers from the old guided question still lead to this separate hypothesis.
  if (answers.improve === 'astringent' || (answers.improve === 'bitter' && answers.clarify === 'dry')) {
    if (!plan.grind?.setting?.trim() || !canAdjustGrind(plan, grinder)) return {
      kind: 'none', title: 'Сначала нужна новая базовая чашка',
      reason: 'Проверить более крупный помол можно, когда известна исходная настройка той же кофемолки. Старое число не переношу на другую шкалу.',
      needsGrinder: true,
    }
    return {
      kind: 'manual-grind', field: 'grind', title: 'Проверить чуть более крупный помол',
      was: plan.grind.setting, next: coarser,
      unchanged: [`доза ${plan.doseG} г`, `вода ${plan.waterG} г`,
        plan.tempC > 0 ? `температура ${plan.tempC} °C` : 'температура не указана', 'плановая вода', 'шаги пролива и клапан'],
      compare: 'Сравни, меньше ли вяжет, сохранились ли сладость и фруктовость. Та же вода, похожая температура напитка.',
      why: 'Сухость не доказывает переэкстракцию. Более крупный помол — гипотеза, не гарантия. Укажи число по своей шкале.',
    }
  }
  if (answers.improve === 'low-sweetness') return {
    kind: 'none', title: 'Проверить сладость при остывании',
    reason: `Сравни сладость тёплой и остывшей чашки${(v60 || plan.method === 'hario-switch' || plan.method === 'moccamaster') && answers.liked.includes('aroma') ? ' и отметь, по-прежнему ли тебе нравится аромат' : ''}${plan.method === 'moccamaster' && answers.liked.includes('strength') ? '; отметь, сохранилась ли крепость' : ''}. Недостаток сладости не означает, что кофе слабый. Если хочется новой пробы, измени только один параметр вручную.`,
  }
  if (answers.improve === 'sour') {
    return { kind: 'none', title: 'Числовой совет по кислоте не даю',
      reason: answers.clarify === 'soft'
        ? 'Мягкая кислота часто относится к сорту и обработке. Не меняй параметры вслепую; сравни две чашки или настрой вручную.'
        : answers.clarify === 'sharp' && filter
          ? flow + 'Если вода прошла быстро и равномерно, попробуй чуть мельче. Измени только помол. Это гипотеза.'
          : 'Кислотность сама по себе не доказывает недоэкстракцию.' }
  }
  if (answers.improve === 'bitter') {
    return { kind: 'none', title: 'Числовой совет по горечи не даю',
      reason: filter ? coarser : 'Горечь сама по себе не доказывает переэкстракцию.' }
  }
  return { kind: 'none', title: 'Уточни запрос', reason: 'Не хватает данных для одного безопасного шага.' }
}
