import { describe, expect, it } from 'vitest'
import { compareManualCupMeasurements } from './compareManual'

const a = { tds: '1,20', dryDose: '15', beverageMass: '225' }
const b = { ...a, tds: '1.40' }

describe('manual V60 extraction comparison', () => {
  it('uses the actual masses and returns a signed difference in percentage points', () => {
    const forward = compareManualCupMeasurements(a, b, 1000)
    expect(forward.first?.yieldPercent).toBeCloseTo(18)
    expect(forward.second?.yieldPercent).toBeCloseTo(21)
    expect(forward.deltaYieldPoints).toBeCloseTo(3)
    expect(compareManualCupMeasurements(b, a, 1000).deltaYieldPoints).toBeCloseTo(-3)
  })

  it('does not fill missing actual values or accept invalid and physically impossible values', () => {
    for (const bad of [{ dryDose: '' }, { beverageMass: '' }, { beverageMass: '1e3' }, { dryDose: '0' }, { tds: '100' }]) {
      const result = compareManualCupMeasurements(a, { ...b, ...bad }, 1000)
      expect(result.first?.yieldPercent).toBeCloseTo(18)
      expect(result.second).toBeNull()
      expect(result.deltaYieldPoints).toBeNull()
      expect(result.deltaTdsPoints).toBeNull()
    }
  })
})
