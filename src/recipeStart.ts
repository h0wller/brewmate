import type { BeanProfile, BrewLog, Recipe } from './types'
import { METHODS, methodSteps } from './beans/engine'
import { readDecision } from './brewlog/cupDecision'
import { hasUserReportedBrewLogField } from './brewlog/provenance'
import { repeatPlanFromLog } from './brewlog/repeatPlan'
import { firstBrewPlan } from './firstBrew'
import { canRepeatStoredPlan } from './storage'

export const brewingMethods = ['v60', 'hario-switch', 'french', 'aero', 'drip', 'moccamaster'] as const
export type BrewMethod = typeof brewingMethods[number]
type Settings = Pick<Recipe, 'doseG' | 'waterG' | 'tempC' | 'grind' | 'steps' | 'waterTdsBand'>

export function starter(method: BrewMethod): Settings {
  if (method === 'v60') {
    const { doseG, waterG, tempC, steps } = firstBrewPlan()
    return { doseG, waterG, tempC, steps }
  }
  const spec = METHODS[method]
  const doseG = method === 'moccamaster' ? 30 : method === 'hario-switch' ? 12 : 15
  const waterG = Math.round(spec.ratio * doseG)
  return {
    doseG, waterG, tempC: spec.temp, grind: { size: spec.size },
    steps: method === 'drip' ? [
      { duration: 30, pourTo: 0, note: 'Установи фильтр и засыпь кофе.' },
      { duration: 30, pourTo: waterG, note: 'Налей всю воду в резервуар кофеварки.' },
      { duration: 240, pourTo: waterG, note: 'Включи кофеварку и дождись окончания автоматического цикла.' },
    ] : methodSteps(method, doseG, waterG, { bloom: spec.bloom, moccamasterMode: 'standard' }),
  }
}

export function recipeSuggestion(method: BrewMethod, bean: Pick<Recipe, 'beanId' | 'beanRoastDate'>,
  recipes: readonly Recipe[], logs: readonly BrewLog[], deleted: Record<string, number>) {
  const match = (item: Recipe | BrewLog) => bean.beanId && item.beanId === bean.beanId &&
    item.beanRoastDate === bean.beanRoastDate && item.method === method &&
    !(Object.hasOwn(deleted, item.id) && deleted[item.id] >= (item.updatedAt ?? 0))
  for (const recipe of recipes) {
    if (!match(recipe) || recipe.favorite !== true) continue
    const plan = repeatPlanFromLog(recipe)
    if (plan) return { historical: true, source: 'Избранный рецепт · ' + recipe.title, plan }
  }
  for (const log of logs) {
    if (!match(log)) continue
    const decision = readDecision(log)
    if (decision !== 'Повторить' && !(decision === null && hasUserReportedBrewLogField(log, 'rating') &&
      (log.rating ?? 0) >= 4 && (log.rating ?? 0) <= 5)) continue
    const plan = repeatPlanFromLog(log)
    if (plan && canRepeatStoredPlan(log)) {
      const rating = hasUserReportedBrewLogField(log, 'rating') ? log.rating + '/5' : undefined
      const source = ['Чашка', log.title, decision, rating].filter(Boolean).join(' · ')
      return { historical: true, logId: log.id, startedAt: log.startedAt, source, plan }
    }
  }
  return { historical: false, source: 'Стартовый рецепт', plan: starter(method) }
}

export function recipeBeanLabel(recipe: Recipe, beans: readonly BeanProfile[]) {
  const linked = beans.filter(bean => bean.id === recipe.beanId)
  const name = linked.length === 1 && typeof linked[0].name === 'string' && linked[0].name.trim()
  const date = typeof recipe.beanRoastDate === 'string' && recipe.beanRoastDate
  return (name || 'Связанное зерно не найдено') + (date ? ' · ' + date : '')
}
