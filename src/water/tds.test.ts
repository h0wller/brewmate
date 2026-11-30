import { describe, expect, it } from 'vitest'
import { isWaterTdsBand, waterTdsBandFromKey, WATER_TDS_BAND_LABEL } from './tds'

describe('selected water TDS band', () => {
  it('maps legacy UI identifiers to explicit low/medium/high TDS bands', () => {
    expect(waterTdsBandFromKey('soft')).toBe('low')
    expect(waterTdsBandFromKey('balanced')).toBe('medium')
    expect(waterTdsBandFromKey('hard')).toBe('high')
  })

  it('accepts only the three supported, non-measurement category identifiers', () => {
    expect(isWaterTdsBand('low')).toBe(true)
    expect(isWaterTdsBand('medium')).toBe(true)
    expect(isWaterTdsBand('high')).toBe(true)
    expect(isWaterTdsBand('soft')).toBe(false)
    expect(isWaterTdsBand('120 ppm')).toBe(false)
    expect(isWaterTdsBand(null)).toBe(false)
    expect(isWaterTdsBand({})).toBe(false)
  })

  it('labels each user-selected band without presenting a measured value', () => {
    expect(WATER_TDS_BAND_LABEL).toEqual({
      low: 'Низкий TDS',
      medium: 'Средний TDS',
      high: 'Высокий TDS',
    })
    expect(Object.values(WATER_TDS_BAND_LABEL).join(' ')).not.toMatch(/ppm|мг\/л/)
  })
})
