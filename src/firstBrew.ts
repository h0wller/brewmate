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
      { duration: 45, pourTo: 45, note: 'Блюминг' },
      { duration: 45, pourTo: 150, note: 'Первое вливание' },
      { duration: 90, pourTo: 250, note: 'Долить воду и дождаться окончания пролива' },
    ],
  }
}
