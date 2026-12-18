import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrewLog } from '../types'
import { makeTrial, linkSource, readDecision, saveDecision, trialSource, unfinishedTrial } from './cupDecision'
import { repeatPlanFromLog } from './repeatPlan'

const cup: BrewLog = {
  id: 'one', createdAt: 123, startedAt: 123, durationS: 90, title: 'Стартовый V60 · 15 г',
  doseG: 15, waterG: 250, tempC: 94, method: 'v60', steps: [{ duration: 90, pourTo: 250 }],
}
const plan = repeatPlanFromLog(cup)!
const data = new Map<string, string>()
beforeEach(() => {
  data.clear()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  })
})
afterEach(() => { vi.unstubAllGlobals() })

it('keeps decisions local and refuses stale and unknown choices', () => {
  expect(saveDecision(cup, null, 'Доработать')).toBe(true)
  expect(saveDecision(cup, null, 'Повторить')).toBe(false)
  expect(readDecision({ ...cup, createdAt: 456 })).toBeNull()
  expect(saveDecision(cup, 'Доработать', null)).toBe(true)
  expect(data.size).toBe(0)
  saveDecision(cup, null, 'Не повторять')
  const [key] = data.keys()
  data.set(key, 'future')
  expect(readDecision(cup)).toBeUndefined()
  expect(saveDecision(cup, null, 'Повторить')).toBe(false)
  expect(data.get(key)).toBe('future')
})

it('rejects blocked and silently ignored writes', () => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
  expect(saveDecision(cup, null, 'Повторить')).toBe(false)
  expect(linkSource('recipe', cup)).toBe(false)
  vi.stubGlobal('localStorage', undefined)
  expect(readDecision(cup)).toBeUndefined()
  expect(linkSource('recipe', cup)).toBe(false)
})

it.each([0, -1, 15, Infinity, NaN])('refuses unusable dose %s', dose => {
  expect(makeTrial(plan, dose, 'new', 300, 'doseG')).toBeUndefined()
})

it('compares by local source identity and never infers taste or measurements', () => {
  expect(makeTrial(plan, 16, 'new', 300, 'doseG')).toEqual({
    ...plan, id: 'new', title: 'Проба · Стартовый V60', doseG: 16, createdAt: 300,
  })
  const second = { ...cup, id: 'two', recipeId: 'new' }
  const unlink = linkSource('new', cup)
  expect(unlink).toBeTypeOf('function')
  expect(linkSource('new', second)).toBe(false)
  expect(trialSource(second, [second, cup])).toBe(cup)
  expect(trialSource(second, [second, cup, cup])).toBeUndefined()
  expect(trialSource(second, [second, { ...cup, createdAt: 777 }])).toBeUndefined()
  if (unlink) unlink()
  expect(trialSource(second, [second, cup])).toBeUndefined()
})

it('resumes only the original unfinished dose trial, never a completed or edited plan', () => {
  const trial = makeTrial(plan, 16, 'new', 300, 'doseG')!
  expect(unfinishedTrial(cup, [trial], [cup])).toBeUndefined()
  linkSource(trial.id, cup)
  expect(unfinishedTrial(cup, [trial], [cup])).toBe(trial)
  expect(unfinishedTrial({ ...cup, createdAt: 999 }, [trial], [cup])).toBeUndefined()
  expect(unfinishedTrial(cup, [trial, trial], [cup])).toBeUndefined()
  expect(unfinishedTrial(cup, [{ ...trial, waterG: 300 }], [cup])).toBeUndefined()
  expect(unfinishedTrial(cup, [trial], [cup, { ...cup, id: 'second', recipeId: trial.id }])).toBeUndefined()
})

it.each([0, -1, 94, 100.1, Infinity, NaN])('rejects invalid or unchanged temperature %s', value => {
  expect(makeTrial(plan, value, 'new', 300, 'tempC')).toBeUndefined()
})

it('resumes only a temperature change on V60', () => {
  expect(makeTrial({ ...plan, method: 'french' }, 95, 'new', 300, 'tempC')).toBeUndefined()
  const trial = makeTrial(plan, 100, 'new', 300, 'tempC')!
  expect(trial).toEqual({ ...plan, id: 'new', createdAt: 300, title: 'Проба · Стартовый V60', tempC: 100 })
  linkSource(trial.id, cup)
  expect(unfinishedTrial(cup, [trial], [cup])).toBe(trial)
  expect(unfinishedTrial(cup, [{ ...trial, doseG: 16 }], [cup])).toBeUndefined()
})

it('links a saved repeat for comparison without treating an edited repeat as a trial', () => {
  const recipe = { ...plan, id: 'repeat', createdAt: 555, tempC: 95 }
  const next = { ...cup, id: 'next', recipeId: recipe.id }
  const unlink = linkSource(recipe.id, cup, 'repeat')
  expect(unfinishedTrial(cup, [recipe], [cup])).toBeUndefined()
  expect(trialSource(next, [cup, next])).toBe(cup)
  expect(trialSource(next, [{ ...cup, createdAt: 777 }, next])).toBeUndefined()
  if (unlink) unlink()
  expect(trialSource(next, [cup, next])).toBeUndefined()
})
