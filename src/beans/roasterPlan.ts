import { repeatPlanFromLog } from '../brewlog/repeatPlan'
import { sameGrinderProfile } from '../grinders/grind'
import type { Recipe } from '../types'
import type { SameLotContext } from './sameLotPlan'
import { sameWaterRecord } from '../brewlog/waterTrial'

export interface RoasterSourceV1 {
  version: 1
  url: string
  planSnapshot: string
}

export function readRoasterUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.length > 1000) return
  try {
    const url = new URL(raw.trim())
    if (url.protocol === 'https:' && url.hostname && url.href.length <= 1000 && !url.username && !url.password) return url.href
  } catch { /* The entered source is a link, never fetched by BrewMate. */ }
}

export function canMarkAsRoasterPlan(recipe: Recipe): boolean {
  return recipe.method === 'v60' && !recipe.trial && !recipe.grindTrial && !recipe.reference
}

function planSnapshot(recipe: Recipe): string | undefined {
  if (!canMarkAsRoasterPlan(recipe) || typeof recipe.beanId !== 'string' || !recipe.beanId.trim()) return
  const p = repeatPlanFromLog(recipe)
  if (!p || p.tempC <= 0 || p.tempC > 100) return
  // Exclude the display title, timestamps and favourites. Bind to the exact lot, brew
  // settings and pours: editing a plan cannot silently reuse the original attribution.
  const { title: _, ...plan } = p
  return JSON.stringify(plan)
}

export function makeRoasterSource(recipe: Recipe, value: string): RoasterSourceV1 | undefined {
  const snapshot = planSnapshot(recipe)
  const url = readRoasterUrl(value)
  if (snapshot && url) return { version: 1, url, planSnapshot: snapshot }
}

export function confirmedRoasterSource(recipe: Recipe): RoasterSourceV1 | undefined {
  const old = recipe.roasterSource
  if (!old || old.version !== 1 || typeof old.planSnapshot !== 'string') return
  const source = makeRoasterSource(recipe, old.url)
  if (source && source.planSnapshot === old.planSnapshot) return source
}

export function selectRoasterPlan(recipes: readonly Recipe[], context: SameLotContext, deleted: Readonly<Record<string, number>> = {}) {
  if (context.method !== 'v60' || !context.beanId || !Number.isFinite(context.doseG) || context.doseG <= 0) return
  const counts = new Map<string, number>()
  for (const recipe of recipes) {
    if (recipe && typeof recipe.id === 'string') counts.set(recipe.id, (counts.get(recipe.id) ?? 0) + 1)
  }
  return recipes.flatMap(recipe => {
    if (!recipe || typeof recipe.id !== 'string' || !recipe.id || /\p{Surrogate}/u.test(recipe.id) ||
        counts.get(recipe.id) !== 1 || Object.hasOwn(deleted, recipe.id) || recipe.beanId !== context.beanId ||
        recipe.method !== context.method || recipe.doseG !== context.doseG ||
        recipe.beanRoastDate !== context.roastDate || (context.waterPlan ? !sameWaterRecord(context.waterPlan, recipe.waterPlan) : recipe.waterTdsBand !== context.waterTdsBand)) return []
    // A published generic grind size is portable; model-specific settings are not.
    if ((recipe.grind?.setting || recipe.grind?.grinder) &&
        !sameGrinderProfile(recipe.grind?.grinder, context.grinder)) return []
    const source = confirmedRoasterSource(recipe)
    return source ? [{ recipe, source }] : []
  }).sort((a, b) => timestamp(b.recipe) - timestamp(a.recipe)).at(0)
}

function timestamp(recipe: Recipe) {
  const time = recipe.updatedAt ?? recipe.createdAt
  return Number.isFinite(time) ? time : 0
}

export type RoasterPlan = NonNullable<ReturnType<typeof selectRoasterPlan>>
