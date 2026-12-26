import type { BeanProfile, BrewLog, Grind, Recipe } from './types'
import { METHODS, methodSteps } from './beans/engine'
import type { LotReference } from './beans/lotReference'
import { confirmedRoasterSource } from './beans/roasterPlan'
import { readDecision } from './brewlog/cupDecision'
import { hasUserReportedBrewLogField } from './brewlog/provenance'
import { repeatPlanFromLog } from './brewlog/repeatPlan'
import { firstBrewPlan } from './firstBrew'
import { canRepeatStoredPlan } from './storage'
import { sameGrinderProfile } from './grinders/grind'

export const brewingMethods = ['v60', 'hario-switch', 'french', 'aero', 'drip', 'moccamaster'] as const
export type BrewMethod = typeof brewingMethods[number]
type Settings = Pick<Recipe, 'doseG' | 'waterG' | 'tempC' | 'grind' | 'steps' | 'waterTdsBand'>

interface RecipeSuggestionPlan {
  historical: boolean
  source: string
  plan: Settings
  kind: 'history' | 'roaster' | 'base'
  reason: string
  considered: string[]
  lot?: LotReference
}
/* A cup source always has both its ID and start time; other sources have neither. */
export type RecipeSuggestion = RecipeSuggestionPlan &
  ({ logId: string; startedAt: number } | { logId?: never; startedAt?: never })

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
  recipes: readonly Recipe[], logs: readonly BrewLog[], deleted: Record<string, number>,
  lot?: LotReference, newPlan?: { grinder?: Grind['grinder'] }): RecipeSuggestion {
  // Opening the original plan is safe. Copying its setting needs the same physical grinder.
  const canCopyGrind = (grind: Grind | undefined) => !newPlan || (!grind?.setting && !grind?.grinder) ||
    sameGrinderProfile(grind?.grinder, newPlan.grinder)
  const match = (item: Recipe | BrewLog) => bean.beanId && item.beanId === bean.beanId &&
    item.beanRoastDate === bean.beanRoastDate && item.method === method &&
    !(Object.hasOwn(deleted, item.id) && deleted[item.id] >= (item.updatedAt ?? 0))
  const considered = [
    lot ? `Лот · ${lot.lot}` : bean.beanId ? 'Партия и дата обжарки' : undefined,
    `Метод · ${METHODS[method].label}`,
  ].filter((item): item is string => item !== undefined)
  const withLot = (suggestion: RecipeSuggestion): RecipeSuggestion => lot ? { ...suggestion, lot } : suggestion
  for (const recipe of recipes) {
    if (!match(recipe) || recipe.favorite !== true) continue
    const plan = repeatPlanFromLog(recipe)
    if (plan && canCopyGrind(plan.grind)) return withLot({
      historical: true, source: 'Избранный рецепт · ' + recipe.title, plan,
      kind: 'history', reason: 'Избранный рецепт для этой партии и метода.',
      considered: [...considered, `Источник · «${recipe.title}»`],
    })
  }
  let balancedHistory: RecipeSuggestion | undefined
  for (const log of logs) {
    if (!match(log)) continue
    const decision = readDecision(log)
    if (decision !== 'Повторить' && !(decision === null && !balancedHistory && log.taste === 'balanced' &&
      hasUserReportedBrewLogField(log, 'taste') && hasUserReportedBrewLogField(log, 'rating') &&
      (log.rating ?? 0) >= 4 && (log.rating ?? 0) <= 5)) continue
    const plan = repeatPlanFromLog(log)
    if (plan && canRepeatStoredPlan(log)) {
      if (!canCopyGrind(plan.grind)) continue
      const rating = hasUserReportedBrewLogField(log, 'rating') ? log.rating + '/5' : undefined
      const source = ['Чашка', log.title, decision, rating].filter(Boolean).join(' · ')
      const suggestion = withLot({
        historical: true, logId: log.id, startedAt: log.startedAt, source, plan,
        kind: 'history',
        reason: decision === 'Повторить' ? 'В прошлой чашке ты отметил «Повторить».' : `В прошлой чашке ты отметил баланс и оценку ${log.rating}/5.`,
        considered: [...considered, `Источник · «${log.title}»`],
      })
      // Preserve list order within each evidence level; an explicit choice wins.
      if (decision === 'Повторить') return suggestion
      balancedHistory = suggestion
    }
  }
  if (balancedHistory) return balancedHistory
  for (const recipe of recipes) {
    if (!match(recipe)) continue
    const confirmed = confirmedRoasterSource(recipe)
    const plan = confirmed ? repeatPlanFromLog(recipe) : undefined
    if (!plan || !confirmed || !canCopyGrind(plan.grind)) continue
    // historical also marks a reused stored plan: its grind is not re-attributed to today's grinder.
    return withLot({
      historical: true, source: 'Рецепт обжарщика · ' + recipe.title, plan,
      kind: 'roaster',
      reason: 'Для этой партии и метода есть подтверждённый рецепт обжарщика: ' + confirmed.url,
      considered: [...considered, `Источник · «${recipe.title}»`],
    })
  }
  const source = method === 'hario-switch' ? 'Базовый рецепт Hario Switch' : 'Стартовый рецепт BrewMate'
  const detail = method === 'hario-switch'
    ? 'Это базовый план BrewMate по инструкции HARIO: 2 мин настаивания, затем открыть клапан. Доза, температура и время слива — ориентиры, а не факт обжарщика.'
    : 'Это стартовый план BrewMate: доза, температура и помол — ориентиры, а не факт обжарщика.'
  const scope = lot ? `Для лота «${lot.lot}»` : bean.beanId ? 'Для этой партии и метода' : `Для метода ${METHODS[method].label}`
  return withLot({
    historical: false, source, plan: starter(method),
    kind: 'base',
    reason: `${scope} нет подтверждённого рецепта обжарщика. ${detail}`,
    considered: [`Метод · ${METHODS[method].label}`],
  })
}

export function recipeBeanLabel(recipe: Recipe, beans: readonly BeanProfile[]) {
  const linked = beans.filter(bean => bean.id === recipe.beanId)
  const name = linked.length === 1 && typeof linked[0].name === 'string' && linked[0].name.trim()
  const date = typeof recipe.beanRoastDate === 'string' && recipe.beanRoastDate
  return (name || 'Связанное зерно не найдено') + (date ? ' · ' + date : '')
}
