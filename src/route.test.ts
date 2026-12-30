import { describe, expect, it } from 'vitest'
import { formatRoute, parseRoute, tabOf, shellSectionOf } from './route'
import type { Route } from './route'

const ALL: Route[] = [
  { name: 'brew' },
  { name: 'recipes' },
  { name: 'timer', id: 'abc123' },
  { name: 'edit' },
  { name: 'edit', id: 'abc123' },
  { name: 'settings' },
  { name: 'pair', id: 'a'.repeat(32), token: 'b'.repeat(32) },
  { name: 'grinder' },
  { name: 'grind' },
  { name: 'grind', logId: 'l1' },
  { name: 'ai' },
  { name: 'beans' },
  { name: 'bean', id: 'b1' },
  { name: 'cupping' },
  { name: 'session', id: 's1' },
  { name: 'journal' },
  { name: 'entry', id: 'l1' },
  { name: 'bench' },
  { name: 'lab' },
]

describe('route', () => {
  it('format → parse возвращает тот же маршрут', () => {
    for (const r of ALL) expect(parseRoute(formatRoute(r))).toEqual(r)
  })

  it('пустой и неизвестный адрес ведут на экран «Сегодня»', () => {
    expect(parseRoute('')).toEqual({ name: 'brew' })
    expect(parseRoute('#')).toEqual({ name: 'brew' })
    expect(parseRoute('#/')).toEqual({ name: 'brew' })
    expect(parseRoute('#/что-то/левое')).toEqual({ name: 'brew' })
  })

  it('понимает адрес без слэша после #', () => {
    expect(parseRoute('#beans/x')).toEqual({ name: 'bean', id: 'x' })
  })

  it('id с неудобными символами кодируется и читается обратно', () => {
    const r: Route = { name: 'timer', id: 'а б/в?#' }
    expect(parseRoute(formatRoute(r))).toEqual(r)
  })

  it('битая percent-последовательность не роняет разбор', () => {
    expect(parseRoute('#/brew/%E0%A4%A')).toEqual({ name: 'timer', id: '%E0%A4%A' })
  })

  it('tabOf: вкладка по маршруту', () => {
    expect(tabOf({ name: 'timer', id: 'x' })).toBe('brew')
    expect(tabOf({ name: 'settings' })).toBe('brew')
    expect(tabOf({ name: 'grinder' })).toBe('brew')
    expect(tabOf({ name: 'grind' })).toBe('brew')
    expect(tabOf({ name: 'grind', logId: 'l1' })).toBe('log')
    expect(tabOf({ name: 'bean', id: 'x' })).toBe('bean')
    expect(tabOf({ name: 'session', id: 'x' })).toBe('cup')
    expect(tabOf({ name: 'journal' })).toBe('log')
    expect(tabOf({ name: 'entry', id: 'x' })).toBe('log')
    expect(tabOf({ name: 'bench' })).toBe('bench')
    expect(parseRoute('#/bench')).toEqual({ name: 'bench' })
  })
})

describe('live shell section mapping', () => {
  it('groups all legacy screens and the new Lab without changing their hashes', () => {
    expect(ALL.map(shellSectionOf)).toEqual([
      'today', 'brew', 'brew', 'brew', 'brew', 'lab', 'lab', 'lab', 'lab', 'journal',
      'lab', 'lab', 'lab', 'lab', 'lab', 'journal', 'journal', 'lab', 'lab',
    ])
    expect(formatRoute({ name: 'lab' })).toBe('#/lab')
    expect(parseRoute('#/lab')).toEqual({ name: 'lab' })
  })
})

describe('first brew route', () => {
  it('round-trips the separate preset route without reserving any new recipe IDs', () => {
    const preset: Route = { name: 'edit', preset: 'v60-starter' }
    expect(formatRoute(preset)).toBe('#/first-brew')
    expect(parseRoute(formatRoute(preset))).toEqual(preset)
    expect(shellSectionOf(preset)).toBe('brew')
    expect(parseRoute('#/first-brew/extra')).toEqual({ name: 'brew' })
    expect(parseRoute('#/brew/new')).toEqual({ name: 'edit' })
    for (const id of ['starter', 'first-brew', 'v60-starter', 'а б/в?#']) {
      const existing: Route = { name: 'edit', id }
      const timer: Route = { name: 'timer', id }
      expect(parseRoute(formatRoute(existing))).toEqual(existing)
      expect(parseRoute(formatRoute(timer))).toEqual(timer)
    }
  })
})

it('round-trips an explicit journal dose trial without changing the ordinary entry', () => {
  const ordinary: Route = { name: 'entry', id: 'кофе / два' }
  const trial: Route = { ...ordinary, intent: 'dose-trial' }
  expect(parseRoute(formatRoute(trial))).toEqual(trial)
  expect(parseRoute(formatRoute(ordinary))).toEqual(ordinary)
  expect(parseRoute(formatRoute(trial) + '/extra')).toEqual(ordinary)
  expect(shellSectionOf(trial)).toBe('journal')
})

it('parses a one-time QR pair link only with two 32-hex tokens in the hash', () => {
  const pair: Route = { name: 'pair', id: 'a'.repeat(32), token: 'b'.repeat(32) }
  expect(formatRoute(pair)).toBe('#/pair/' + 'a'.repeat(32) + '/' + 'b'.repeat(32))
  expect(parseRoute(formatRoute(pair))).toEqual(pair)
  expect(tabOf(pair)).toBe('brew')
  expect(shellSectionOf(pair)).toBe('lab')
  expect(parseRoute('#/pair/' + 'a'.repeat(31) + '/' + 'b'.repeat(32))).toEqual({ name: 'brew' })
  expect(parseRoute('#/pair/' + 'a'.repeat(32) + '/' + 'b'.repeat(32) + '/extra')).toEqual({ name: 'brew' })
  expect(parseRoute('#/pair/' + 'z'.repeat(32) + '/' + 'b'.repeat(32))).toEqual({ name: 'brew' })
})

it('round-trips the glossary independently of water and Lab home', () => {
  const glossary: Route = { name: 'lab', tool: 'glossary' }
  expect(formatRoute(glossary)).toBe('#/lab/glossary')
  expect(parseRoute(formatRoute(glossary))).toEqual(glossary)
  expect(shellSectionOf(glossary)).toBe('lab')
  expect(parseRoute('#/lab/water')).toEqual({ name: 'lab', tool: 'water' })
  expect(parseRoute('#/lab/other')).toEqual({ name: 'lab' })
})

it('round-trips an espresso Lab tool without creating a filter recipe',()=>{
  const route:Route={name:'lab',tool:'espresso'}
  expect(formatRoute(route)).toBe('#/lab/espresso')
  expect(parseRoute(formatRoute(route))).toEqual(route)
  expect(shellSectionOf(route)).toBe('lab')
})
