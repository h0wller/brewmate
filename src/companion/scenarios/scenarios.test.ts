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
  const reported = { kind: 'user_reported', capturedAtMs: 1 } as const
  const cup: BrewLog = {
    id: 'cup', title: 'V60', method: 'v60', doseG: 20, waterG: 320, tempC: 93,
    steps: [], startedAt: 1, durationS: 180, createdAt: 180001, rating: 2,
    provenance: { version: 1, fields: { rating: reported, taste: reported } },
  }

  it.each([1, 3, 5])('оценка %i без подтверждённого вкуса не определяет настройку', rating => {
    const advice = extractionAdvice({
      ...cup, rating, taste: 'sour', provenance: { version: 1, fields: { rating: reported } },
    })
    expect(advice).toContain('Отметь вкус')
    expect(advice).not.toMatch(/мельче|крупнее|увеличь дозу/)
  })

  it.each([
    ['sour', 'шаг мельче', /крупнее|увеличь дозу/],
    ['bitter', 'шаг крупнее', /мельче|увеличь дозу/],
    ['weak', 'с 20 до 21 г', /мельче|крупнее/],
    ['balanced', 'Сохрани текущий рецепт', /мельче|крупнее|увеличь дозу/],
  ] as const)('учитывает подтверждённый вкус %s', (taste, expected, excluded) => {
    const advice = extractionAdvice({ ...cup, taste })
    expect(advice).toContain(expected)
    expect(advice).not.toMatch(excluded)
    expect(advice).not.toMatch(/[+]2°C|[+]15 с/)
  })

  it.each([0, -5, NaN, Infinity])('не рассчитывает дозу из %s', doseG => {
    const advice = extractionAdvice({ ...cup, doseG, taste: 'weak' })
    expect(advice).toContain('Проверь дозу')
    expect(advice).not.toMatch(/NaN|Infinity|%|до .* г/)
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