import { fromDose, scaleSteps } from '../recipeScale'
import { sameGrinderProfile } from '../grinders/grind'
import type { BrewLog, Grind, Recipe } from '../types'
import { repeatPlanFromLog, type RepeatPlan } from './repeatPlan'
import { waterSnapshot, type WaterSnapshot } from '../water/profiles'
import { sameWaterRecord } from './waterTrial'

export const decisions = ['Не повторять', 'Доработать', 'Повторить'] as const
export type Decision = typeof decisions[number]

// Keep personal intent out of BrewLog, ratings, sensory evidence and sync.
export const decisionKey = (log: BrewLog) => 'brewmate.decision.v1.' + JSON.stringify([log.id, log.createdAt])
export const sourceKey = (recipeId: string) => 'brewmate.trial-source.v1.' + recipeId
/* Явное снятие хранится в том же ключе отдельным значением: одна запись, без отдельного маркера. */
export const DECISION_CLEARED_VALUE = '__brewmate_cleared__'

export function readDecision(log: BrewLog): Decision | null | undefined {
  try {
    const raw = localStorage.getItem(decisionKey(log))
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

export type TrialField = 'doseG' | 'waterG' | 'tempC' | 'grind' | 'waterPlan'
type TrialValue = number | string | WaterSnapshot | undefined

export function canAdjustGrind(plan: RepeatPlan, grinder?: Grind['grinder']) {
  // A Switch setting can be recorded by hand without attaching today's grinder.
  if (plan.method === 'hario-switch')
    return !plan.grind?.grinder || sameGrinderProfile(plan.grind.grinder, grinder)
  return plan.method === 'v60' && !!plan.grind?.setting?.trim() &&
    sameGrinderProfile(plan.grind.grinder, grinder)
}

export function sameSetting(left: string, right: string) {
  const key = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ').replace(/(\d),(?=\d)/g, '$1.')
  return key(left) === key(right)
}

export function validChange(plan: RepeatPlan, field: TrialField, value: TrialValue,
  grinder?: Grind['grinder'], sourceWater?: WaterSnapshot) {
  if (field === 'waterPlan') return plan.method === 'v60' && !!waterSnapshot(value) && !sameWaterRecord(sourceWater, value)
  if (field === 'grind') {
    return canAdjustGrind(plan, grinder) && typeof value === 'string' && value.trim().length > 0 &&
      value.length <= 200 && !sameSetting(plan.grind?.setting ?? '', value)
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
  field: TrialField, grinder?: Grind['grinder'], sourceWater?: WaterSnapshot): Recipe | undefined {
  if (!validChange(plan, field, value, grinder, sourceWater)) return
  const name = plan.title.replace(/^Повтор · /, '').replace(/^Стартовый V60 · 15 г$/, 'Стартовый V60')
  const recipe = { ...plan, id, createdAt, title: 'Проба · ' + name }
  if (field === 'grind' && typeof value === 'string') {
    return { ...recipe, ...(plan.grind?.grinder ? { grindTrial: true } : {}), grind: { ...plan.grind, setting: value.trim() } }
  }
  if (field === 'waterPlan') {
    const target = waterSnapshot(value)
    return { ...recipe, waterPlan: target, waterTrialTarget: target }
  }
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
  const field = source.doseG !== next.doseG ? 'doseG' : source.waterG !== next.waterG ? 'waterG' : 'grind'
  const value = field === 'grind' ? next.grind?.setting : next[field]
  const expected = makeTrial(source, value, '', 0, field, next.grind?.grinder)
  if (!expected) return
  const plan = repeatPlanFromLog(expected)
  if (plan && JSON.stringify(plan) === JSON.stringify({ ...next, title: plan.title })) return field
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
  if (recipe.method === 'hario-switch') return recipe.grindTrial === true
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
export function trialSource(log: { recipeId?: string; id?: string }, history: BrewLog[] | ReadonlyMap<string, BrewLog | undefined>) {
  if (!log.recipeId) return
  try {
    const raw = localStorage.getItem(sourceKey(log.recipeId))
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
    if (value === undefined || !validChange(plan, field, value, grinder)) continue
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
