import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrewLog } from '../types'
import { EXTRACTION_RECORDS_KEY } from '../extraction/storedHistoryReader'
import { measurementContext } from './measurementContext'
import { measurementFromR2 } from '../extraction/bleMeasurement'

const cup: BrewLog = { id: 'a', title: 'Cup', method: 'v60', doseG: 12, waterG: 200, tempC: 92,
  steps: [], startedAt: 1, durationS: 220, createdAt: 2, finalG: 171 }
const mass = (grams: number) => ({ grams, source: 'user_reported', recordedAtMs: 99 })
const record = (id: string, tdsPercent: number, extra: Record<string, unknown> = {}) => ({
  version: 1, id, logId: cup.id, cupAnchor: { createdAt: 2, startedAt: 1 },
  measurement: { version: 1, readings: [{ source: 'manual', instrument: 'difluid-r2',
    tdsPercent, recordedAtMs: 99 }], selectedReadingIndex: 0, ...extra },
})
function stubStorage(records: unknown, logs: BrewLog[] = [cup], deleted = '{}') {
  const values: Record<string,string> = {
    'brewmate.logs.v1': JSON.stringify(logs),
    'brewmate.deleted.v1': deleted,
    [EXTRACTION_RECORDS_KEY]: JSON.stringify(records),
  }
  vi.stubGlobal('localStorage', { getItem: (key: string) => values[key] ?? null, setItem: vi.fn() })
}
afterEach(() => vi.unstubAllGlobals())

describe('measurementContext', () => {
  it('uses confirmed masses with a manual reading and distinguishes calculated EY', () => {
    stubStorage([record('measure-1', 1.55, { actualDryDose: mass(12), beverageMass: mass(171) })])
    const text = measurementContext(cup)
    expect(text).toContain('TDS напитка 1,55%')
    expect(text).toContain('DiFluid R2, введено вручную')
    expect(text).toContain('фактическая доза 12 г')
    expect(text).toContain('масса напитка 171 г')
    expect(text).toContain('расчётный EY 22,09%')
    expect(text).not.toContain('measure-1')
    expect(localStorage.setItem).not.toHaveBeenCalled()
  })
  it('distinguishes confirmed BLE from transcribed readings and excludes raw device data', () => {
    const sample = { tdsPercent: 1.38, sampleTemperature: { value: 19.5, unit: 'C' as const }, refractiveIndex: 1.33456 }
    const measurement = measurementFromR2({ mode: 'single', tdsPercent: 1.38, samples: [sample], receivedAtMs: 100 },
      { model: 'DFT-R102', firmware: 'V230' }, 110, { dryDose: '15', beverageMass: '220' })
    stubStorage([{ ...record('ble-record', 1.38), measurement }])
    const text = measurementContext(cup)
    expect(text).toContain('TDS напитка 1,38% (DiFluid R2, Bluetooth, подтверждено пользователем)')
    expect(text).toContain('расчётный EY 20,24%')
    expect(text).not.toContain('1.33456')
    expect(text).not.toContain('DFT-R102')
    expect(text).not.toContain('ble-record')
  })
  it('does not use planned dose or last curve point to calculate EY', () => {
    stubStorage([record('measure-1', 1.26)])
    const text = measurementContext(cup)
    expect(text).toContain('TDS напитка 1,26%')
    expect(text).toContain('EY не рассчитан')
    expect(text).not.toContain('17,95')
    expect(text).not.toContain('171 г')
  })
  it('does not borrow a reading from the previous identity or deleted cup', () => {
    stubStorage([record('measure-1', 1.55)], [{ ...cup, createdAt: 3 }])
    expect(measurementContext(cup)).not.toContain('1,55')
    expect(measurementContext(cup)).toContain('чашка изменилась или удалена')
    stubStorage([record('measure-1', 1.55)], [cup], '{"a":1000}')
    expect(measurementContext(cup)).not.toContain('1,55')
  })
  it('does not interpret unsupported or unanchored observations', () => {
    const { cupAnchor: _, ...unanchored } = record('unanchored', 9.99)
    stubStorage([{...record('future', 9.98), measurement: {version:2, tdsPercent: 9.98}}, unanchored])
    const text = measurementContext(cup)
    expect(text).not.toContain('9,99')
    expect(text).not.toContain('9,98')
    expect(text).toContain('неподдерживаемом формате')
    expect(text).toContain('без привязки')
  })
  it('keeps differing readings and instrument types separate without a numeric conclusion', () => {
    const other=record('measure-3',1.32)
    other.measurement.readings[0].instrument='other-refractometer'
    stubStorage([record('measure-1',1.4),record('measure-2',1.55),other])
    const text=measurementContext(cup)
    expect(text).toContain('TDS напитка 1,4%')
    expect(text).toContain('TDS напитка 1,55%')
    expect(text).toContain('TDS напитка 1,32%')
    expect(text).toContain('Значения TDS различаются')
    expect(text).toContain('Указаны разные типы рефрактометра')
    expect(text).toContain('Не усредняю отдельные записи')
    expect(text).not.toContain('1,42%')
    expect(localStorage.setItem).not.toHaveBeenCalled()
  })
  it('bounds multiple observations, never declares a winner and separates them', () => {
    stubStorage(Array.from({length: 7}, (_, i) => record('measurement-' + i, 1 + i/10)))
    const text = measurementContext(cup)
    expect(text).toContain('3 из 7')
    expect(text).toContain('TDS напитка 1,6%')
    expect(text).not.toContain('TDS напитка 1,1%')
    expect(text).not.toContain('лучший')
    expect(text.length).toBeLessThan(1100)
  })
})
