import type { Recipe } from './types'

export interface RecipeListSnapshot {
  recipes: Recipe[]
  // undefined means the initial read failed; null means the key was absent.
  raw: string | null | undefined
}

function indexRecipes(records: unknown): Map<string, Recipe> {
  if (!Array.isArray(records)) throw new Error('Некорректное хранилище рецептов.')
  const byId = new Map<string, Recipe>()
  for (const recipe of records) {
    if (!recipe || typeof recipe !== 'object' || typeof recipe.id !== 'string' ||
      !recipe.id || byId.has(recipe.id)) throw new Error('Некорректные идентификаторы рецептов.')
    byId.set(recipe.id, recipe)
  }
  return byId
}

/* The projection is for display, not a lossless copy. Check the original
   snapshot, then preserve untouched records by ID. This is not a cross-tab CAS. */
export function prepareRecipeListChange(
  expected: RecipeListSnapshot, next: Recipe[], raw: string | null,
  deleted: Readonly<Record<string, number>>, favoriteId?: string,
): Recipe[] {
  if (expected.raw === undefined || raw !== expected.raw) {
    throw new Error('Рецепты изменились в хранилище. Перезагрузите страницу перед сохранением.')
  }
  const stored = indexRecipes(JSON.parse(raw ?? '[]'))
  const previous = indexRecipes(expected.recipes)
  if (stored.size !== previous.size || [...stored.keys()].some(id => !previous.has(id))) {
    throw new Error('Не удалось подтвердить снимок рецептов.')
  }
  indexRecipes(next)
  return next.map(recipe => {
    const original = stored.get(recipe.id)
    // An untouched row may already coexist with a confirmed deletion marker
    // after a partial removal. Preserve it exactly; don't block unrelated edits.
    if (original && previous.get(recipe.id) === recipe) return original
    if (Object.hasOwn(deleted, recipe.id) &&
      (!original || deleted[recipe.id] >= (original.updatedAt ?? 0))) {
      throw new Error('Рецепт уже удалён. Перезагрузите страницу перед сохранением.')
    }
    if (!original) return recipe
    // Only the explicit favorite operation can preserve grind on a changed
    // record. The editor continues to write its intentionally normalized grind.
    if (recipe.id === favoriteId) return { ...recipe, grind: original.grind }
    return recipe
  })
}
