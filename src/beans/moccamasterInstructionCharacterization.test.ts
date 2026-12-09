import { describe, expect, it } from 'vitest'
import { recommend, recipeFromBean } from './engine'
import { fromDose, fromWater, ratioOf, scaleSteps } from '../recipeScale'
import type { BeanProfile } from '../types'

const bean: BeanProfile = { id: 'qa236', name: 'Synthetic bean', roastLevel: 'medium', createdAt: 1 }
const plan = (dose: number) => {
  const rec = recommend(bean, 'moccamaster', 'balanced', dose)
  return recipeFromBean(bean, 'moccamaster', rec, { size: rec.size }, dose)
}
describe('characterize Moccamaster generated instructions, not physical water delivery', () => {
  it.each([[15, 251, 38, 213], [75, 1253, 188, 1065]])('generated %ig plan labels prewet optional but assumes it in remaining water', (dose, total, prewet, remaining) => {
    const r = plan(dose)
    expect(r.waterG).toBe(total)
    expect(r.steps.map(x => x.pourTo)).toEqual([0, prewet, total])
    expect(r.steps[1].note).toContain('Предсмачивание (опционально)')
    expect(r.steps[1].note).toContain(prewet + ' г воды')
    expect(r.steps[2].note).toContain('оставшиеся ' + remaining + ' г воды')
    expect(prewet + remaining).toBe(total)
    console.log('QA236_OPTIONAL', JSON.stringify({dose,total,prewet,remaining,conditionalMissing:total-remaining}))
  })
  it.each(['dose', 'water'] as const)('locked editor %s scaling retains stale generated mass instructions', field => {
    const r = plan(15)
    const base = { water: r.waterG, steps: r.steps }
    const ratio = ratioOf(r.doseG, r.waterG)!
    const scaled = field === 'dose' ? fromDose(base, ratio, 30) : fromWater(base, ratio, 502)
    expect(scaled.doseG).toBe(30)
    expect(scaled.waterG).toBe(502)
    expect(scaled.steps.map(x => x.pourTo)).toEqual([0, 76, 502])
    expect(scaled.steps.map(x => x.duration)).toEqual([30, 35, 240])
    expect(scaled.steps[1].note).toContain('38 г воды')
    expect(scaled.steps[2].note).toContain('оставшиеся 213 г воды')
    expect(scaled.steps[1].note).toBe(r.steps[1].note)
    expect(scaled.steps[2].note).toBe(r.steps[2].note)
    console.log('QA236_RESCALE', JSON.stringify({field,dose:scaled.doseG,water:scaled.waterG,steps:scaled.steps,expectedRemainder:scaled.waterG-scaled.steps[1].pourTo}))
  })
  it('free-form author notes are deliberately retained by generic scaling', () => {
    const steps = [{ duration: 35, pourTo: 38, note: 'My note: rinse with 38 g separately' }]
    const out = scaleSteps(steps, 251, 502)
    expect(out[0]).toEqual({ duration: 35, pourTo: 76, note: steps[0].note })
    expect(steps[0].pourTo).toBe(38)
  })
})
