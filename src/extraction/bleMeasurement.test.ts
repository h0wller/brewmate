import { describe, expect, it } from 'vitest'
import { measurementFromR2 } from './bleMeasurement'
import { calculateCupExtraction, readExtractionMeasurement } from './measurement'
import type { R2Result } from '../bt/difluidR2Session'

const identity = { model: 'DFT-R102', firmware: 'V230' }
const sample = { tdsPercent: 1.38, sampleTemperature: { value: 19.5, unit: 'C' as const }, refractiveIndex: 1.33456 }
const single: R2Result = { mode: 'single', tdsPercent: 1.38, samples: [sample], receivedAtMs: 100 }
const avg: R2Result = { mode: 'average', tdsPercent: 1.41, samples: [sample, { ...sample, tdsPercent: 1.42 }, { ...sample, tdsPercent: 1.44 }], receivedAtMs: 100 }
const masses = { dryDose: '15', beverageMass: '220' }
const raw = {
  version: 1, selectedReadingIndex: 0,
  readings: [{
    source: 'ble', instrument: 'difluid-r2', tdsPercent: 1.38, recordedAtMs: 100,
    sampleTemperature: sample.sampleTemperature,
    evidence: { version: 1, transport: 'web_bluetooth', ...identity, mode: 'single', receivedAtMs: 100, confirmedAtMs: 110, samples: [sample] },
  }],
  actualDryDose: { source: 'user_reported', grams: 15, recordedAtMs: 110 },
  beverageMass: { source: 'user_reported', grams: 220, recordedAtMs: 110 },
}
describe('confirmed BLE extraction observations', () => {
  it('creates an independent immutable-value observation, retaining receipt and confirmation time', () => {
    const value = measurementFromR2(single, identity, 110, masses)
    expect(value).toEqual(raw)
    expect(calculateCupExtraction(value)?.yieldPercent).toBeCloseTo(20.24, 10)
    expect(readExtractionMeasurement(JSON.parse(JSON.stringify(value)))).toEqual(raw)
    expect(value?.readings[0]).not.toBe(single.samples[0])
    expect(value?.readings[0]).toMatchObject({ evidence: { samples: [sample] } })
  })
  it('keeps the instrument-reported average and round metadata without inventing aggregate RI/temperature', () => {
    const value = measurementFromR2(avg, identity, 110, { dryDose: '', beverageMass: '' })
    expect(value?.readings[0]).toMatchObject({ source: 'ble', tdsPercent: 1.41, evidence: { mode: 'average', samples: avg.samples } })
    expect(value?.readings[0]).not.toHaveProperty('sampleTemperature')
    expect(value?.readings[0]).not.toHaveProperty('refractiveIndex')
    expect(calculateCupExtraction(value)).toBeNull()
  })
  it('permits a TDS-only reading and parses decimal comma masses', () => {
    expect(measurementFromR2(single, identity, 110, { dryDose: '', beverageMass: '' })).not.toBeNull()
    expect(measurementFromR2(single, identity, 110, { dryDose: '15,0', beverageMass: '220,0' })).toEqual(raw)
  })
  it.each([{ dryDose: '0', beverageMass: '220' }, { dryDose: '1x', beverageMass: '' }, { dryDose: '0.1', beverageMass: '220' }])('refuses invalid masses $dryDose/$beverageMass', invalid => {
    expect(measurementFromR2(single, identity, 110, invalid)).toBeNull()
  })
  it('rejects invalid confirmation time, firmware and concentration', () => {
    for (const t of [99, NaN, Infinity, -1, 110.5]) expect(measurementFromR2(single, identity, t, masses)).toBeNull()
    expect(measurementFromR2(single, { ...identity, firmware: 'V240' }, 110, masses)).toBeNull()
    expect(measurementFromR2({ ...single, tdsPercent: -1 }, identity, 110, masses)).toBeNull()
  })
  it('accepts a known BLE record read from storage without coercing it', () => {
    expect(readExtractionMeasurement(raw)).toEqual(raw)
  })
  it('rejects incompatible evidence rather than reinterpreting it as a manual reading', () => {
    const reading = raw.readings[0]
    for (const patch of [
      { evidence: undefined }, { evidence: { ...reading.evidence, version: 2 } },
      { evidence: { ...reading.evidence, transport: 'other' } },
      { evidence: { ...reading.evidence, model: 'R3' } },
      { evidence: { ...reading.evidence, receivedAtMs: 101 } },
      { evidence: { ...reading.evidence, confirmedAtMs: 99 } },
      { evidence: { ...reading.evidence, samples: [] } },
      { evidence: { ...reading.evidence, samples: [sample, sample] } },
      { evidence: { ...reading.evidence, samples: [{ ...sample, refractiveIndex: Infinity }] } },
      { evidence: { ...reading.evidence, samples: [{ ...sample, sampleTemperature: { value: 20, unit: 'K' } }] } },
      { evidence: { ...reading.evidence, samples: [{ ...sample, tdsPercent: 0 }] } },
      { tdsPercent: 1.39 }, { recordedAtMs: 99 }, { sampleTemperature: { value: 20, unit: 'C' } },
      { source: 'manual' },
    ]) expect(readExtractionMeasurement({ ...raw, readings: [{ ...reading, ...patch }] })).toBeNull()
    expect(readExtractionMeasurement({ ...raw, readings: [reading, reading] })).toBeNull()
  })
  it('rejects invented aggregate temperature and out-of-range or sparse average samples', () => {
    const value = measurementFromR2(avg, identity, 110, masses)!
    expect(value).not.toBeNull()
    const reading = value.readings[0]
    expect(readExtractionMeasurement({ ...value, readings: [{ ...reading, sampleTemperature: sample.sampleTemperature }] })).toBeNull()
    for (const samples of [Array(11).fill(sample), Object.assign(new Array(3), { 2: sample })]) {
      expect(measurementFromR2({ ...avg, samples }, identity, 110, masses)).toBeNull()
    }
  })
})

describe('native BLE evidence validation', () => {
  it.each([
    { refractiveIndex: 0 }, { refractiveIndex: 1.33298 }, { refractiveIndex: 1.38661 },
    { refractiveIndex: 1.334567 }, { tdsPercent: 1.234567 },
    { sampleTemperature: { value: -17.9, unit: 'C' as const } },
    { sampleTemperature: { value: 17.91, unit: 'C' as const } },
    { sampleTemperature: { value: 6553.6, unit: 'F' as const } },
  ])('rejects non-native or out-of-range evidence %j without mutating raw data', patch => {
    const bad = { ...sample, ...patch }
    const result = { ...single, tdsPercent: bad.tdsPercent, samples: [bad] }
    const reading = raw.readings[0]
    const stored = { ...raw, readings: [{ ...reading, tdsPercent: bad.tdsPercent,
      sampleTemperature: bad.sampleTemperature, evidence: { ...reading.evidence, samples: [bad] } }] }
    const before = JSON.stringify(stored)
    expect(readExtractionMeasurement(stored)).toBeNull()
    expect(JSON.stringify(stored)).toBe(before)
    expect(measurementFromR2(result, identity, 110, masses)).toBeNull()
  })
  it('rejects a non-native device average even when every round is valid', () => {
    const reading = raw.readings[0]
    expect(readExtractionMeasurement({ ...raw, readings: [{ ...reading,
      tdsPercent: 1.411, sampleTemperature: undefined,
      evidence: { ...reading.evidence, mode: 'average', samples: avg.samples } }] })).toBeNull()
    expect(measurementFromR2({ ...avg, tdsPercent: 1.411 }, identity, 110, masses)).toBeNull()
  })
  it('retains the native wire precision and does not apply BLE restrictions to manual input', () => {
    const native = { ...sample, refractiveIndex: 1.33299, sampleTemperature: { value: 6553.5, unit: 'F' as const } }
    expect(measurementFromR2({ ...single, samples: [native] }, identity, 110, masses)?.readings[0])
      .toMatchObject({ evidence: { samples: [native] } })
    expect(readExtractionMeasurement({ version: 1, selectedReadingIndex: 0, readings: [{
      source: 'manual', instrument: 'other-refractometer', tdsPercent: 1.234567,
      recordedAtMs: 100, sampleTemperature: { value: -17.12345, unit: 'C' },
    }] })).not.toBeNull()
  })
})
