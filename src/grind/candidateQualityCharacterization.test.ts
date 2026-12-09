import { describe, expect, it } from 'vitest'
import { segment, inspectPhotoCandidates, summarize, particleAreaLimits } from './analyze'
import type { Img } from './analyze'
import { activeCalibrationFactor, sanitizeChecks } from './store'
import { adviseGrind } from './advise'

const scale = 20
function syntheticDiscs(radius: number, n: number): Img {
  const width = 660, height = 660
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    data.set([240, 240, 240, 255], i * 4)
  }
  for (let i = 0; i < n; i++) {
    const cx = 50 + (i % 15) * 40, cy = 50 + Math.floor(i / 15) * 40
    for (let y = cy - radius; y <= cy + radius; y++) {
      for (let x = cx - radius; x <= cx + radius; x++) {
        if ((x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2) {
          data.set([40, 40, 40, 255], (y * width + x) * 4)
        }
      }
    }
  }
  return { width, height, data }
}
const inspect = (r: number, n: number) =>
  inspectPhotoCandidates(segment(syntheticDiscs(r, n), { ...particleAreaLimits(scale), exclude: [] }), scale)

const shared = (calibrationFactor: number) => activeCalibrationFactor(sanitizeChecks([{
  id: 'synthetic-legacy', at: 1, grinderId: 'other', size: 'medium', source: 'sieve',
  d10: 650, d50: 735, d90: 850, n: 0, calibrationFactor,
}]), 'current')

describe('characterize frozen integration quality boundary, not physical validity', () => {
  it('clean pixels admitted by actual raw gate can produce opposite advice from incomplete shared references', () => {
    const a = inspect(8, 225)
    expect(a.seg.particles).toHaveLength(225)
    expect(a.block).toBeNull()
    expect(a.stats).not.toBeNull()
    const outcomes = [0.55, 1, 1.45].map(input => {
      const factor = shared(input)
      const stats = summarize(a.seg, scale, { calibrationFactor: factor })!
      return { factor, d50: Math.round(stats.d50), flags: stats.flags, verdict: adviseGrind({ stats, size: 'medium' }).verdict }
    })
    console.log('CANDIDATE_GATE', JSON.stringify({ raw: a.stats, block: a.block, outcomes }))
    expect(a.stats!.d50).toBeGreaterThan(750)
    expect(a.stats!.d50).toBeLessThan(850)
    expect(outcomes.map(x => x.factor)).toEqual([0.55, 1, 1.45])
    expect(outcomes.map(x => x.verdict)).toEqual(['coarser', 'ok', 'finer'])
    expect(outcomes.map(x => x.flags)).toEqual([[], [], []])
  })

  it('low count control is refused by the raw gate', () => {
    const a = inspect(8, 128)
    console.log('CANDIDATE_LOW_COUNT', JSON.stringify({ count: a.seg.particles.length, block: a.block }))
    expect(a.seg.particles).toHaveLength(128)
    expect(a.block).toBe('few_particles')
  })

  it('a shared factor can introduce low resolution after raw gate passes', () => {
    const a = inspect(6, 225)
    expect(a.block).toBeNull()
    expect(a.stats!.flags).toEqual([])
    const corrected = summarize(a.seg, scale, { calibrationFactor: shared(0.55) })!
    console.log('CANDIDATE_POST_FACTOR', JSON.stringify({ raw: a.stats, block: a.block, corrected, verdict: adviseGrind({ stats: corrected, size: 'medium' }).verdict }))
    expect(corrected.flags).toContain('low_resolution')
    expect(corrected.d50).toBeCloseTo(a.stats!.d50 * 0.55, 8)
  })
})
