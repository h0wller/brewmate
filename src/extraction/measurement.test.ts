import { describe, expect, it } from 'vitest'
import { calculateCupExtraction, readExtractionMeasurement } from './measurement'
import type { ExtractionMeasurementV1, ManualTdsReading, ReportedMass } from './measurement'

const mass = (grams: number): ReportedMass => ({ grams, source: 'user_reported', recordedAtMs: 100 })
const reading = (tdsPercent: number): ManualTdsReading => ({
  tdsPercent, source: 'manual', instrument: 'difluid-r2', recordedAtMs: 101,
})
const sample: ExtractionMeasurementV1 = {
  version: 1, readings: [reading(1.35), reading(1.38)], selectedReadingIndex: 1,
  actualDryDose: mass(15), beverageMass: mass(220),
}

describe('versioned extraction measurement reader', () => {
  it('accepts a user-selected manual reading and both explicitly reported masses', () => {
    expect(readExtractionMeasurement(sample)).toEqual(sample)
  })
  it('supports TDS without mass or dose (no fabricated EY)', () => {
    const partial = { version: 1, readings: [reading(8.11)], selectedReadingIndex: 0 }
    expect(readExtractionMeasurement(partial)).toEqual(partial)
    expect(calculateCupExtraction(partial)).toBeNull()
  })
  it('keeps sample temperature and original units; does not invent temperature', () => {
    for (const sampleTemperature of [{ value: 18.7, unit: 'C' }, { value: 69, unit: 'F' }]) {
      const input = { ...sample, readings: [{ ...reading(1.38), sampleTemperature }], selectedReadingIndex: 0 }
      expect(readExtractionMeasurement(input)).toEqual(input)
    }
    expect(readExtractionMeasurement(sample)?.readings[0].sampleTemperature).toBeUndefined()
  })
  it('accepts the documented R2 upper limit and allows a different instrument without asserting its model', () => {
    const input = { ...sample, readings: [reading(30), { ...reading(31), instrument: 'other-refractometer' }], selectedReadingIndex: 0 }
    expect(readExtractionMeasurement(input)).toEqual(input)
  })
  it.each([-1.11, 0, 30.01, NaN, Infinity, '1.38', null])('rejects invalid R2 beverage concentration %s', tdsPercent => {
    expect(readExtractionMeasurement({ ...sample, readings: [{ ...reading(1), tdsPercent }], selectedReadingIndex: 0 })).toBeNull()
  })
  it('rejects impossible TDS for a non-R2 instrument', () => {
    expect(readExtractionMeasurement({ ...sample, readings: [{ ...reading(101), instrument: 'other-refractometer' }], selectedReadingIndex: 0 })).toBeNull()
  })
  it('rejects unconfirmed source, unknown device and invalid timestamps', () => {
    for (const patch of [{ source: 'ble' }, { source: 'estimated' }, { instrument: 'unknown' },
      { recordedAtMs: NaN }, { recordedAtMs: -1 }, { recordedAtMs: 0.1 }, { recordedAtMs: Infinity }]) {
      expect(readExtractionMeasurement({ ...sample, readings: [{ ...reading(1.38), ...patch }], selectedReadingIndex: 0 })).toBeNull()
    }
  })
  it('rejects invalid optional temperature or unknown unit', () => {
    for (const sampleTemperature of [null, { value: 20, unit: 'K' }, { value: Infinity, unit: 'C' }, { value: '20', unit: 'C' }]) {
      expect(readExtractionMeasurement({ ...sample, readings: [{ ...reading(1.38), sampleTemperature }], selectedReadingIndex: 0 })).toBeNull()
    }
  })
  it('rejects invalid selection, missing or sparse readings, and invalid unselected readings', () => {
    for (const input of [
      { ...sample, selectedReadingIndex: -1 }, { ...sample, selectedReadingIndex: 2 },
      { ...sample, selectedReadingIndex: 0.5 }, { ...sample, selectedReadingIndex: '1' },
      { ...sample, readings: [] }, { ...sample, readings: Object.assign(new Array(2), { 1: reading(1.38) }) },
      { ...sample, readings: [reading(-1), reading(1.38)] },
    ]) expect(readExtractionMeasurement(input)).toBeNull()
  })
  it('rejects invalid explicit mass instead of substituting a planned field', () => {
    for (const grams of [0, -1, NaN, Infinity, '220', null]) {
      expect(readExtractionMeasurement({ ...sample, beverageMass: { ...mass(220), grams } })).toBeNull()
      expect(readExtractionMeasurement({ ...sample, actualDryDose: { ...mass(15), grams } })).toBeNull()
    }
    expect(readExtractionMeasurement({ ...sample, beverageMass: { ...mass(220), source: 'recipe' } })).toBeNull()
  })
  it('does not interpret or mutate future versions or malformed data', () => {
    const future = { ...sample, version: 2, opaque: { vendor: 'keep' } }
    const before = JSON.stringify(future)
    expect(readExtractionMeasurement(future)).toBeNull()
    expect(calculateCupExtraction(future)).toBeNull()
    expect(JSON.stringify(future)).toBe(before)
    for (const input of [null, undefined, [], {}, '1.38']) expect(readExtractionMeasurement(input)).toBeNull()
  })
  it('preserves additive properties of a valid v1 object without rewriting the source', () => {
    const input = { ...sample, futureHint: { untouched: true } }
    expect(readExtractionMeasurement(input)).toEqual(input)
  })
})

describe('recovered beverage extraction calculation', () => {
  it.each([[15,250,1.2],[20,40,10]])('uses actual grams and percent TDS: %s/%s/%s', (dose, beverage, tds) => {
    const input={...sample,readings:[reading(tds)],selectedReadingIndex:0,actualDryDose:mass(dose),beverageMass:mass(beverage)}
    expect(calculateCupExtraction(input)?.yieldPercent).toBeCloseTo(20,12)
  })
  it('calculates from the explicitly selected reading without averaging or rounding stored values', () => {
    const before = JSON.stringify(sample)
    const result = calculateCupExtraction(sample)
    expect(result?.method).toBe('recovered-beverage-solids-v1')
    expect(result?.tdsPercent).toBe(1.38)
    expect(result?.dissolvedSolidsG).toBeCloseTo(3.036, 12)
    expect(result?.yieldPercent).toBeCloseTo(20.24, 12)
    expect(JSON.stringify(sample)).toBe(before)
    expect(calculateCupExtraction({ ...sample, selectedReadingIndex: 0 })?.yieldPercent).toBeCloseTo(19.8, 12)
  })
  it('supports espresso using percent rather than fractional TDS', () => {
    const input = { ...sample, readings: [reading(10)], selectedReadingIndex: 0, actualDryDose: mass(18), beverageMass: mass(36) }
    expect(calculateCupExtraction(input)).toEqual({ method: 'recovered-beverage-solids-v1', tdsPercent: 10, dissolvedSolidsG: 3.6, yieldPercent: 20 })
  })
  it('never falls back to recipe dose, water amount or the last scale sample', () => {
    const input = { ...sample, actualDryDose: undefined, beverageMass: undefined, doseG: 15, waterG: 250, finalG: 220, waterTdsBand: 'medium' }
    expect(readExtractionMeasurement(input)).not.toBeNull()
    expect(calculateCupExtraction(input)).toBeNull()
    expect(calculateCupExtraction({ ...sample, actualDryDose: undefined })).toBeNull()
    expect(calculateCupExtraction({ ...sample, beverageMass: undefined })).toBeNull()
  })
  it('rejects impossible >100% recovery and nonfinite/underflowing calculations', () => {
    expect(calculateCupExtraction({ ...sample, actualDryDose: mass(0.1) })).toBeNull()
    expect(calculateCupExtraction({ ...sample, actualDryDose: mass(Number.MIN_VALUE) })).toBeNull()
    expect(calculateCupExtraction({ ...sample, beverageMass: mass(Number.MIN_VALUE) })).toBeNull()
  })
  it('does not treat a stored derived value as authoritative', () => {
    const input = { ...sample, yieldPercent: 99, dissolvedSolidsG: 100 }
    expect(calculateCupExtraction(input)?.yieldPercent).toBeCloseTo(20.24, 12)
  })
})
