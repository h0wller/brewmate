import { describe, expect, it } from 'vitest'
import { DRIVERS, pickDriver } from './drivers'
import { sensors } from './sensors'
import { asWeightGrams } from './driver'

const bytes = (...data: number[]) => new Uint8Array(data)
const xorFrame = (...data: number[]) => bytes(...data, data.reduce((x, y) => x ^ y))
const micro = (unit: number) => {
  const b = [223, 223, 3, 0, 13, 255, 255, 255, 133, 0, 0, 0, 0, 0, 0, 0, 0, unit]
  return bytes(...b, b.reduce((x, y) => x + y))
}
const sig = DRIVERS.find(d => d.id === 'wss')!

describe('BLE coffee protocols', () => {
  it.each([
    ['BOOKOO Ultra', 'ff11', xorFrame(3, 11, 0, 0, 0, 2, 45, 0, 4, 206, 43, 0, 0, 90, 0, 0, 0, 0, 0)],
    ['Microbalance', 'aa01', micro(0)],
    ['Decent Scale', 'fff4', xorFrame(3, 206, 255, 133, 0, 0)],
    ['HIROIA Jimmy', '1824', bytes(2, 0, 0, 0, 133, 255, 255)],
    ['Timemore Scale', '2a9d', bytes(0, 133, 255, 0, 0, 99, 0, 0)],
    ['TES017', 'fff1', bytes(165, 90, 1, 1, 0, 8, 255, 255, 255, 133, 0, 0, 0, 0, 219, 209)],
    ['LUNAR', '5343', bytes(239, 221, 12, 8, 5, 123, 0, 0, 0, 1, 2, 132, 7)],
    ['FELICITA', 'ffe1', bytes(1, 2, ...new TextEncoder().encode('-001230g '), 0, 0, 0, 0, 140, 0, 0)],
    ['CFS-9002', 'fff1', bytes(170, 0, 0, 0, 0, 0, 1, 123, 0, 0, 0)],
  ] as const)('decodes %s with a non-zero byte offset', (name, uuid, data) => {
    const driver = pickDriver(name)
    const b = bytes(0, ...data).subarray(1)
    expect(driver.parse(uuid, b)).toEqual({ rawG: -12.3, unit: 'г', stable: name === 'Decent Scale' })
    expect(driver.parse('abcd', b)).toBeNull()
    expect(driver.parse(uuid, b.subarray(0, 5))).toBeNull()
    if (['bookoo', 'decent', 'microbalance', 'acaia', 'timemore'].includes(driver.id)) {
      b[b.length - 1] ^= 1
      expect(driver.parse(uuid, b)).toBeNull()
    }
  })

  it('keeps imperial readings out of the gram curve', () => {
    expect(asWeightGrams(pickDriver('Microbalance').parse('aa01', micro(1)))).toBeNull()
    expect(sig.parse('2a9d', bytes(1, 100, 0))).toMatchObject({ rawG: 1, unit: 'lb' })
    expect(sig.parse('2a9d', bytes(4, 100, 0, 1))).toMatchObject({ rawG: 500, unit: 'г' })
    expect(sig.parse('2a9d', bytes(0, 255, 255))).toBeNull()
    expect(sig.parse('2a9d', bytes(0, 1, 0, 0, 0, 1, 0, 0))).toBeNull()
    expect(pickDriver('Timemore Scale').parse('2a9d', bytes(0, 100, 0))).toBeNull()
  })

  it('decodes pressure and temperature and rejects missing values', () => {
    const data = (...b: number[]) => new DataView(bytes(...b).buffer)
    expect(sensors[0].decode(data(2, 27, 0, 0, 3, 132, 90, 0, 0, 0))).toBe(9)
    expect(sensors[1].decode(data(156, 255))).toBe(-1)
    expect(sensors[1].decode(data(0, 128))).toBeNull()
    expect(sensors[2].decode(data(64, 66, 15, 0))).toBe(100)
    for (const sensor of sensors) expect(sensor.decode(data(0))).toBeNull()
  })
})
