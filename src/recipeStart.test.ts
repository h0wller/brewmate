import { afterEach, describe, expect, it, vi } from 'vitest'
import { recipeBeanLabel, brewingMethods, recipeSuggestion, starter } from './recipeStart'
import { repeatPlanFromLog } from './brewlog/repeatPlan'
import { createBrewLogProvenance, updateBrewLogWithProvenance } from './brewlog/provenance'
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
    expect(suggestion.considered).toEqual(['Метод · Hario Switch'])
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

describe('successful cup context for a new plan', () => {
  const home = { id: 'comandante-c40', label: 'Дом', profileId: '01234567-1234-4321-8123-456789abcdef' }
  const away = { ...home, label: 'Работа', profileId: '01234567-1234-4321-8123-456789abcdee' }
  it.each([true, false])('guards physical settings on saved suggestions (favorite %s)', favorite => {
    const recipe = { ...bean, id: 'original', title: 'V60', method: 'v60', ...starter('v60'), favorite, createdAt: 1 }
    const grind = { grinder: home, setting: '1-4-5' }
    const saved = { ...recipe, grind, roasterSource: makeRoasterSource({ ...recipe, grind }, 'https://example.org/v60') }
    const suggest = (grinder?: typeof home) => recipeSuggestion('v60', bean, [saved], [], {}, undefined, { grinder })
    expect(suggest(home).plan.grind).toEqual(grind)
    expect(suggest(away).kind).toBe('base')
    expect(suggest().kind).toBe('base')
  })
  const makeCup = (id: string, taste?: BrewLog['taste'], rating = 4): BrewLog => {
    const cup: BrewLog = { ...bean, id, title: id, method: 'v60', doseG: 17, waterG: 270, tempC: 94,
      steps: [{ duration: 90, pourTo: 270 }], grind: { grinder: home, setting: '23 клика' },
      startedAt: 1000, createdAt: 91000, durationS: 90 }
    return updateBrewLogWithProvenance({ ...cup, provenance: createBrewLogProvenance(cup, cup.createdAt) },
      { taste, rating }, cup.createdAt + 1)
  }
  const seed = (cups: BrewLog[], decisions: string[] = []) => {
    const store = new Map<string, string>([['brewmate.logs.v1', JSON.stringify(cups)]])
    cups.forEach((cup, i) => { if (decisions[i]) store.set('brewmate.decision.v1.' + JSON.stringify([cup.id, cup.createdAt]), decisions[i]) })
    vi.stubGlobal('localStorage', { getItem: (key: string) => store.get(key) ?? null })
  }
  afterEach(() => vi.unstubAllGlobals())

  it.each(['sour', undefined] as const)('does not imply success from a high rating with taste %s', taste => {
    const cup = makeCup('rated', taste)
    seed([cup])
    expect(recipeSuggestion('v60', bean, [], [cup], {}, undefined, { grinder: home }).kind).toBe('base')
    expect(recipeSuggestion('v60', bean, [], [cup], {}).kind).toBe('base')
  })
  it('accepts high rating and user-reported balance with confirmed same grinder', () => {
    const cup = makeCup('balanced', 'balanced')
    seed([cup])
    expect(recipeSuggestion('v60', bean, [], [cup], {}, undefined, { grinder: home })).toMatchObject({
      kind: 'history', logId: cup.id, plan: { grind: cup.grind },
    })
  })
  it('cannot substitute a different or unknown physical grinder in a new plan', () => {
    const cup = makeCup('balanced', 'balanced')
    seed([cup])
    for (const grinder of [away, undefined, { id: home.id, label: home.label }]) {
      expect(recipeSuggestion('v60', bean, [], [cup], {}, undefined, { grinder }).kind).toBe('base')
    }
    // Listing the original cup is not applying its plan: direct navigation remains available.
    expect(recipeSuggestion('v60', bean, [], [cup], {}).logId).toBe(cup.id)
  })
  it('keeps explicit Repeat above rating-based fallback, without demanding balance', () => {
    const rated = makeCup('balanced', 'balanced')
    const repeat = makeCup('explicit', 'sour')
    seed([rated, repeat], ['', 'Повторить'])
    expect(recipeSuggestion('v60', bean, [], [rated, repeat], {}, undefined, { grinder: home }).logId).toBe(repeat.id)
    expect(recipeSuggestion('v60', bean, [], [repeat], {}, undefined, { grinder: away }).kind).toBe('base')
    expect(recipeSuggestion('v60', bean, [], [repeat], {}).logId).toBe(repeat.id)
  })
  it('does not infer reported balance from a raw value without provenance, or override a negative decision', () => {
    const cup = makeCup('balanced', 'balanced')
    const noTasteEvidence = { ...cup, provenance: { ...cup.provenance!, fields: { rating: cup.provenance!.fields!.rating } } }
    seed([noTasteEvidence])
    expect(recipeSuggestion('v60', bean, [], [noTasteEvidence], {}, undefined, { grinder: home }).kind).toBe('base')
    for (const decision of ['Не повторять', 'Доработать', 'malformed']) {
      seed([cup], [decision])
      expect(recipeSuggestion('v60', bean, [], [cup], {}, undefined, { grinder: home }).kind).toBe('base')
    }
  })
  it('allows portable unknown setting as unknown, even when a profile is selected', () => {
    const cup = { ...makeCup('portable', 'balanced'), grind: { size: 'medium' as const } }
    seed([cup])
    expect(recipeSuggestion('v60', bean, [], [cup], {}, undefined, { grinder: away })).toMatchObject({
      kind: 'history', plan: { grind: { size: 'medium' } },
    })
  })
})
