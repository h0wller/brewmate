import { describe, expect, it } from 'vitest'
import { futulaDriver, pickDriver } from './drivers'
import { asWeightGrams, normalizeScaleReading, toWeightSampleReading } from './driver'

const packet = (tenthsG: number) => {
  const b = [0xca, 0x02, 0x06, tenthsG & 0xff, (tenthsG >> 8) & 0xff, 0, 0, 0, 0x04, 0x00]
  return new Uint8Array([...b, b.reduce((a, x) => a ^ x, 0)])
}

describe('драйвер FUTULA', () => {
  it('разбирает пакет только из характеристики fff4', () => {
    expect(futulaDriver.parse('fff4', packet(250))).toEqual({ rawG: 25, stable: true, unit: 'г' })
    expect(futulaDriver.parse('fff1', packet(250))).toBeNull()
  })

  it('команды: handshake, tare, единицы', () => {
    expect(futulaDriver.handshake?.()).toEqual([0x06, 0x0f, 0x00, 0x00])
    expect(futulaDriver.tare?.()[1]).toBe(0x32)
    expect(futulaDriver.setUnit?.('g')[2]).toBe(0x04)
    expect(futulaDriver.setUnit?.('ml')[2]).toBe(0x07)
  })
})

describe('pickDriver', () => {
  it('не выбирает драйвер для неизвестного устройства', () => {
    expect(pickDriver('Какие-то весы')).toBeUndefined()
    expect(pickDriver('')).toBeUndefined()
    expect(pickDriver('MY LFSmart Scale Clone')).toBeUndefined()
  })
  it('recognizes known FUTULA/LFSmart names as candidates only', () => {
    expect(pickDriver('LFSmart Scale')).toBe(futulaDriver)
    expect(pickDriver('LEFU-CK811')).toBe(futulaDriver)
  })
})


describe('asWeightGrams', () => {
  it('accepts finite gram readings and applies the site tare offset in grams', () => {
    expect(asWeightGrams({ rawG: 25.4, unit: 'г' })).toBe(25.4)
    expect(asWeightGrams({ rawG: 25.4, unit: 'г' }, 1.2)).toBeCloseTo(24.2)
  })

  it.each(['мл', 'oz', 'lb', '0x9', 'unknown'])(
    'rejects %s instead of treating its numeric value as grams',
    unit => {
      expect(asWeightGrams({ rawG: 25.4, unit })).toBeNull()
    },
  )

  it('does not reuse the same numeric value across a gram-to-volume unit switch', () => {
    const unchangedNumber = 25.4

    expect(asWeightGrams({ rawG: unchangedNumber, unit: 'г' })).toBe(unchangedNumber)
    expect(asWeightGrams({ rawG: unchangedNumber, unit: 'мл' })).toBeNull()
    expect(asWeightGrams({ rawG: unchangedNumber, unit: 'г' })).toBe(unchangedNumber)
  })

  it('resets the site tare when the device unit changes, then accepts grams again', () => {
    const inGrams = normalizeScaleReading(
      { rawG: 25.4, unit: 'г' },
      'г',
      1.4,
    )
    expect(inGrams).toEqual({ unit: 'г', siteTareOffset: 1.4, grams: 24 })

    const inMillilitres = normalizeScaleReading(
      { rawG: 25.4, unit: 'мл' },
      inGrams.unit,
      inGrams.siteTareOffset,
    )
    expect(inMillilitres).toEqual({ unit: 'мл', siteTareOffset: 0, grams: null })

    const backInGrams = normalizeScaleReading(
      { rawG: 25.4, unit: 'г' },
      inMillilitres.unit,
      inMillilitres.siteTareOffset,
    )
    expect(backInGrams).toEqual({ unit: 'г', siteTareOffset: 0, grams: 25.4 })
  })

  it('keeps the previous unit and tare offset while there is no new device reading', () => {
    expect(normalizeScaleReading(null, 'г', 2.5)).toEqual({
      unit: 'г',
      siteTareOffset: 2.5,
      grams: null,
    })
  })

  it('rejects absent and non-finite readings or offsets', () => {
    expect(asWeightGrams(null)).toBeNull()
    expect(asWeightGrams({ rawG: Number.NaN, unit: 'г' })).toBeNull()
    expect(asWeightGrams({ rawG: Number.POSITIVE_INFINITY, unit: 'г' })).toBeNull()
    expect(asWeightGrams({ rawG: 25, unit: 'г' }, Number.NaN)).toBeNull()
  })
})


describe('toWeightSampleReading', () => {
  const driver = { id: 'futula', label: 'FUTULA / LFSmart' }

  it('captures gram value, device metadata and BLE receipt time without conflating timer time', () => {
    expect(toWeightSampleReading(
      { rawG: 25.4, stable: true, unit: 'г' },
      driver,
      1.2,
      1700000000123,
    )).toEqual({
      g: 24.2,
      evidence: {
        version: 1,
        kind: 'instrument_reading',
        instrument: {
          type: 'scale',
          transport: 'web_bluetooth',
          driverId: 'futula',
          driverLabel: 'FUTULA / LFSmart',
        },
        sourceUnit: 'г',
        deviceValueG: 25.4,
        siteTareOffsetG: 1.2,
        deviceStable: true,
        receivedAtMs: 1700000000123,
      },
    })
  })

  it.each(['мл', 'oz', 'lb', '0x9', 'unknown'])(
    'does not create gram evidence for %s readings',
    unit => {
      expect(toWeightSampleReading(
        { rawG: 25.4, stable: true, unit },
        driver,
        0,
        1700000000123,
      )).toBeNull()
    },
  )

  it('rejects non-finite readings, tare offsets and receipt timestamps', () => {
    expect(toWeightSampleReading(
      { rawG: Number.NaN, stable: true, unit: 'г' }, driver, 0, 100,
    )).toBeNull()
    expect(toWeightSampleReading(
      { rawG: 10, stable: true, unit: 'г' }, driver, Number.POSITIVE_INFINITY, 100,
    )).toBeNull()
    expect(toWeightSampleReading(
      { rawG: 10, stable: true, unit: 'г' }, driver, 0, Number.NaN,
    )).toBeNull()
  })

  it('preserves the device stability flag as reported', () => {
    const sample = toWeightSampleReading(
      { rawG: 10, stable: false, unit: 'г' }, driver, 0, 100,
    )
    expect(sample?.evidence?.deviceStable).toBe(false)
  })
})
