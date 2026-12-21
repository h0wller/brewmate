import { afterEach, describe, expect, it, vi } from 'vitest'
import { recipeBeanLabel, brewingMethods, recipeSuggestion, starter } from './recipeStart'
import { repeatPlanFromLog } from './brewlog/repeatPlan'
import { firstBrewPlan } from './firstBrew'
import { findLotReference } from './beans/lotReference'
import { makeRoasterSource } from './beans/roasterPlan'
import type { BrewLog } from './types'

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

describe('recipe origin', () => {
  const lot = findLotReference('Эфиопия Мукера Анаэробный')

  afterEach(() => vi.unstubAllGlobals())

  it('names the Switch base plan and does not invent roaster numbers', () => {
    const suggestion = recipeSuggestion('hario-switch', bean, [], [], {}, lot)
    expect(suggestion.kind).toBe('base')
    expect(suggestion.source).toBe('Базовый рецепт Hario Switch')
    expect(suggestion.plan).toEqual(starter('hario-switch'))
    expect(suggestion.reason).toContain('нет подтверждённого рецепта')
    expect(suggestion.reason).toContain('2 мин настаивания')
    expect(suggestion.reason).not.toMatch(/95\s*°C|\+1\s*г|идеальн/i)
    expect(suggestion.considered).toContain('Лот · Эфиопия Мукера Анаэробный')
    expect(suggestion.considered.join(' ')).not.toMatch(/вод|помол/i)
    expect(suggestion.lot).toBe(lot)
  })

  it('lets a favorite plan win over the base plan and records why', () => {
    const suggestion = recipeSuggestion('french', bean, [favorite], [], {}, lot)
    expect(suggestion.kind).toBe('history')
    expect(suggestion.source).toContain('Утро')
    expect(suggestion.reason).toContain('Избранный')
    expect(suggestion.considered).toContain('Метод · Френч-пресс')
  })

  it('lets a successful cup win over the base plan', () => {
    const cup: BrewLog = {
      id: 'log-1', title: 'Вечерняя чашка', method: 'french',
      doseG: favorite.doseG, waterG: favorite.waterG, tempC: favorite.tempC,
      grind: favorite.grind, steps: favorite.steps,
      beanId: bean.beanId, beanRoastDate: bean.beanRoastDate,
      startedAt: 1_000, durationS: 240, finalG: 200, rating: 5, createdAt: 2_000,
    }
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value) },
      removeItem: (key: string) => { store.delete(key) },
    })
    store.set('brewmate.logs.v1', JSON.stringify([cup]))
    store.set('brewmate.decision.v1.' + JSON.stringify([cup.id, cup.createdAt]), 'Повторить')
    const suggestion = recipeSuggestion('french', bean, [], [cup], {})
    expect(suggestion.kind).toBe('history')
    expect(suggestion.logId).toBe(cup.id)
    expect(suggestion.reason).toContain('Повторить')
  })

  it('does not leak a confirmed V60 roaster plan into Switch or another lot', () => {
    const v60 = { ...bean, method: 'v60', ...starter('v60'), title: 'V60 обжарщика', id: 'roaster-v60', createdAt: 1 }
    const source = makeRoasterSource(v60, 'https://example.com/roaster/v60')
    expect(source).toBeDefined()
    const recipe = { ...v60, roasterSource: source }
    const direct = recipeSuggestion('v60', bean, [recipe], [], {})
    expect(direct.kind).toBe('roaster')
    expect(direct.source).toContain('V60 обжарщика')
    expect(direct.reason).toContain('https://example.com/roaster/v60')
    expect(recipeSuggestion('hario-switch', bean, [recipe], [], {}).kind).toBe('base')
    expect(recipeSuggestion('v60', { beanId: 'B', beanRoastDate: '2025-02-01' }, [recipe], [], {}).kind).toBe('base')
    expect(recipeSuggestion('v60', bean, [recipe], [], { 'roaster-v60': 2 }).kind).toBe('base')
  })
})

it('identifies a unique linked bean and keeps the recipe roast date', () => {
  const lot = { id: 'A', name: 'Эфиопия', createdAt: 1, roastDate: '2026-02-01' }
  expect(recipeBeanLabel(favorite, [lot])).toBe('Эфиопия · 2025-02-01')
  for (const beans of [[], [lot, lot]]) {
    expect(recipeBeanLabel(favorite, beans)).toBe('Связанное зерно не найдено · 2025-02-01')
  }
})
