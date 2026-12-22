import type { Recipe } from './types'
import { normalizeGrind } from './grinders/grind'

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

export type RecipeSaveFailure = { kind: 'storage' | 'other' | 'conflict' | 'deleted' | 'unreadable'; message: string }
export type RecipeSaveIntent = 'normal' | 'rebase' | 'copy'

/* Classification is advisory and never changes the editor's original witness.
   Compare the stored records, not the normalized display projections. */
export function recipeSaveFailure(expected: RecipeListSnapshot, fresh: RecipeListSnapshot, id: string,
  deleted: Readonly<Record<string, number>>, proposedCreatedAt?: number): RecipeSaveFailure {
  const unreadable: RecipeSaveFailure = { kind: 'unreadable', message: 'Не удалось прочитать исходные рецепты. Правки остались в форме; хранилище не изменено.' }
  if (expected.raw === undefined || fresh.raw === undefined) return unreadable
  try {
    const old = indexRecipes(JSON.parse(expected.raw ?? '[]')).get(id)
    const current = indexRecipes(JSON.parse(fresh.raw ?? '[]')).get(id)
    if ((old && !current) || (Object.hasOwn(deleted, id) && (!current || deleted[id] >= (current.updatedAt ?? 0)))) {
      return { kind: 'deleted', message: 'Рецепт удалён в другой вкладке. Ваши правки остались в форме.' }
    }
    if ((old && proposedCreatedAt !== undefined && old.createdAt !== proposedCreatedAt) || JSON.stringify(old) !== JSON.stringify(current)) return { kind: 'conflict', message: 'Этот рецепт изменён в другой вкладке. Сохранение остановлено; правки остались в форме.' }
    if (expected.raw !== fresh.raw) return { kind: 'other', message: 'Список изменился в другой вкладке. Ваши правки ещё не сохранены.' }
    return { kind: 'storage', message: 'Не удалось сохранить рецепт. Проверьте хранилище; правки остались в форме.' }
  } catch { return unreadable }
}

// The display projection deliberately omits fields from newer clients.
export function hasHiddenGrindFields(raw: RecipeListSnapshot['raw'], id: string): boolean {
  if (!raw) return false
  try {
    const grind = indexRecipes(JSON.parse(raw)).get(id)?.grind
    if (!grind || typeof grind !== 'object') return false
    const known = normalizeGrind(grind)
    const hidden = (value: object, projection?: object) =>
      Object.keys(value).some(key => !projection || !Object.hasOwn(projection, key))
    return hidden(grind, known) || (!!grind.grinder && typeof grind.grinder === 'object' &&
      hidden(grind.grinder, known?.grinder))
  } catch { return true }
}

/* The projection is for display, not a lossless copy. Check the original
   snapshot, then preserve untouched records by ID. This is not a cross-tab CAS. */
export function prepareRecipeListChange(
  expected: RecipeListSnapshot, next: Recipe[], raw: string | null,
  deleted: Readonly<Record<string, number>>, favoriteId?: string,
): Recipe[] {
  if (expected.raw === undefined || raw !== expected.raw) {
    throw new Error('Рецепты изменились в хранилище. Сохранение остановлено.')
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
    if (original.createdAt !== recipe.createdAt) throw new Error('Конфликт идентификатора рецепта. Создайте отдельную копию.')
    // Never round-trip untouched grind data through the editor projection.
    if (recipe.id === favoriteId || JSON.stringify(previous.get(recipe.id)?.grind) === JSON.stringify(recipe.grind)) {
      return { ...recipe, grind: original.grind }
    }
    return recipe
  })
}
