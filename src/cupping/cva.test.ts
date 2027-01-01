import { describe, expect, it } from 'vitest'
import { affectiveScore, blankCva, validScale } from './cva'

describe('SCA-103/104-2024 CVA', () => {
  it('distinguishes an empty intensity from a measured zero', () => {
    expect(blankCva().intensity.every(v => v === null)).toBe(true)
    expect(validScale(0, 0, 15)).toBe(true)
    expect(validScale(null, 0, 15)).toBe(false)
    expect(validScale(15.5, 0, 15)).toBe(false)
  })

  it('matches SCA-104 section 7.1 reference anchors', () => {
    for (const [rating, total] of [[1, 58], [5, 79], [9, 100]]) {
      expect(affectiveScore({
        ...blankCva(), quality: Array(8).fill(rating), reviewed: true,
      })).toBe(total)
    }
  })

  it('rounds mixed quality ratings to quarter points before applying group statistics', () => {
    const d = { ...blankCva(), reviewed: true }
    expect(affectiveScore({ ...d, quality: [6, 5, 5, 5, 5, 5, 5, 5] })).toBe(79.75)
    expect(affectiveScore({ ...d, quality: [9, 5, 5, 5, 5, 5, 5, 5] })).toBe(81.75)
    expect(affectiveScore({
      ...d, quality: Array(8).fill(5),
      uneven: [true, true, false, false, false],
      defective: [true, false, false, false, false], defect: 'phenolic',
    })).toBe(71)
  })

  it('does not score reviewed cards with incomplete ratings or incorrect array lengths', () => {
    const d = { ...blankCva(), quality: Array(8).fill(5), reviewed: true }
    expect(affectiveScore({ ...d, quality: [null, 5, 5, 5, 5, 5, 5, 5] })).toBeNull()
    expect(affectiveScore({ ...d, quality: [5, 5, 5, 5, 5, 5, 5] })).toBeNull()
    expect(affectiveScore({ ...d, quality: [5.5, 5, 5, 5, 5, 5, 5, 5] })).toBeNull()
    expect(affectiveScore({ ...d, uneven: [false, false, false, false] })).toBeNull()
    expect(affectiveScore({ ...d, defective: [false, false, false, false, false, false] })).toBeNull()
  })

  it('requires explicit review and a consistent identification of defects', () => {
    const d = { ...blankCva(), quality: Array(8).fill(5) }
    const different = [true, false, false, false, false]
    expect(affectiveScore(d)).toBeNull()
    expect(affectiveScore({ ...d, reviewed: true, defective: different })).toBeNull()
    expect(affectiveScore({ ...d, reviewed: true, defective: different, uneven: different })).toBeNull()
    expect(affectiveScore({ ...d, reviewed: true, defective: different, uneven: different, defect: 'phenolic' })).toBe(73)
    expect(affectiveScore({ ...d, reviewed: true, defective: Array(5).fill(true), defect: 'mold' })).toBe(59)
    expect(affectiveScore({ ...d, reviewed: true, quality: Array(8).fill(0) })).toBeNull()
  })
})
