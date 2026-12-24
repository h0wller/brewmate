import { describe, expect, it } from 'vitest'
import { formatMeasurementNumber, formatMeasurementDelta } from './measurementFormat'

describe('measurement display precision', () => {
  it.each([[0.001,'<0,01'],[0.0049,'<0,01'],[0.005,'0,01'],[1.2,'1,2'],[20,'20']])('displays known value %s without false zero', (value,text) => {
    expect(formatMeasurementNumber(value)).toBe(text)
  })
  it.each([[0,'0'],[0.001,'+<0,01'],[-0.001,'−<0,01'],[0.2,'+0,2'],[-0.2,'-0,2']])('keeps difference sign %s', (value,text) => {
    expect(formatMeasurementDelta(value)).toBe(text)
  })
})
