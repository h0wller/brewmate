import { describe, expect, it } from 'vitest'
import { sanitizeChecks, activeCalibrationFactor, curvePoints } from './store'
import type { GrindCheck } from './store'
import { MIN_PARTICLES, computeSieveCalibrationFactor, summarize } from './analyze'
import type { Segmentation } from './analyze'
import { adviseGrind } from './advise'

const ref = (p: Partial<GrindCheck> = {}): GrindCheck => ({
  id: 'synthetic', at: 1, grinderId: 'A', size: 'medium', d10: 650, d50: 735,
  d90: 850, n: 120, source: 'sieve', sieveBracket: '600-900',
  rawD50: 735, calibrationFactor: 1, ...p,
})
const factor = (rows: unknown[], grinder = 'A') => activeCalibrationFactor(sanitizeChecks(rows), grinder)

describe('characterization only: existing sieve correction eligibility', () => {
  it('retains and selects incomplete legacy evidence with zero particles', () => {
    const rows = sanitizeChecks([ref({ n: 0, sieveBracket: undefined, rawD50: undefined, calibrationFactor: 1.45 })])
    expect(rows).toHaveLength(1)
    expect(rows[0].sieveBracket).toBeUndefined()
    expect(rows[0].rawD50).toBeUndefined()
    expect(activeCalibrationFactor(rows, 'A')).toBe(1.45)
  })
  it('selects an incoherent factor despite a different recomputed value', () => {
    expect(computeSieveCalibrationFactor(735, '600-900')).toBe(1)
    expect(factor([ref({ calibrationFactor: 0.55 })])).toBe(0.55)
  })
  it('invalid bracket/raw are removed but the valid numeric factor remains eligible', () => {
    const rows = sanitizeChecks([{ ...ref({ calibrationFactor: 0.7 }), sieveBracket: 'invalid', rawD50: -2, n: -1 }])
    expect(rows).toHaveLength(1)
    expect(rows[0].sieveBracket).toBeUndefined()
    expect(rows[0].rawD50).toBeUndefined()
    expect(activeCalibrationFactor(rows, 'A')).toBe(0.7)
  })
  it('other-grinder fallback, own precedence and median are distinct', () => {
    const rows = [ref({ id: 'a', calibrationFactor: 0.55 }), ref({ id: 'b', calibrationFactor: 1.45, grinderId: 'B' })]
    expect(factor(rows, 'A')).toBe(0.55)
    expect(factor(rows, 'B')).toBe(1.45)
    expect(factor(rows, 'C')).toBe(1)
    expect(factor([rows[0]], 'C')).toBe(0.55)
  })
  it('rejects out-of-range and photo factors; no eligible record yields identity', () => {
    expect(factor([ref({ calibrationFactor: 1.46 }), ref({ source: 'photo', setting: 12, calibrationFactor: 0.55 })])).toBe(1)
    expect(factor([])).toBe(1)
  })
  it('nominal reference remains outside grinder curve after #230', () => {
    const rows = sanitizeChecks([ref({ setting: 12 }), ref({ id: 'photo', source: 'photo', setting: 12, d50: 800 })])
    expect(curvePoints(rows, 'A')).toEqual([{ setting: 12, d50: 800 }])
  })
  it.each([128, MIN_PARTICLES, MIN_PARTICLES * 2])('actual advice direction with %i synthetic particles', n => {
    const seg: Segmentation = {
      particles: Array.from({ length: n }, (_, i) => ({
        area: Math.PI * 40 ** 2, perimeter: 2 * Math.PI * 40, circularity: 1,
        cx: i * 100, cy: 100, w: 80, h: 80,
      })),
      clumps: [], threshold: 100, coverage: 0.1,
      dropped: { border: 0, tiny: 0, excluded: 0, clumps: 0, shape: 0 },
    }
    const observed = [0.55, 1, 1.45].map(calibrationFactor => {
      const chosen = factor([ref({ calibrationFactor })], 'OTHER')
      const stats = summarize(seg, 100, { calibrationFactor: chosen })
      if (!stats) throw Error('missing statistics')
      const advice = adviseGrind({ stats, size: 'medium' })
      return { factor: chosen, d50: Math.round(stats.d50), verdict: advice.verdict, flags: stats.flags }
    })
    console.log('SIEVE_CHARACTERIZATION', JSON.stringify({ n, observed }))
    const flags = n < MIN_PARTICLES ? ['few_particles'] : []
    expect(observed).toEqual([
      { factor: 0.55, d50: 440, verdict: 'coarser', flags },
      { factor: 1, d50: 800, verdict: 'ok', flags },
      { factor: 1.45, d50: 1160, verdict: 'finer', flags },
    ])
  })
})
