import { describe, expect, it } from 'vitest'
import type { BrewLog } from '../types'
import { planNextExperiment, changedTrialParameters } from './dialIn'

const reported = { kind: 'user_reported', capturedAtMs: 1 } as const
const source: BrewLog = {
  id: 'root', title: 'V60 QA fixture', method: 'v60', doseG: 15,
  waterG: 250, tempC: 93, grind: { size: 'medium' },
  steps: [{ duration: 45, pourTo: 45 }, { duration: 135, pourTo: 250 }],
  startedAt: 1, durationS: 180, createdAt: 1, rating: 3, taste: 'weak',
  provenance: { version: 1, fields: { rating: reported, taste: reported } },
}
const probe = (taste: BrewLog['taste']): BrewLog => ({
  ...source, id: 'dose-trial', doseG: 15.8, taste,
  trial: { sourceLogId: source.id, variable: 'dose', baselineTaste: 'weak' },
})
describe('BM-04 variable switch — controlled series', () => {
  it('refuses to compound a grind adjustment onto a dose experiment under the original baseline', () => {
    const current = probe('bitter')
    const history = [source, current]
    const before = JSON.stringify(history)
    const plan = planNextExperiment(current, history)
    expect(JSON.stringify(history)).toBe(before)
    // An adjust recipe must not be labeled as a one-variable trial of the original source.
    expect(plan.kind).toBe('stop')
    expect(plan.recipe).toBeUndefined()
  })
  it('continues a valid dose-only experiment without altering other parameters', () => {
    const current = probe('weak')
    const history = [source, current]
    const before = JSON.stringify(history)
    const plan = planNextExperiment(current, history)
    expect(plan.kind).toBe('adjust')
    expect(plan.recipe?.trial?.sourceLogId).toBe(source.id)
    expect(plan.recipe?.trial?.variable).toBe('dose')
    expect(plan.recipe?.doseG).toBeGreaterThan(current.doseG)
    expect(changedTrialParameters(source, { ...current, ...plan.recipe! }).map(x => x.key)).toEqual(['dose'])
    expect(JSON.stringify(history)).toBe(before)
  })
  it('repeats a balanced dose trial unchanged and preserves its root', () => {
    const current = probe('balanced')
    const history = [source, current]
    const before = JSON.stringify(history)
    const plan = planNextExperiment(current, history)
    expect(plan.kind).toBe('repeat')
    expect(plan.recipe?.trial?.sourceLogId).toBe(source.id)
    expect(plan.recipe?.trial?.variable).toBe('dose')
    expect(changedTrialParameters(current, { ...current, ...plan.recipe! })).toEqual([])
    expect(JSON.stringify(history)).toBe(before)
  })
})
