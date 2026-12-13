import { describe, expect, it } from 'vitest'
import type { BrewLog } from '../types'
import { compareCups } from './compare'
import { createBrewLogProvenance, updateBrewLogWithProvenance } from './provenance'

const cup: BrewLog = {
  id: 'a', title: 'A', recipeId: 'recipe-a', method: 'v60', beanId: 'bean-a', beanName: 'Кофе A',
  doseG: 15, waterG: 250, tempC: 93, durationS: 100, steps: [],
  startedAt: 1000, createdAt: 101000,
}
const row = (a: BrewLog, b: BrewLog, label: string) =>
  compareCups(a, b).rows.find(x => x.label === label)

describe('compare two cups', () => {
  it('shows recorded plan differences first without mutating the source cups', () => {
    const a = Object.freeze({ ...cup })
    const b = Object.freeze({ ...cup, id: 'b', doseG: 16 })
    expect(compareCups(a, b).rows[0]).toEqual({ label: 'Доза по плану', first: '15 г', second: '16 г', differs: true })
    expect(a.doseG).toBe(15)
    expect(b.doseG).toBe(16)
  })

  it('surfaces changed step timing or cumulative targets even when recipe totals match', () => {
    const a = { ...cup, steps: [{ duration: 30, pourTo: 45 }, { duration: 60, pourTo: 250 }] }
    const b = { ...cup, id: 'b', steps: [{ duration: 45, pourTo: 60 }, { duration: 60, pourTo: 250 }] }
    expect(compareCups(a, b).rows[0]).toEqual({
      label: 'Шаги по плану (длительность / вода накопительно)',
      first: '1: 30 с / 45 г; 2: 60 с / 250 г',
      second: '1: 45 с / 60 г; 2: 60 с / 250 г', differs: true,
    })
  })

  it('does not label a missing or invalid steps snapshot as a changed or empty plan', () => {
    const label = 'Шаги по плану (длительность / вода накопительно)'
    const a = { ...cup, steps: [{ duration: 30, pourTo: 0 }, { duration: 60, pourTo: 250 }] }
    for (const steps of [[], null, [{ duration: -1, pourTo: 20 }], [{ duration: 30, pourTo: 50 }, { duration: 60, pourTo: 40 }]]) {
      const bad = { ...cup, steps } as BrewLog
      expect(row(a, bad, label)).toEqual({ label, first: '1: 30 с / 0 г; 2: 60 с / 250 г', second: undefined, differs: false })
    }
    expect(row(cup, cup, label)).toBeUndefined()
    expect(row(a, { ...a, steps: a.steps.map(step => ({ ...step, note: 'Другая заметка' })) }, label)?.differs).toBe(false)
  })

  it.each([
    { steps: [{ duration: 30, pourTo: 300 }] },
    { steps: [{ duration: Number.MAX_VALUE, pourTo: 45 }, { duration: Number.MAX_VALUE, pourTo: 250 }] },
  ])('does not count contradictory or overflowing plans as known changes: %j', ({ steps }) => {
    const label = 'Шаги по плану (длительность / вода накопительно)'
    const a = { ...cup, steps: [{ duration: 30, pourTo: 250 }] }
    const b = { ...cup, steps }
    expect(row(a, b, label)).toEqual({ label, first: '1: 30 с / 250 г', second: undefined, differs: false })
  })

  it('does not promote legacy or missing fields to observations', () => {
    const a = { ...cup, finalG: 250, rating: 4, taste: 'balanced' as const }
    for (const label of ['Последняя точка кривой (не масса напитка)', 'Оценка чашки', 'Отметка вкуса', 'Длительность по таймеру']) {
      expect(row(a, cup, label)).toEqual({ label, first: undefined, second: undefined, differs: false })
    }
  })

  it('shows a verified curve endpoint separately from plan and confirms sensor notes only with a valid witness', () => {
    const log = { ...cup, curve: [{ t: 90, g: 223.7 }], finalG: 223.7 }
    const a = updateBrewLogWithProvenance({ ...log, provenance: createBrewLogProvenance(log, 101000) }, { rating: 4, taste: 'balanced' }, 101001)
    expect(row(a, cup, 'Последняя точка кривой (не масса напитка)')).toMatchObject({ first: '223.7 г', differs: false })
    expect(row(a, cup, 'Длительность по таймеру')).toMatchObject({ first: '100 с', differs: false })
    expect(row(a, cup, 'Оценка чашки')).toMatchObject({ first: '4 / 5', differs: false })
    expect(row(a, cup, 'Отметка вкуса')).toMatchObject({ first: 'Баланс', differs: false })
  })

  it('keeps known zero distinct from unknown and rejects invalid reported ratings', () => {
    const zero = { ...cup, durationS: 0 }
    const a = { ...zero, provenance: createBrewLogProvenance(zero, 101000) }
    expect(row(a, cup, 'Длительность по таймеру')).toMatchObject({ first: '0 с', second: undefined, differs: false })
    const reported = updateBrewLogWithProvenance(a, { rating: 4 }, 101001)
    for (const rating of [NaN, Infinity, 0, 6]) {
      expect(row({ ...reported, rating }, cup, 'Оценка чашки')?.first).toBeUndefined()
    }
  })

  it('flags different known context and does not infer a matching grinder from a custom ID', () => {
    const a = { ...cup, grind: { grinder: { id: 'custom' } } }
    const b = { ...cup, method: 'french', beanId: 'bean-b', grind: { grinder: { id: 'custom' } } }
    expect(compareCups(a, b).context).toEqual([
      'разные методы', 'разные записи о зерне', 'нет подтверждения, что кофемолка одна и та же',
    ])
  })
})
