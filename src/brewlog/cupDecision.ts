import type { BrewLog, Recipe } from '../types'
import { repeatPlanFromLog, type RepeatPlan } from './repeatPlan'

export const decisions = ['Не повторять', 'Доработать', 'Повторить'] as const
export type Decision = typeof decisions[number]

// Keep personal intent out of BrewLog, ratings, sensory evidence and sync.
const decisionKey = (log: BrewLog) => 'brewmate.decision.v1.' + JSON.stringify([log.id, log.createdAt])
const sourceKey = (recipeId: string) => 'brewmate.trial-source.v1.' + recipeId

export function readDecision(log: BrewLog): Decision | null | undefined {
  try {
    const raw = localStorage.getItem(decisionKey(log))
    return raw === null ? null : decisions.find(option => option === raw)
  } catch { return undefined }
}

export function saveDecision(log: BrewLog, previous: Decision | null, next: Decision | null) {
  if (readDecision(log) !== previous) return false
  try {
    if (next === null) localStorage.removeItem(decisionKey(log))
    else localStorage.setItem(decisionKey(log), next)
    return readDecision(log) === next
  } catch { return false }
}

export type TrialField = 'doseG' | 'tempC'

export function validChange(plan: RepeatPlan, field: TrialField, value: number) {
  return Number.isFinite(value) && value > 0 && value !== plan[field] &&
    (field === 'doseG' || (plan.method === 'v60' && value <= 100))
}

export function makeTrial(plan: RepeatPlan, value: number, id: string, createdAt: number, field: TrialField): Recipe | undefined {
  if (!validChange(plan, field, value)) return
  const name = plan.title.replace(/^Повтор · /, '').replace(/^Стартовый V60 · 15 г$/, 'Стартовый V60')
  return { ...plan, id, createdAt, title: 'Проба · ' + name, [field]: value }
}

function sourceIdentity(log: BrewLog, kind: 'trial' | 'repeat' = 'trial') {
  // Keep the original two-part trial identity for existing unfinished trials.
  return JSON.stringify(kind === 'repeat' ? [log.id, log.createdAt, kind] : [log.id, log.createdAt])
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

export function trialSource(log: BrewLog, history: BrewLog[]) {
  if (!log.recipeId) return
  try {
    const raw = localStorage.getItem(sourceKey(log.recipeId))
    if (!raw) return
    const matches = history.filter(row => row.id !== log.id && (
      sourceIdentity(row) === raw || sourceIdentity(row, 'repeat') === raw
    ))
    return matches.length === 1 ? matches[0] : undefined
  } catch { return }
}

// A local link identifies the source, but an edited recipe may no longer be
// a one-variable trial. Compare only repeatable plan fields, never outcomes.
export function unfinishedTrials(source: BrewLog, recipes: Recipe[], history: BrewLog[]) {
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
    const next = repeatPlanFromLog(recipe)
    if (!next) continue
    const field = next.doseG !== plan.doseG ? 'doseG' : 'tempC'
    if (!validChange(plan, field, next[field]) ||
        JSON.stringify({ ...next, title: plan.title, [field]: plan[field] }) !== JSON.stringify(plan)) continue
    try {
      if (localStorage.getItem(sourceKey(recipe.id)) === identity) {
        pending.push(recipe)
        if (source.method !== 'v60') break
      }
    } catch { return [] }
  }
  return pending
}
