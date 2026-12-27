import { SHARED_RECIPE_SOURCE } from '../planOrigin'
import { withBeanRecipeCreation } from '../journalMutation'
import { loadRecipeListSnapshot, readStoredDeleted, saveRecipeListChange, uid } from '../storage'
import { prepareRecipeListChange } from '../recipeListStorage'
import { stableJson } from '../sync/merge'
import type { Recipe } from '../types'
import type { SharedRecipe } from './recipeShare'

const origin: NonNullable<Recipe['planOrigin']> = {
  version: 1, kind: 'manual', source: SHARED_RECIPE_SOURCE,
  reason: 'Личная копия без настроек оборудования.', considered: [],
}

export function saveSharedRecipe(plan: SharedRecipe, signal: AbortSignal) {
  return withBeanRecipeCreation(() => {
    signal.throwIfAborted()
    const snapshot = loadRecipeListSnapshot()
    const deleted = readStoredDeleted()
    const content = { ...plan, planOrigin: origin }
    // Only reuse an unchanged import. A local recipe, even with identical
    // timings, or a copy subsequently bound to equipment is a different record.
    const records = prepareRecipeListChange(snapshot, snapshot.recipes, snapshot.raw ?? null, deleted)
    const existing = records.find(r => r.planOrigin?.source === origin.source &&
      r.id && (!Object.hasOwn(deleted, r.id) || deleted[r.id] < (r.updatedAt ?? 0)) &&
      stableJson(r) === stableJson({ ...content, id: r.id, createdAt: r.createdAt, updatedAt: r.updatedAt, favorite: r.favorite }))
    if (existing) return { id: existing.id, repeated: true }
    const now = Date.now()
    const recipe = { ...content, id: uid(), createdAt: now, updatedAt: now }
    if (!saveRecipeListChange(snapshot, [recipe, ...snapshot.recipes])) throw new Error('Не удалось сохранить рецепт.')
    return { id: recipe.id, repeated: false }
  })
}
