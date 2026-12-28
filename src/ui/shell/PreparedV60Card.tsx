import type { BeanProfile, Recipe } from '../../types'
import type { RecipeListSnapshot } from '../../recipeListStorage'
import type { PreparedV60SessionPresence } from './preparedV60SessionPresence'
import './preparedV60Card.css'

/** A read-only shortcut; no inference of a user's current bean from dates or favorites. */
export type PreparedV60 = {
  recipe: Recipe
  beanName: string
  totalSeconds: number
}

export function selectPreparedV60({ recipes, beans, recipesUnavailable, activeSessions }: {
  recipes: readonly Recipe[]
  beans: readonly BeanProfile[]
  recipesUnavailable: boolean
  /** The owner must use an authoritative existing projection; unknown is not none. */
  activeSessions: 'none' | 'present' | 'unknown'
}): PreparedV60 | null {
  if (recipesUnavailable || activeSessions !== 'none') return null
  const matches = recipes.filter(recipe => recipe.method === 'v60')
  if (matches.length !== 1) return null
  const recipe = matches[0]
  // The stored recipe projection checks IDs, not every field at runtime.
  // An invalid plan must not make the new shortcut break the manual list.
  if (typeof recipe.id !== 'string' || !recipe.id || recipes.filter(item => item.id === recipe.id).length !== 1 ||
      typeof recipe.title !== 'string' || !recipe.title.trim() ||
      (recipe.beanId !== undefined && typeof recipe.beanId !== 'string') ||
      (recipe.beanRoastDate !== undefined && typeof recipe.beanRoastDate !== 'string') ||
      ![recipe.doseG, recipe.waterG, recipe.tempC].every(n => Number.isFinite(n) && n > 0) ||
      !Array.isArray(recipe.steps) || !recipe.steps.length || recipe.steps.some(step =>
        !step || typeof step !== 'object' || !Number.isFinite(step.duration) || step.duration <= 0 ||
        !Number.isFinite(step.pourTo) || step.pourTo < 0 ||
        (step.note !== undefined && typeof step.note !== 'string'))) return null
  const totalSeconds = recipe.steps.reduce((sum, step) => sum + step.duration, 0)
  if (!Number.isFinite(totalSeconds)) return null
  const linked = recipe.beanId ? beans.filter(bean => bean.id === recipe.beanId) : []
  const beanName = !recipe.beanId ? 'Зерно не привязано' : linked.length === 1 && typeof linked[0].name === 'string' && linked[0].name.trim()
    ? linked[0].name : 'Связанное зерно не найдено'
  return { recipe, beanName, totalSeconds }
}

export type PreparedV60OpenCheck = 'allowed' | 'stale' | 'deleted' | 'active' | 'unavailable'

/** A conservative click-time check of the exact snapshot shown on screen.
 * Supply loadRecipeListSnapshot, readStoredDeleted and the session presence reader.
 * Any change, even to another recipe, requires refreshing the displayed plan.
 * This is not an atomic storage transaction or a replacement for the timer lock.
 */
export function checkPreparedV60Open({ recipeId, expectedRaw, readCurrentSnapshot, readDeleted, readPresence }: {
  recipeId: string
  expectedRaw: RecipeListSnapshot['raw']
  readCurrentSnapshot: () => RecipeListSnapshot
  readDeleted: () => Readonly<Record<string, number>>
  readPresence: () => PreparedV60SessionPresence
}): PreparedV60OpenCheck {
  if (typeof expectedRaw !== 'string') return 'unavailable'
  try {
    const current = readCurrentSnapshot()
    if (current.raw === undefined) return 'unavailable'
    if (current.raw !== expectedRaw) return 'stale'
    const selected = selectPreparedV60({ recipes: current.recipes, beans: [], recipesUnavailable: false, activeSessions: 'none' })
    if (!selected || selected.recipe.id !== recipeId) return 'stale'
    // Even an older marker is ambiguous for a shortcut; leave resolution to the manual path.
    if (Object.hasOwn(readDeleted(), recipeId)) return 'deleted'
    const presence = readPresence()
    return presence === 'none' ? 'allowed' : presence === 'present' ? 'active' : 'unavailable'
  } catch {
    return 'unavailable'
  }
}

/** Parent owns navigation, storage, focus at destination, and timer state. */
export function PreparedV60Card({ model, grindLabel, waterLabel, onOpenRecipe, onChooseRecipe, openLabel = 'Открыть V60' }: {
  model: PreparedV60
  grindLabel?: string
  /** Existing user-selected TDS category label, never a measured value. */
  waterLabel?: string
  openLabel?: string
  onOpenRecipe: (id: string) => void
  onChooseRecipe: () => void
}) {
  const { recipe, beanName, totalSeconds } = model
  const time = Math.round(totalSeconds)
  return (
    <section className="prepared-v60" aria-label="Сохранённый V60">
      <p className="prepared-v60-kicker">Сохранённый V60</p>
      <h2>Рецепт: {recipe.title}</h2>
      <div className="prepared-v60-context">
        <p className="prepared-v60-muted">Зерно по рецепту</p>
        <p className="prepared-v60-bean">{beanName}</p>
        {recipe.beanRoastDate && <p className="prepared-v60-muted">Обжарка в рецепте: {recipe.beanRoastDate}</p>}
      </div>
      <dl className="prepared-v60-facts">
        <div><dt>Кофе</dt><dd>{recipe.doseG} г</dd></div>
        <div><dt>Вода</dt><dd>{recipe.waterG} г</dd></div>
        <div><dt>Темп.</dt><dd>{recipe.tempC} °C</dd></div>
        <div><dt>План</dt><dd>{Math.floor(time / 60)}:{String(time % 60).padStart(2, '0')}</dd></div>
      </dl>
      {grindLabel && <p className="prepared-v60-muted">Помол: {grindLabel}</p>}
      {recipe.waterTdsBand && waterLabel && <p className="prepared-v60-muted">Категория воды: {waterLabel}</p>}
      <button type="button" className="btn" onClick={() => onOpenRecipe(recipe.id)}>{openLabel}</button>
      <button type="button" className="btn secondary" onClick={onChooseRecipe}>Выбрать другой рецепт</button>
    </section>
  )
}
