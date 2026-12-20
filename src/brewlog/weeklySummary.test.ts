import { describe, expect, it, vi } from 'vitest'
import type { BrewLog } from '../types'
import { summarizeWeek } from './weeklySummary'

const now = new Date(2026, 11, 20, 12).getTime()
const start = new Date(2026, 11, 14).getTime()
const cup = (id: string, startedAt: number, beanId?: string): BrewLog => ({
  id, startedAt, beanId, createdAt: now, title: id, method: 'v60', doseG: 15,
  waterG: 250, tempC: 93, steps: [], durationS: 90,
})

describe('weekly journal summary', () => {
  it('counts by brew time in the last seven local calendar days, not by save time', () => {
    const decisionOf = vi.fn(() => 'Повторить' as const)
    const result = summarizeWeek([
      cup('old', start - 1), cup('edge', start), cup('now', now),
      cup('future', now + 1), cup('invalid', NaN), cup('missing', 0),
    ], now, decisionOf)
    expect(result).toMatchObject({ cups: 2, lots: 0, repeats: 2, lastRepeat: { id: 'now' } })
    expect(decisionOf).toHaveBeenCalledTimes(2)
  })

  it('counts distinct linked lots and the latest explicit repeat, not a high rating', () => {
    const result = summarizeWeek([
      cup('repeat-new', now - 20, 'lot-a'),
      cup('repeat-old', now - 60, 'lot-a'),
      { ...cup('unmarked', now, 'lot-b'), rating: 5, taste: 'balanced' },
      { ...cup('unknown', now - 80), beanName: 'Без привязки' },
    ], now, log => log.id.startsWith('repeat-') ? 'Повторить' : null)
    expect(result).toMatchObject({ cups: 4, lots: 2, repeats: 2, lastRepeat: { id: 'repeat-new' } })
  })

  it('does not make recommendations when there are no explicit repeat decisions', () => {
    expect(summarizeWeek([cup('one', now)], now, () => undefined))
      .toEqual({ cups: 1, lots: 0, repeats: 0, lastRepeat: undefined })
    expect(summarizeWeek([], now, () => null).cups).toBe(0)
  })
})
