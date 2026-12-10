import type { Recipe } from './types'

/** Editable example, not a measured brew or personalized recommendation. */
export function firstBrewPlan(): Pick<Recipe, 'title' | 'method' | 'doseG' | 'waterG' | 'tempC' | 'steps'> {
  return {
    title: 'Стартовый V60 · 15 г',
    method: 'v60',
    doseG: 15,
    waterG: 250,
    tempC: 93,
    steps: [
      { duration: 45, pourTo: 45, note: 'Блюминг до 45 г' },
      { duration: 45, pourTo: 150, note: 'Влить до 150 г' },
      { duration: 90, pourTo: 250, note: 'Влить до 250 г и дождаться окончания пролива' },
    ],
  }
}
