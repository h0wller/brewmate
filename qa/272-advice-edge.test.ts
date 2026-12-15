import { makeTrialRecipe } from '../src/beans/dialIn'
import { describe, expect, it } from 'vitest'
import { extractionAdvice } from '../src/companion/scenarios/extractionAdvice'
import type { BrewLog } from '../src/types'

const reported = { kind: 'user_reported', capturedAtMs: 1 } as const
const cup: BrewLog = {
  id: 'qa-f1', title: 'Synthetic V60', method: 'v60', doseG: 20, waterG: 320,
  tempC: 93, steps: [], startedAt: 1, durationS: 180, createdAt: 180001,
  taste: 'weak', provenance: { version: 1, fields: { taste: reported } },
}

describe('F1: actionable dose advice must be representable', () => {
  it.each([0.5, 0.9, Number.MAX_VALUE])('does not prescribe an equal or nonfinite increase for %s g', doseG => {
    const advice = extractionAdvice({ ...cup, doseG })
    expect(makeTrialRecipe({ ...cup, doseG })).toBeUndefined()
    expect(advice).not.toMatch(/Infinity|NaN/)
    if (/увеличь дозу/i.test(advice)) {
      const target = advice.match(/\(с\s+\S+\s+до\s+(\S+)\s+г\)/)
      expect(target, 'numerical increase must specify a target').not.toBeNull()
      const next = Number(target![1])
      expect(Number.isFinite(next)).toBe(true)
      expect(next).toBeGreaterThan(doseG)
    }
  })
  it('retains ordinary 20 to 21 g advice', () => {
    expect(extractionAdvice(cup)).toContain('с 20 до 21 г')
  })
})
