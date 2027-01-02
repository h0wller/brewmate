import type { Recipe } from './types'

export type PlanOrigin = NonNullable<Recipe['planOrigin']>

// Shared copies use the existing manual origin format. This marker only
// describes provenance, never an externally verified plan.
export const SHARED_RECIPE_SOURCE = 'Рецепт по ссылке'
export const supportsSharedSetup = (method: Recipe['method']) =>
  method === 'v60' || method === 'hario-switch' || method === 'moccamaster'

export const isSharedCopy = (recipe?: Recipe) =>
  recipe?.planOrigin?.version === 1 && recipe.planOrigin.kind === 'manual' &&
  recipe.planOrigin.source === SHARED_RECIPE_SOURCE &&
  supportsSharedSetup(recipe.method)

export const PLAN_ORIGIN_LABEL: Record<PlanOrigin['kind'], string> = {
  history: 'Из твоей истории',
  roaster: 'Рецепт обжарщика',
  base: 'Базовый план',
  manual: 'Свой план',
}

export const editedSource = (kind: PlanOrigin['kind']) => kind === 'history'
  ? 'На основе прошлой чашки, с правками'
  : kind === 'roaster' ? 'На основе рецепта обжарщика, с правками'
    : kind === 'base' ? 'На основе базового плана, с правками'
      : 'Свой план, с правками'

export const planOriginText = (origin: PlanOrigin) => origin.source

/** Origin of a plan generated from the bean card: a base template, with only the listed inputs changing numbers. */
export function baseStarterOrigin({ method, reason, considered, lotName }: {
  method: string
  reason: string
  considered: string[]
  lotName?: string
}): PlanOrigin {
  return {
    version: 1,
    kind: 'base',
    source: method === 'hario-switch' ? 'Базовый рецепт Hario Switch' : 'Стартовый рецепт BrewMate',
    reason: `${reason}${lotName ? ` Страница лота «${lotName}» числа не меняла.` : ''}`,
    considered,
  }
}
