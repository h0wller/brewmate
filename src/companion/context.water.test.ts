import { describe, expect, it } from 'vitest'
import { buildContext } from './context'
import type { BrewLog, Recipe } from '../types'

const recipe = (p: Partial<Recipe> = {}): Recipe => ({
  id: 'recipe-1',
  title: 'V60',
  method: 'v60',
  doseG: 15,
  waterG: 250,
  tempC: 93,
  steps: [],
  createdAt: 1,
  ...p,
})

const log = (p: Partial<BrewLog> = {}): BrewLog => ({
  id: 'log-1',
  title: 'V60',
  method: 'v60',
  doseG: 15,
  waterG: 250,
  tempC: 93,
  steps: [],
  startedAt: 1,
  durationS: 150,
  createdAt: 1,
  ...p,
})

describe('Companion saved water TDS context', () => {
  it('includes the selected category on timer and edit routes as user context, not a measurement', () => {
    const saved = recipe({ waterTdsBand: 'low' })
    for (const route of [{ name: 'timer', id: saved.id }, { name: 'edit', id: saved.id }] as const) {
      const context = buildContext(route, [saved], [], [])
      expect(context.toLowerCase()).toContain('выбранная категория tds: низкий tds')
      expect(context).toContain('пользовательский контекст, не измерение')
      expect(context).not.toContain('ppm')
      expect(context).not.toContain('GH')
      expect(context).not.toContain('KH')
    }
  })

  it('includes the BrewLog snapshot category on the entry route', () => {
    const saved = log({ waterTdsBand: 'high' })
    const context = buildContext({ name: 'entry', id: saved.id }, [], [], [saved])
    expect(context.toLowerCase()).toContain('выбранная категория tds: высокий tds')
    expect(context).toContain('пользовательский контекст, не измерение')
  })

  it('states that TDS category was not selected for legacy recipes and logs', () => {
    const savedRecipe = recipe()
    const savedLog = log()
    const timerContext = buildContext({ name: 'timer', id: savedRecipe.id }, [savedRecipe], [], [])
    const entryContext = buildContext({ name: 'entry', id: savedLog.id }, [], [], [savedLog])

    expect(timerContext.toLowerCase()).toContain('категория tds не указана в сохранённом контексте')
    expect(entryContext.toLowerCase()).toContain('категория tds не указана в сохранённом контексте')
    expect(timerContext).not.toContain('Средний TDS')
    expect(entryContext).not.toContain('Средний TDS')
  })
})
