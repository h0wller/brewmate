import { describe, expect, it } from 'vitest'
import { PROMPT_WATER, buildPackagePrompt, buildGrindPrompt } from './prompt'

describe('water context in package prompt', () => {
  it('describes legacy selections as TDS ranges rather than soft or hard water', () => {
    expect(PROMPT_WATER.soft).toContain('TDS')
    expect(PROMPT_WATER.balanced).toContain('TDS')
    expect(PROMPT_WATER.hard).toContain('TDS')
    expect(PROMPT_WATER.soft.toLowerCase()).not.toContain('мягкая')
    expect(PROMPT_WATER.hard.toLowerCase()).not.toContain('жёсткая')
    expect(PROMPT_WATER.balanced).not.toContain('SCA')
  })

  it('does not ask the model to infer hardness, alkalinity or recipe changes from TDS', () => {
    const prompt = buildPackagePrompt('V60', { water: 'hard' })

    expect(prompt).toContain('GH')
    expect(prompt).toContain('KH')
    expect(prompt).toContain('TDS')
    expect(prompt).toContain('не определяет')
    expect(prompt).not.toContain('учти это в температуре и экстракции')
  })
})

describe('grind photo prompt scientific disclosure', () => {
  const prompt = buildGrindPrompt({ size: 'medium', d10: 250, d50: 800, d90: 1300, n: 120, taste: 'ok' })

  it('labels optical estimates and unknown calibration instead of exact dimensions', () => {
    expect(prompt).toContain('оптическая оценка по фото')
    expect(prompt).toContain('не лабораторное измерение')
    expect(prompt).toContain('калибровка и погрешность не подтверждены')
    expect(prompt).not.toContain('Эти числа точные')
  })

  it('requests abstention for unreliable photo or insufficient evidence', () => {
    expect(prompt).toContain('выбери unsure')
    expect(prompt).toContain('не рекомендуй менять помол только по этим числам')
    expect(prompt).toContain('не выдавай предположение за измерение')
  })

  it('retains provided numbers, heuristic target, and JSON contract', () => {
    expect(prompt).toContain('D50: 800 мкм (D10 250, D90 1300)')
    expect(prompt).toContain('120')
    expect(prompt).toContain('700–950 мкм')
    expect(prompt).toContain('ok|finer|coarser|unsure')
    expect(prompt).toContain('Не придумывай настройки конкретной кофемолки и не называй числа кликов')
  })
})
