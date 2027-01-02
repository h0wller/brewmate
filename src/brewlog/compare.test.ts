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
  it('distinguishes Moccamaster planned water from unsupported actual water comparison', () => {
    const waterPlan = { name: 'План', gh: 60, alkalinity: 30, tds: 100 }
    const a: BrewLog = { ...cup, method: 'moccamaster', waterPlan }
    const b: BrewLog = { ...a, id: 'b', waterSnapshot: { ...waterPlan, name: 'Legacy' } }
    const comparison = compareCups(a, b)
    expect(comparison.water).toBeUndefined()
    expect(comparison.context).toContain('Фактическая вода не указана или не подтверждена для Moccamaster; сопоставимость не подтверждена.')
    expect(comparison.rows.some(row => row.label === 'Жёсткость GH' || row.label === 'TDS воды')).toBe(false)
    expect(comparison.keyChanges).toEqual([])
    expect(compareCups(cup, cup).context).not.toContain('Фактическая вода не указана или не подтверждена для Moccamaster; сопоставимость не подтверждена.')
  })

  it('shows recorded plan differences first without mutating the source cups', () => {
    const a = Object.freeze({ ...cup })
    const b = Object.freeze({ ...cup, id: 'b', doseG: 16 })
    expect(compareCups(a, b).rows[0]).toEqual({ label: 'Доза по плану', first: '15 г', second: '16 г', differs: true })
    expect(a.doseG).toBe(15)
    expect(b.doseG).toBe(16)
  })

  it.each(['timemore-c3', 'custom', undefined])('does not highlight a grind adjustment across incomparable grinders (%s)', id => {
    const a = { ...cup, grind: { grinder: { id: 'comandante-c40' }, setting: '24 клика' } }
    const b = { ...cup, grind: { grinder: id ? { id } : undefined, setting: '18 кликов' } }
    expect(compareCups(a, b).keyChanges).toEqual([])
    expect(row(a, b, 'Помол по плану')).toMatchObject({ first: '24 клика', second: '18 кликов' })
  })

  it('highlights a changed grind setting for the same named profile', () => {
    const grinder = { id: 'comandante-c40', label: 'Профиль A', profileId: '01234567-1234-4321-8123-456789abcdef' }
    const a = { ...cup, grind: { grinder, setting: '24 клика' } }
    const b = { ...cup, grind: { grinder, setting: '25 кликов' } }
    expect(compareCups(a, b).keyChanges).toEqual([
      { label: 'Помол по плану', first: '24 клика', second: '25 кликов', differs: true },
    ])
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

describe('weight trace comparison for matching V60 time windows', () => {
  const first: BrewLog = {
    ...cup, steps: [{ duration: 30, pourTo: 45 }, { duration: 60, pourTo: 250 }],
    curve: [{ t: 0, g: 0 }, { t: 30, g: 45 }, { t: 90, g: 250 }],
  }
  const second: BrewLog = { ...first, id: 'b', curve: [{ t: 0, g: 0 }, { t: 30, g: 55 }] }
  const step = (a: BrewLog, b: BrewLog, index: number) =>
    row(a, b, `Шаг ${index}: прирост веса по кривой (оценка)`)

  it('distinguishes a +10 g difference from an uncovered step and reverses the cups correctly', () => {
    expect(step(first, second, 1)).toMatchObject({ first: '45 г', second: '55 г', differs: true })
    expect(step(first, second, 2)).toMatchObject({ first: '205 г', second: 'Нет замера', differs: false })
    expect(step(second, first, 2)).toMatchObject({ first: 'Нет замера', second: '205 г', differs: false })
  })

  it('does not interpolate across a gap longer than the step, but accepts nearby bracketing points', () => {
    const plan = [{ duration: 75, pourTo: 150 }, { duration: 15, pourTo: 250 }]
    const late = { ...first, steps: plan, curve: [{ t: 0, g: 0 }, { t: 80, g: 170 }, { t: 90, g: 250 }] }
    const covered = { ...second, steps: plan, curve: [{ t: 0.25, g: 0 }, { t: 74, g: 145 }, { t: 76, g: 155 }, { t: 90, g: 250 }] }
    expect(step(late, covered, 2)).toMatchObject({ first: 'Нет замера', second: '100 г', differs: false })
  })

  it('compares traces across intentionally different targets without treating targets as observations', () => {
    const higherTarget = { ...second, steps: [{ duration: 30, pourTo: 60 }, { duration: 60, pourTo: 250 }] }
    expect(step(first, higherTarget, 1)).toMatchObject({ first: '45 г', second: '55 г', differs: true })
    expect(step(first, higherTarget, 2)).toMatchObject({ first: '205 г', second: 'Нет замера', differs: false })
    expect(compareCups(first, higherTarget).context).toContain(
      'цели пролива различаются; данные весов сопоставлены по одинаковым интервалам',
    )
    const differentWindows = { ...higherTarget, steps: [{ duration: 40, pourTo: 60 }, { duration: 50, pourTo: 250 }] }
    expect(step(first, differentWindows, 1)).toBeUndefined()
    const invalidTarget = { ...higherTarget, steps: [{ duration: 30, pourTo: 260 }, { duration: 60, pourTo: 250 }] }
    expect(step(first, invalidTarget, 1)).toBeUndefined()
  })

  it('keeps an observed zero, ignores malformed and sparse traces, and does not pair unequal windows', () => {
    expect(step(first, { ...second, curve: [{ t: 0, g: 0 }, { t: 30, g: 0 }] }, 1)?.second).toBe('0 г')
    for (const curve of [undefined, [{ t: 0, g: 0 }, { t: 90, g: 250 }], [{ t: 30, g: 55 }, { t: 0, g: 0 }]]) {
      expect(step(first, { ...second, curve }, 1)?.second).toBe('Нет замера')
    }
    expect(step(first, { ...second, steps: [{ duration: 40, pourTo: 250 }] }, 1)).toBeUndefined()
  })
})

it('does not present blank V60 fields as a change from zero', () => {
  const blank = { ...cup, tempC: 0, doseG: 0, waterG: 0 }
  const comparison = compareCups(blank, cup)
  expect(comparison.keyChanges).toEqual([])
  for (const label of ['Доза по плану', 'Вода по плану', 'Температура по плану']) {
    expect(row(blank, cup, label)).toMatchObject({ first: undefined, differs: false })
  }
})

it('compares Switch valve per step without reading legacy notes as positions', () => {
  const unknown = { ...cup, method: 'hario-switch', steps: [{ duration: 120, pourTo: 250, note: 'Закрой клапан' }] }
  const closed: BrewLog = { ...unknown, steps: [{ ...unknown.steps[0], valve: 'closed' }] }
  const open: BrewLog = { ...unknown, steps: [{ ...unknown.steps[0], valve: 'open' }] }
  const label = 'Шаги по плану (длительность / вода накопительно)'
  expect(row(closed, open, label)).toMatchObject({ first: '1: 120 с / 250 г / клапан закрыт', second: '1: 120 с / 250 г / клапан открыт', differs: true })
  expect(row(unknown, closed, label)).toMatchObject({ first: '1: 120 с / 250 г / клапан не указан', differs: true })
})

it('does not highlight a V60 click change across profiles or on model evidence alone', () => {
  const grind = (label: string | undefined, setting: string) =>
    ({ grinder: { id: 'comandante-c40', label }, setting })
  for (const [left, right] of [['A', 'B'], ['A', undefined], [undefined, undefined], ['Comandante C40', 'Comandante C40']]) {
    const result = compareCups({ ...cup, grind: grind(left, '24') }, { ...cup, grind: grind(right, '25') })
    expect(result.keyChanges).toEqual([])
    expect(result.context).toContain('нет подтверждения, что профиль кофемолки один и тот же')
  }
})

it('compares only recorded V60 water values, separately from plan changes', () => {
  const a = { ...cup, waterSnapshot: { name: 'Фильтр', gh: 0, tds: 0 } }
  const b = { ...cup, id: 'b', waterSnapshot: { name: 'Фильтр', gh: 15 } }
  const result = compareCups(a, b)
  expect(result.water).toEqual({ first: 'Фильтр', second: 'Фильтр' })
  expect(result.keyChanges).toEqual([])
  expect(result.rows.filter(x => x.differs).map(x => x.label)).toEqual(['Жёсткость GH'])
  expect(row(a, b, 'TDS воды')).toMatchObject({ first: '0 мг/л', second: undefined, differs: false })
  expect(compareCups(cup, cup).water).toEqual({ first: 'Не указана', second: 'Не указана' })
  expect(compareCups(a, { ...b, method: 'french' }).water).toBeUndefined()
})

it('qualifies water evidence even when comparing ordinary V60 cups', () => {
  const a = { ...cup, waterSnapshot: { name: 'Фильтр', gh: 0 } }
  expect(compareCups(a, cup).context).toContain('вода указана только для одной чашки')
  expect(compareCups(a, { ...a, waterSnapshot: { name: 'Фильтр', gh: 15 } }).context)
    .toContain('записи о воде различаются; это не доказывает её влияние на вкус')
  expect(compareCups(a, { ...a, waterSnapshot: { name: 'Другая вода', gh: 0 } }).context)
    .toContain('записи о воде различаются; это не доказывает её влияние на вкус')
  expect(compareCups(a, a).context)
    .toContain('совпадение записанных данных не подтверждает одинаковый состав воды')
  expect(compareCups(a, { ...a, waterSnapshot: { name: 'Фильтр' } }).context)
    .toContain('записанных данных недостаточно, чтобы подтвердить одинаковый состав воды')
})

it('distinguishes a scaled Switch from another edit without assuming the water or coffee matched', () => {
  const source: BrewLog = { ...cup, method: 'hario-switch', tempC: 92, beanId: undefined, beanName: undefined,
    grind: { size: 'medium' }, steps: [
      { duration: 120, pourTo: 250, valve: 'closed' }, { duration: 60, pourTo: 250, valve: 'open' },
    ] }
  const scaled = { ...source, doseG: 23, waterG: 383, steps: source.steps.map(step => ({ ...step, pourTo: 383 })) }
  const dial = compareCups(source, { ...source, grind: { ...source.grind, setting: '3.2' } })
  expect(dial.switchSummary).toContain('не указана → 3.2')
  const result = compareCups(source, scaled)
  expect(result.switchSummary).toContain('Масштаб порции')
  expect(result.context.join(' ')).toContain('Фактическая вода не указана')
  expect(result.water).toEqual({ first: 'Не указана', second: 'Не указана' })
  expect(compareCups(source, { ...scaled, tempC: 93 }).switchSummary).toContain('нельзя свести')
  expect(compareCups(source, { ...scaled, waterSnapshot: { name: 'Фильтр', gh: 0 } }).context)
    .toContain('вода указана только для одной чашки')
})

it('does not present clicks from different profiles of the same model as a comparable change in French press', () => {
  const grinderA={id:'comandante-c40',label:'Дом',profileId:'01234567-1234-4321-8123-456789abcdef'}
  const grinderB={...grinderA,label:'Дача',profileId:'22222222-2222-4222-8222-222222222222'}
  const a:BrewLog={...cup,method:'french',grind:{grinder:grinderA,setting:'22'}}
  const b:BrewLog={...a,id:'b',grind:{grinder:grinderB,setting:'24'}}
  const comparison=compareCups(a,b)
  expect(comparison.keyChanges.map(change=>change.label)).not.toContain('Помол по плану')
  expect(comparison.context).toContain('нет подтверждения, что профиль кофемолки один и тот же')
})
