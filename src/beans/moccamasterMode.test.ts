import { describe, expect, it } from 'vitest'
import type { BeanProfile } from '../types'
import { recommend, recipeFromBean } from './engine'
import { buildAIResult } from '../ai/recipe'
import { recipeAdvice } from '../companion/scenarios/recipeFromBean'

const bean: BeanProfile = { id: 'moccamaster-fixture', name: 'Test', createdAt: 1, roastLevel: 'medium' }
const profile = { calibration: {} }
describe('Moccamaster generation mode', () => {
  it.each([[15, 251, 38], [75, 1253, 188]])('conserves water at %i g on each path', (dose, total, prewet) => {
    for (const mode of ['standard', 'manual-prewet'] as const) {
      const rec = recommend(bean, 'moccamaster', 'balanced', dose, mode)
      const direct = recipeFromBean(bean, 'moccamaster', rec, { size: rec.size }, dose)
      const ai = buildAIResult({}, { bean, method: 'moccamaster', doseG: dose, water: 'balanced', profile, moccamasterMode: mode }).recipe
      expect(direct.waterG).toBe(total)
      expect(ai.steps).toEqual(direct.steps)
      expect(direct.steps.map(({ duration, pourTo }) => [duration, pourTo])).toEqual(mode === 'standard'
        ? [[30, 0], [30, total], [240, total]]
        : [[30, 0], [35, prewet], [30, total], [240, total]])
      const advice = recipeAdvice(bean, 'moccamaster', dose, null, 'beginner', mode)
      if (mode === 'standard') {
        expect(advice).toContain('Всю воду')
        expect(advice).not.toContain('Ручное предсмачивание в этом плане')
      } else {
        expect(advice).toContain('Ручное предсмачивание в этом плане')
      }
      expect(direct).not.toHaveProperty('moccamasterMode')
    }
  })
  it('keeps the existing default and ignores the mode for any other method', () => {
    const manual = recommend(bean, 'moccamaster')
    expect(manual).toEqual(recommend(bean, 'moccamaster', 'balanced', 15, 'manual-prewet'))
    expect(recommend(bean, 'v60')).toEqual(recommend(bean, 'v60', 'balanced', 15, 'standard'))
  })
})
