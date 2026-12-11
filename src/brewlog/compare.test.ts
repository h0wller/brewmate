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
