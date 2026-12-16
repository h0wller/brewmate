import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { recommend, recipeFromBean } from './engine'
import { recipeAdvice } from '../companion/scenarios/recipeFromBean'
import type { BeanProfile } from '../types'

const bean = (roastDate?: string): BeanProfile => ({ id: 'bloom-qa', name: 'QA', roastLevel: 'medium', createdAt: 1, roastDate })
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-22T12:00:00Z')) })
afterEach(() => vi.useRealTimers())

describe('method-specific bloom applicability', () => {
  it.each(['french', 'aero', 'cupping'] as const)('%s does not acquire a separate bloom on fresh beans', method => {
    const fresh = bean('2026-10-19')
    const rec = recommend(fresh, method)
    const plan = recipeFromBean(fresh, method, rec, { size: rec.size })
    const baseline = recommend(bean(), method)
    const baselinePlan = recipeFromBean(bean(), method, baseline, { size: baseline.size })
    expect(rec.bloom).toBe(0)
    expect(rec.tips.join(' ')).not.toContain('блюм дольше')
    for (const level of ['beginner', 'enthusiast', 'pro'] as const) {
      const answer = recipeAdvice(fresh, method, 15, null, level)
      expect(answer).toContain('Отдельное предсмачивание не предусмотрено этим рецептом.')
      expect(answer).not.toContain('Блюм: 0 с.')
      expect(answer).not.toContain('блюм дольше')
    }
    expect(plan.steps).toEqual(baselinePlan.steps)
    expect(plan.steps.some(step => /блюм|предсмачивание/i.test(step.note ?? ''))).toBe(false)
  })

  it.each([[15, 251, 38, 213], [75, 1253, 188, 1065]])('Moccamaster %ig selected manual plan conserves water and does not advertise skipping', (dose, total, prewet, remainder) => {
    const fresh = bean('2026-10-19')
    const rec = recommend(fresh, 'moccamaster', 'balanced', dose)
    const plan = recipeFromBean(fresh, 'moccamaster', rec, { size: rec.size }, dose)
    expect(rec.bloom).toBe(35)
    expect(rec.tips.join(' ')).not.toContain('блюм дольше')
    expect(plan.steps[1].duration).toBe(rec.bloom)
    expect(plan.steps[1].note).toContain('Предсмачивание в этом плане')
    expect(plan.steps[1].note).toContain('до указанного целевого веса')
    expect(plan.steps[2].note).toContain('оставшуюся воду в резервуар')
    expect(plan.steps[2].pourTo - plan.steps[1].pourTo).toBe(remainder)
    expect(plan.steps[3].pourTo).toBe(plan.steps[2].pourTo)
    expect(plan.steps.map(step => step.note).join(' ')).not.toMatch(/опционально|пропусти|\d+\s*г воды/i)
    for (const level of ['beginner', 'enthusiast', 'pro'] as const) {
      const answer = recipeAdvice(fresh, 'moccamaster', dose, null, level)
      expect(answer).toContain('Ручное предсмачивание в этом плане: 35 с.')
      expect(answer).toContain('Вода предсмачивания входит в общий объём')
      expect(answer).toContain('Штатный цикл без ручного предсмачивания — отдельный план')
      expect(answer).not.toMatch(/опционально|пропусти/i)
      expect(answer).not.toContain('Блюм: 35 с.')
    }
    expect(plan.steps[0].pourTo).toBe(0)
    expect(plan.steps[1].pourTo).toBe(prewet)
    expect(plan.steps.at(-1)?.pourTo).toBe(plan.waterG)
    expect(plan.waterG).toBe(total)
    expect(plan.waterG - plan.steps[1].pourTo).toBe(remainder)
    expect(plan.steps.map(s => s.duration)).toEqual([30, 35, 30, 240])
  })

  it.each([['v60', 45], ['drip', 30]] as const)('%s retains the existing fresh-bean adjustment and date boundary', (method, base) => {
    const controls: [string | undefined, number][] = [
      ['2026-10-19', base + 15], ['2026-10-16', base + 15],
      ['2026-10-15', base], ['2026-09-01', base], [undefined, base], ['invalid', base],
    ]
    for (const [date, expected] of controls) {
      const input = bean(date)
      const rec = recommend(input, method)
      const plan = recipeFromBean(input, method, rec, { size: rec.size })
      expect(rec.bloom).toBe(expected)
      expect(plan.steps[0].duration).toBe(expected)
      expect(plan.steps[0].note).toBe('блюм')
      expect(recipeAdvice(input, method)).toContain('Блюм: ' + expected + ' с.')
      expect(plan.steps.at(-1)?.pourTo).toBe(plan.waterG)
    }
  })

  it.each(['french', 'aero', 'cupping', 'moccamaster'] as const)('%s preserves baseline for unknown, boundary and old roast dates', method => {
    const baseline = recommend(bean(), method)
    for (const date of ['invalid', '2026-10-15', '2026-09-01']) {
      const rec = recommend(bean(date), method)
      expect(rec.bloom).toBe(baseline.bloom)
      expect(rec.temp).toBe(baseline.temp)
      expect(rec.ratio).toBe(baseline.ratio)
      expect(rec.coarseness).toBe(baseline.coarseness)
    }
  })
})
