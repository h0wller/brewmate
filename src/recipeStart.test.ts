import { describe, expect, it } from 'vitest'
import { recipeBeanLabel, brewingMethods, recipeSuggestion, starter } from './recipeStart'
import { repeatPlanFromLog } from './brewlog/repeatPlan'
import { firstBrewPlan } from './firstBrew'

const bean = { beanId: 'A', beanRoastDate: '2025-02-01' }
const favorite = { ...bean, method: 'french', ...starter('french'), title: 'Утро', id: 'recipe', favorite: true, createdAt: 1 }

describe('new recipe starting point', () => {
  it.each(brewingMethods)('provides a complete, repeatable %s method', method => {
    const recipe = { ...favorite, method, ...starter(method) }
    expect(repeatPlanFromLog(recipe)?.steps.at(-1)?.pourTo).toBe(recipe.waterG)
    if (method === 'v60') expect(firstBrewPlan()).toMatchObject(starter(method))
  })
  it('takes only a favorite plan and excludes identity, references and measurements', () => {
    const saved = { ...favorite, finalG: 222, rating: 5, reference: { sourceLogId: 'old', sourceRating: 5 } }
    const suggestion = recipeSuggestion('french', bean, [saved], [], {})
    expect(suggestion.source).toContain('Утро')
    for (const field of ['id', 'favorite', 'reference', 'rating', 'finalG']) expect(suggestion.plan).not.toHaveProperty(field)
  })
  it.each([{ beanId: 'B' }, { beanRoastDate: undefined }, { method: 'v60' }, { favorite: false },
    { doseG: Infinity }, { steps: [] }])('declines mismatched or incomplete history %o', patch => {
    expect(recipeSuggestion('french', bean, [{ ...favorite, ...patch }], [], {}).historical).toBe(false)
  })
  it('ignores a deleted favorite', () => {
    expect(recipeSuggestion('french', bean, [favorite], [], { recipe: 2 }).historical).toBe(false)
  })
})

it('identifies a unique linked bean and keeps the recipe roast date', () => {
  const lot = { id: 'A', name: 'Эфиопия', createdAt: 1, roastDate: '2026-02-01' }
  expect(recipeBeanLabel(favorite, [lot])).toBe('Эфиопия · 2025-02-01')
  for (const beans of [[], [lot, lot]]) {
    expect(recipeBeanLabel(favorite, beans)).toBe('Связанное зерно не найдено · 2025-02-01')
  }
})
