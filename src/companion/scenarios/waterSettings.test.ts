import { describe, expect, it } from 'vitest'
import { waterAdvice } from './waterSettings'

describe('water advice from TDS selection', () => {
  it('does not infer acidity or bitterness from low and high TDS', () => {
    const low = waterAdvice('soft')
    const high = waterAdvice('hard')

    for (const advice of [low, high]) {
      expect(advice).toContain('TDS')
      expect(advice).toContain('GH')
      expect(advice).toContain('KH')
      expect(advice).toContain('не позволяет предсказать кислотность или горечь')
      expect(advice).not.toMatch(/подчёркивает|гасит|усиливает|подавляет|температура.*[+-]|помол.*(?:крупнее|тоньше)/i)
    }
  })

  it('does not call an average TDS value a balanced water composition', () => {
    const advice = waterAdvice('balanced')

    expect(advice).toContain('TDS')
    expect(advice).toContain('GH')
    expect(advice).toContain('KH')
    expect(advice).not.toContain('универсальный вариант')
  })
})
