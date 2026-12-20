import { describe, expect, it } from 'vitest'
import { localBenchScore } from './localBenchScore'

const sample = { verified: true, coffeeName: 'Киву', country: 'Rwanda', region: '', process: 'washed', variety: 'Gesha', altitude: '1850 m' }

describe('local label benchmark', () => {
  it('distinguishes match, missing, and different on confirmed fields', () => {
    const score = localBenchScore(sample, { name: ' киву ', origin: 'Rwanda, Kivu', process: 'washed', variety: 'Bourbon' })
    expect(score).toMatchObject({ correct: 3, missing: 1, different: 1 })
    expect(score?.fields.find(x => x.field === 'Высота')?.expected).toBe('1850')
  })
  it('does not score unverified or malformed data; unknown targets are excluded', () => {
    expect(localBenchScore({ ...sample, verified: false }, {})).toBeNull()
    expect(localBenchScore(sample, null)).toBeNull()
    expect(localBenchScore({ ...sample, altitude: 'неизвестно', region: 'Kivu' }, { origin: 'Rwandan Kivu' }))
      .toMatchObject({ correct: 0, missing: 3, different: 1 })
  })
})
