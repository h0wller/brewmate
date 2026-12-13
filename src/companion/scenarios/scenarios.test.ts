import { describe, expect, it } from 'vitest'
import { recipeAdvice } from './recipeFromBean'
import { extractionAdvice } from './extractionAdvice'
import type { BeanProfile, BrewLog } from '../../types'

describe('recipeFromBean scenario', () => {
  const bean: BeanProfile = { id: 'b', name: 'Эфиопия', roastLevel: 'light', process: 'washed', createdAt: 1 } as any
  it('возвращает рекомендацию', () => {
    const r = recipeAdvice(bean, 'v60', 15)
    expect(r).toContain('Доза 15 г')
    expect(r).toContain('Температура')
    expect(r).toContain('Помол')
  })
})

describe('extractionAdvice', () => {
  it('низкая подтверждённая оценка без вкуса не определяет причину', () => {
    const log: BrewLog = {
      id: 'l', rating: 2, createdAt: 1,
      provenance: { version: 1, fields: { rating: { kind: 'user_reported', capturedAtMs: 1 } } },
    } as any
    const advice = extractionAdvice(log)
    expect(advice).toContain('2/5')
    expect(advice).toContain('Сначала оцени вкус')
    expect(advice).not.toContain('недостаточная экстракция')
  })
  it('хорошая подтверждённая оценка', () => {
    const log: BrewLog = {
      id: 'l', rating: 5, createdAt: 1,
      provenance: { version: 1, fields: { rating: { kind: 'user_reported', capturedAtMs: 1 } } },
    } as any
    expect(extractionAdvice(log)).toContain('Хороший результат')
  })
  it('учитывает заметки', () => {
    const log: BrewLog = {
      id: 'l', rating: 3, notes: 'кисло', createdAt: 1,
      provenance: { version: 1, fields: { rating: { kind: 'user_reported', capturedAtMs: 1 } } },
    } as any
    expect(extractionAdvice(log)).toContain('кисло')
  })
  it('does not infer low extraction from a populated legacy rating without provenance', () => {
    const log: BrewLog = { id: 'legacy', rating: 1, createdAt: 1 } as any
    const advice = extractionAdvice(log)

    expect(advice).toContain('Нет подтверждённой сенсорной оценки')
    expect(advice).not.toContain('Оценка низкая')
    expect(advice).not.toContain('Хороший результат')
  })

  it('ignores malformed and future-version rating provenance', () => {
    const malformed: BrewLog = {
      id: 'malformed',
      rating: 1,
      createdAt: 1,
      provenance: { version: 1, fields: { rating: { kind: 'user_reported', capturedAtMs: -1 } } } as never,
    } as any
    const future: BrewLog = {
      id: 'future',
      rating: 5,
      createdAt: 1,
      provenance: { version: 2, fields: { rating: { kind: 'user_reported', capturedAtMs: 1 } } } as never,
    } as any

    for (const log of [malformed, future]) {
      const advice = extractionAdvice(log)
      expect(advice).toContain('Нет подтверждённой сенсорной оценки')
      expect(advice).not.toContain('Оценка низкая')
      expect(advice).not.toContain('Хороший результат')
    }
  })

})

// BM-03/BM-04: rating is not a diagnosis; the companion must follow the
// existing one-variable sensory hypothesis rather than invent a recipe.
describe('extractionAdvice — one-variable guidance', () => {
  const reported = { kind: 'user_reported', capturedAtMs: 1 } as const
  const cup = (patch: Partial<BrewLog> = {}): BrewLog => ({
    id: 'qa', title: 'V60', method: 'v60', doseG: 15, waterG: 250,
    tempC: 93, steps: [{ duration: 45, pourTo: 45 }, { duration: 135, pourTo: 250 }],
    durationS: 180, createdAt: 1, rating: 2,
    provenance: { version: 1, fields: { rating: reported } },
    ...patch,
  } as BrewLog)
  const tasted = (taste: BrewLog['taste'], patch: Partial<BrewLog> = {}) => cup({
    taste, provenance: { version: 1, fields: { rating: reported, taste: reported } }, ...patch,
  })

  it('does not prescribe changes from rating alone or an unconfirmed taste', () => {
    for (const log of [cup(), cup({ taste: 'sour' }), tasted('sour', {
      provenance: { version: 2, fields: { rating: reported, taste: reported } } as never,
    })]) {
      const advice = extractionAdvice(log)
      expect(advice).toContain('Сначала оцени вкус')
      expect(advice).not.toMatch(/\+2°C|\+15 с|шаг мельче|шаг крупнее/)
    }
  })

  it.each([
    ['sour', 'шаг мельче'],
    ['bitter', 'шаг крупнее'],
  ] as const)('uses the single shared diagnosis for %s, regardless of low rating', (taste, direction) => {
    const log = tasted(taste)
    const raw = JSON.stringify(log)
    const advice = extractionAdvice(log)
    expect(advice).toContain(direction)
    expect(advice).toContain('Гипотеза')
    expect(advice).not.toMatch(/\+2°C|\+15 с/)
    expect(JSON.stringify(log)).toBe(raw)
  })

  it('checks concentration with only dose for a weak cup', () => {
    const advice = extractionAdvice(tasted('weak'))
    expect(advice).toContain('15.8 г')
    expect(advice).toContain('Оставь воду, помол и температуру без изменений')
    expect(advice).not.toMatch(/\+2°C|\+15 с/)
  })

  it.each([NaN, 0, 500])('does not propose a new dose from invalid or out-of-range input %s', doseG => {
    const advice = extractionAdvice(tasted('weak', { doseG }))
    expect(advice).toContain('Проверь дозу')
    expect(advice).not.toMatch(/NaN|Infinity|увеличь дозу|\+2°C|\+15 с/)
  })

  it('keeps a balanced cup as a control even when its rating is low', () => {
    const advice = extractionAdvice(tasted('balanced', { notes: 'QA note' }))
    expect(advice).toContain('Не менять рецепт')
    expect(advice).toContain('QA note')
    expect(advice).not.toMatch(/\+2°C|\+15 с|шаг мельче|шаг крупнее/)
  })

  it('uses confirmed taste even without a numeric rating', () => {
    const advice = extractionAdvice(tasted('bitter', {
      rating: undefined, provenance: { version: 1, fields: { taste: reported } },
    }))
    expect(advice).toContain('шаг крупнее')
    expect(advice).not.toContain('Хороший результат')
  })
})
