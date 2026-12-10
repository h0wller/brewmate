import { describe, expect, it } from 'vitest'
import { createR2FrameStream, decodeR2Packet } from './difluidR2'

// Observed byte fixtures, DiFluid Korea (Vidastech), protocol guide §§4–5,
// CC BY 4.0, pinned source:
// https://github.com/difluid-korea/difluid-ble-guide/blob/26e427c38e2b29d8c244692ab36af5d507046d97/r2/protocol.md
const hex = (s: string) => Uint8Array.from(s.split(' ').map(b => Number.parseInt(b, 16)))
const start = hex('DF DF 03 00 03 00 0B 00 CF')
const finish = hex('DF DF 03 00 03 00 00 00 C4')
const temperature = hex('DF DF 03 00 06 01 00 BB 00 B3 00 36')
const coffee = hex('DF DF 03 00 07 02 03 2B 00 02 0E 55 5D')
const negative = hex('DF DF 03 00 07 02 FF 91 00 02 07 EF 52')
const averageRound = hex('DF DF 03 01 07 02 03 2E 00 02 0E 59 65')
const runningAverage = hex('DF DF 03 01 07 03 03 2E 00 0C 6C 14 89')
const progress = hex('DF DF 03 01 07 04 00 AF 00 A9 01 03 29')
const averageFinish = hex('DF DF 03 01 03 00 06 00 CB')
const calibration = hex('DF DF 03 02 07 02 00 00 00 02 08 B3 89')
const noLiquid = hex('DF DF 03 FE 03 00 02 03 C7')
const hardwareError = hex('DF DF 03 FE 03 00 03 03 C8')

// Constructed frames below are synthetic protocol boundary tests, not device captures.
const frame = (func: number, cmd: number, payload: number[]) => {
  const b = [0xdf, 0xdf, func, cmd, payload.length, ...payload]
  return Uint8Array.from([...b, b.reduce((a, x) => a + x, 0) & 0xff])
}
const join = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap(p => [...p]))

describe('DiFluid R2 packet decoder (transport only)', () => {
  it('decodes an observed coffee reading in percent and RI, big endian', () => {
    expect(decodeR2Packet(coffee)).toEqual({ kind: 'reading', mode: 'single', tdsPercent: 8.11, refractiveIndex: 1.34741 })
  })
  it('retains the signed raw negative result without presenting it as valid beverage TDS', () => {
    expect(decodeR2Packet(negative)).toEqual({ kind: 'reading', mode: 'single', tdsPercent: -1.11, refractiveIndex: 1.33103 })
  })
  it('decodes status packets without treating finish as a measurement', () => {
    expect(decodeR2Packet(start)).toEqual({ kind: 'status', mode: 'single', code: 11 })
    expect(decodeR2Packet(finish)).toEqual({ kind: 'status', mode: 'single', code: 0 })
    expect(decodeR2Packet(averageFinish)).toEqual({ kind: 'status', mode: 'average', code: 6 })
  })
  it('preserves both temperatures and the reported native unit', () => {
    expect(decodeR2Packet(temperature)).toEqual({ kind: 'temperature', mode: 'single', prism: 18.7, sample: 17.9, unit: 'C' })
    expect(decodeR2Packet(frame(3, 0, [1, 0x02, 0xbc, 0x02, 0xb2, 1]))).toEqual({ kind: 'temperature', mode: 'single', prism: 70, sample: 69, unit: 'F' })
  })
  it('distinguishes per-round results, running average and completion progress', () => {
    expect(decodeR2Packet(averageRound)).toEqual({ kind: 'reading', mode: 'average', tdsPercent: 8.14, refractiveIndex: 1.34745 })
    expect(decodeR2Packet(runningAverage)).toEqual({ kind: 'running-average', tdsPercent: 8.14 })
    expect(decodeR2Packet(progress)).toEqual({ kind: 'average-progress', prism: 17.5, sample: 16.9, round: 1, total: 3 })
  })
  it('distinguishes calibration from coffee measurements', () => {
    expect(decodeR2Packet(calibration)).toEqual({ kind: 'reading', mode: 'calibration', tdsPercent: 0, refractiveIndex: 1.33299 })
  })
  it('decodes observed error class and code, without guessing hardware meaning', () => {
    expect(decodeR2Packet(noLiquid)).toEqual({ kind: 'device-error', errorClass: 2, code: 3 })
    expect(decodeR2Packet(hardwareError)).toEqual({ kind: 'device-error', errorClass: 3, code: 3 })
    expect(decodeR2Packet(frame(3, 0xff, [255, 255, 255, 255]))).toEqual({ kind: 'unknown-device-error' })
  })
  it('rejects invalid header, exact length, checksum, unknown unit and invalid round counts', () => {
    const badHeader = coffee.slice(); badHeader[0] = 0xde
    const badChecksum = coffee.slice(); badChecksum[badChecksum.length - 1] ^= 1
    for (const bad of [badHeader, badChecksum, coffee.slice(0, -1), join(coffee, start),
      frame(3, 0, [2, 0, 0, 0, 0]), frame(3, 0, [1, 0, 1, 0, 1, 2]),
      frame(3, 1, [4, 0, 1, 0, 1, 3, 2]), frame(3, 1, [4, 0, 1, 0, 1, 1, 11]),
      frame(3, 0, [3, 0, 1, 0, 0, 0, 0]), frame(2, 0, [2, 0, 1, 0, 0, 0, 0]),
      frame(3, 0xfe, [2, 3]), frame(3, 0, Array(21).fill(0))]) {
      expect(decodeR2Packet(bad)).toBeNull()
    }
  })
})

describe('DiFluid R2 framing across notifications', () => {
  it('splits coalesced start + hardware-error frames (observed transport shape)', () => {
    const stream = createR2FrameStream()
    expect(stream.push(join(start, hardwareError))).toEqual({ frames: [start, hardwareError], invalid: false })
  })
  it('reassembles a frame split at every possible byte boundary', () => {
    for (let split = 1; split < coffee.length; split++) {
      const stream = createR2FrameStream()
      expect(stream.push(coffee.slice(0, split))).toEqual({ frames: [], invalid: false })
      expect(stream.push(coffee.slice(split))).toEqual({ frames: [coffee], invalid: false })
    }
  })
  it('returns completed frames and retains only an incomplete suffix', () => {
    const stream = createR2FrameStream()
    expect(stream.push(join(start, finish, coffee.slice(0, 4)))).toEqual({ frames: [start, finish], invalid: false })
    expect(stream.push(coffee.slice(4))).toEqual({ frames: [coffee], invalid: false })
  })
  it('rejects a corrupt chunk as a whole, resets and accepts the next valid notification', () => {
    const stream = createR2FrameStream()
    const bad = coffee.slice(); bad[bad.length - 1] ^= 1
    expect(stream.push(join(start, bad, finish))).toEqual({ frames: [], invalid: true })
    expect(stream.push(coffee)).toEqual({ frames: [coffee], invalid: false })
  })
  it('rejects invalid prefix and oversized declared payload instead of scanning for arbitrary headers', () => {
    const stream = createR2FrameStream()
    expect(stream.push(hex('00'))).toEqual({ frames: [], invalid: true })
    expect(stream.push(hex('DF 00'))).toEqual({ frames: [], invalid: true })
    expect(stream.push(hex('DF DF 03 00 15'))).toEqual({ frames: [], invalid: true })
    expect(stream.push(coffee)).toEqual({ frames: [coffee], invalid: false })
  })
  it('resets fragments at a connection boundary and does not alias caller memory', () => {
    const stream = createR2FrameStream()
    const part = coffee.slice(0, 4)
    stream.push(part)
    part.fill(0)
    expect(stream.push(coffee.slice(4))).toEqual({ frames: [coffee], invalid: false })
    stream.push(coffee.slice(0, 4))
    stream.reset()
    expect(stream.push(temperature)).toEqual({ frames: [temperature], invalid: false })
  })
})
