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
  it('низкая подтверждённая оценка', () => {
    const log: BrewLog = {
      id: 'l', rating: 2, createdAt: 1,
      provenance: { version: 1, fields: { rating: { kind: 'user_reported', capturedAtMs: 1 } } },
    } as any
    expect(extractionAdvice(log)).toContain('недостаточная')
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