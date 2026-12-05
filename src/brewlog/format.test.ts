import { describe, expect, it } from 'vitest'
import { journalWeight } from './format'
import type { BrewLog } from '../types'

const log = (over: Partial<BrewLog> = {}): BrewLog => ({
  id: '1',
  title: 'Тест',
  method: 'v60',
  doseG: 15,
  waterG: 240,
  tempC: 93,
  steps: [],
  startedAt: 0,
  durationS: 0,
  createdAt: 0,
  ...over,
})

describe('journalWeight', () => {
  it('с finalG выводит сохранённое значение finalG (последняя точка кривой), округлённое до грамма', () => {
    expect(journalWeight(log({ finalG: 240 }))).toBe('240 г')
    expect(journalWeight(log({ finalG: 238.6 }))).toBe('239 г')
    expect(journalWeight(log({ finalG: 238.4 }))).toBe('238 г')
  })

  it('с finalG = 0 выводит «0 г», а не план', () => {
    expect(journalWeight(log({ finalG: 0 }))).toBe('0 г')
  })

  it('без finalG выводит план waterG, явно помеченный', () => {
    expect(journalWeight(log())).toBe('план 240 г')
    expect(journalWeight(log({ waterG: 250 }))).toBe('план 250 г')
  })
})
