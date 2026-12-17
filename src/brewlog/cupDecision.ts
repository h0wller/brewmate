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

export function doseTrial(plan: RepeatPlan, doseG: number, id: string, createdAt: number): Recipe | undefined {
  if (!Number.isFinite(doseG) || doseG <= 0 || doseG === plan.doseG) return
  const name = plan.title.replace(/^Повтор · /, '').replace(/^Стартовый V60 · 15 г$/, 'Стартовый V60')
  return { ...plan, id, createdAt, title: 'Проба · ' + name, doseG }
}

export function linkSource(recipeId: string, log: BrewLog) {
  try {
    const key = sourceKey(recipeId)
    if (localStorage.getItem(key) !== null) return false
    const identity = JSON.stringify([log.id, log.createdAt])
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
    const matches = history.filter(row => row.id !== log.id && JSON.stringify([row.id, row.createdAt]) === raw)
    return matches.length === 1 ? matches[0] : undefined
  } catch { return }
}

// A local link identifies the source, but an edited recipe may no longer be
// a one-variable trial. Compare only repeatable plan fields, never outcomes.
export function unfinishedTrial(source: BrewLog, recipes: Recipe[], history: BrewLog[]) {
  const plan = repeatPlanFromLog(source)
  if (!plan) return
  const completed = new Set(history.map(row => row.recipeId))
  const identity = JSON.stringify([source.id, source.createdAt])
  for (const recipe of recipes) {
    if (!recipe.id || completed.has(recipe.id) || recipe.doseG === plan.doseG ||
        recipe.method !== plan.method || recipe.beanId !== plan.beanId) continue
    const next = repeatPlanFromLog(recipe)
    if (!next || JSON.stringify({ ...next, title: plan.title, doseG: plan.doseG }) !== JSON.stringify(plan)) continue
    try {
      if (localStorage.getItem(sourceKey(recipe.id)) === identity &&
          recipes.filter(item => item.id === recipe.id).length === 1) return recipe
    } catch { return }
  }
}
