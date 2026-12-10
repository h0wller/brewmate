import { describe, expect, it } from 'vitest'
import { createR2MeasurementSession } from './difluidR2Session'

// Observed fixtures: DiFluid Korea / Vidastech, CC BY 4.0, protocol §4–5:
// https://github.com/difluid-korea/difluid-ble-guide/blob/26e427c38e2b29d8c244692ab36af5d507046d97/r2/protocol.md
const hex = (s: string) => Uint8Array.from(s.split(' ').map(b => Number.parseInt(b, 16)))
const start = hex('DF DF 03 00 03 00 0B 00 CF')
const finish = hex('DF DF 03 00 03 00 00 00 C4')
const temp = hex('DF DF 03 00 06 01 00 BB 00 B3 00 36')
const coffee = hex('DF DF 03 00 07 02 03 2B 00 02 0E 55 5D')
const negative = hex('DF DF 03 00 07 02 FF 91 00 02 07 EF 52')
const error = hex('DF DF 03 FE 03 00 02 03 C7')
const averageStart = hex('DF DF 03 01 03 00 04 00 C9')
const averageFinish = hex('DF DF 03 01 03 00 06 00 CB')
const roundOne = [
  hex('DF DF 03 01 03 00 05 00 CA'),
  hex('DF DF 03 01 06 01 00 AF 00 A9 00 21'),
  hex('DF DF 03 01 07 02 03 2E 00 02 0E 59 65'),
  hex('DF DF 03 01 07 03 03 2E 00 0C 6C 14 89'),
  hex('DF DF 03 01 07 04 00 AF 00 A9 01 03 29'),
]
const join = (...frames: Uint8Array[]) => Uint8Array.from(frames.flatMap(frame => [...frame]))
// Synthetic boundary/round fixtures built from documented packet shape.
// Rounds 2–3 are reconstructed, not verbatim device captures.
const frame = (cmd: number, payload: number[]) => {
  const bytes = [0xdf, 0xdf, 3, cmd, payload.length, ...payload]
  return Uint8Array.from([...bytes, bytes.reduce((a, x) => a + x, 0) & 255])
}
const round = (n: number, total = 3) => [
  roundOne[0], roundOne[1],
  frame(1, [2, 3, 0x2f, 0, 2, 0x0e, 0x59]),
  frame(1, [3, 3, 0x2f, 0, 0x0c, 0x6c, 0x14]),
  frame(1, [4, 0, 0xaf, 0, 0xa9, n, total]),
]

describe('explicitly armed R2 one-shot session', () => {
  it('requires the complete observed single sequence, not status 0 alone', () => {
    const s = createR2MeasurementSession(100)
    expect(s.push(start, 101)).toEqual({ kind: 'measuring', mode: 'single', roundsCompleted: 0 })
    expect(s.push(finish, 2500).kind).toBe('measuring')
    expect(s.push(temp, 2501).kind).toBe('measuring')
    expect(s.push(coffee, 2502)).toEqual({
      kind: 'complete', result: { mode: 'single', tdsPercent: 8.11, receivedAtMs: 2502,
        samples: [{ tdsPercent: 8.11, sampleTemperature: { value: 17.9, unit: 'C' }, refractiveIndex: 1.34741 }] },
    })
  })
  it('retains a partial frame across notifications and validates a coalesced sequence', () => {
    const s = createR2MeasurementSession(100)
    expect(s.push(start.slice(0, 4), 101)).toEqual({ kind: 'waiting' })
    expect(s.push(join(start.slice(4), finish, temp, coffee), 2502).kind).toBe('complete')
  })
  it('requires all average rounds and final status 6; uses reported final average', () => {
    const s = createR2MeasurementSession(100)
    s.push(averageStart, 101)
    expect(s.push(join(...roundOne), 3000)).toEqual({ kind: 'measuring', mode: 'average', roundsCompleted: 1, totalRounds: 3 })
    expect(s.push(join(...round(2)), 6000).kind).toBe('measuring')
    expect(s.push(join(...round(3)), 9000)).toEqual({ kind: 'measuring', mode: 'average', roundsCompleted: 3, totalRounds: 3 })
    const state = s.push(averageFinish, 11200)
    expect(state).toMatchObject({ kind: 'complete', result: { mode: 'average', tdsPercent: 8.15, receivedAtMs: 11200 } })
    if (state.kind !== 'complete') throw Error('missing completed result')
    expect(state.result.samples.map(sample => sample.tdsPercent)).toEqual([8.14, 8.15, 8.15])
    expect(state.result).not.toHaveProperty('refractiveIndex')
    expect(state.result).not.toHaveProperty('sampleTemperature')
  })
  it.each([
    { frames: [finish, temp, coffee], label: 'joined mid-single' },
    { frames: [...roundOne, averageFinish], label: 'joined mid-average' },
    { frames: [start, coffee], label: 'missing finish and temperature' },
    { frames: [start, finish, coffee], label: 'missing temperature' },
    { frames: [start, finish, temp, temp, coffee], label: 'duplicate temperature' },
    { frames: [start, start, finish, temp, coffee], label: 'duplicate start' },
    { frames: [averageStart, ...roundOne, averageFinish], label: 'early average finish' },
    { frames: [averageStart, ...roundOne, ...round(3), averageFinish], label: 'skipped round' },
    { frames: [averageStart, ...roundOne, ...roundOne], label: 'duplicate round' },
    { frames: [averageStart, ...roundOne, ...round(2, 4)], label: 'changing total' },
    { frames: [averageStart, roundOne[0], roundOne[1], roundOne[2], roundOne[4]], label: 'missing running average' },
    { frames: [averageStart, ...roundOne, ...round(2), ...round(3), ...round(3)], label: 'extra round' },
    { frames: [start, finish, temp, frame(2, [2, 0, 0, 0, 2, 8, 0xb3])], label: 'calibration' },
    { frames: [start, frame(0, [0, 7, 0])], label: 'unsupported loop' },
    { frames: [start, frame(0, [9])], label: 'unsupported packet' },
    { frames: [start, averageStart], label: 'mixed modes' },
    { frames: [start, finish, temp, coffee, start], label: 'trailing start in same notification' },
    { frames: [start, finish, temp, coffee, start.slice(0, 2)], label: 'trailing incomplete frame' },
  ])('fails closed: $label', ({ frames }) => {
    const s = createR2MeasurementSession(100)
    expect(s.push(join(...frames), 200)).toEqual({ kind: 'failed', reason: 'protocol' })
    expect(s.push(join(start, finish, temp, coffee), 300)).toEqual({ kind: 'failed', reason: 'protocol' })
  })
  it.each([negative, frame(0, [2, 0, 0, 0, 2, 8, 0xb3]), frame(0, [2, 0x0b, 0xb9, 0, 2, 8, 0xb3])])('rejects non-beverage raw concentration %#', raw => {
    const s = createR2MeasurementSession(100)
    expect(s.push(join(start, finish, temp, raw), 200)).toEqual({ kind: 'failed', reason: 'concentration' })
  })
  it('rejects an error even if the same notification contains a complete result', () => {
    const s = createR2MeasurementSession(100)
    expect(s.push(join(start, error), 101)).toEqual({ kind: 'failed', reason: 'device' })
    const t = createR2MeasurementSession(100)
    expect(t.push(join(start, finish, temp, coffee, error), 2502)).toEqual({ kind: 'failed', reason: 'device' })
  })
  it('rejects corrupt frames without accepting a preceding complete sequence', () => {
    const s = createR2MeasurementSession(100)
    const bad = start.slice(); bad[bad.length - 1] ^= 1
    expect(s.push(join(start, finish, temp, coffee, bad), 2502)).toEqual({ kind: 'failed', reason: 'protocol' })
  })
  it('times out at the fixed 120s deadline, not at an extendable packet deadline', () => {
    const s = createR2MeasurementSession(100)
    expect(s.tick(120099).kind).toBe('waiting')
    expect(s.tick(120100)).toEqual({ kind: 'failed', reason: 'timeout' })
    expect(s.push(join(start, finish, temp, coffee), 120101)).toEqual({ kind: 'failed', reason: 'timeout' })
    const t = createR2MeasurementSession(100)
    t.push(start, 119999)
    expect(t.push(join(finish, temp, coffee), 120100)).toEqual({ kind: 'failed', reason: 'timeout' })
  })
  it('rejects invalid clocks and regressing receipt timestamps', () => {
    for (const invalid of [-1, NaN, Infinity, 0.1, Number.MAX_SAFE_INTEGER]) {
      expect(createR2MeasurementSession(invalid).getState()).toEqual({ kind: 'failed', reason: 'clock' })
    }
    const s = createR2MeasurementSession(100)
    s.push(start, 110)
    expect(s.push(finish, 109)).toEqual({ kind: 'failed', reason: 'clock' })
  })
  it('abort clears partial state and completed result; late packets cannot restart', () => {
    const s = createR2MeasurementSession(100)
    s.push(start.slice(0, 4), 101)
    expect(s.abort()).toEqual({ kind: 'failed', reason: 'aborted' })
    expect(s.push(join(start, finish, temp, coffee), 2502)).toEqual({ kind: 'failed', reason: 'aborted' })
    const t = createR2MeasurementSession(100)
    const done = t.push(join(start, finish, temp, coffee), 2502)
    expect(done.kind).toBe('complete')
    expect(t.push(join(start, finish, temp, coffee), 5000)).toEqual(done)
    expect(t.abort()).toEqual({ kind: 'failed', reason: 'aborted' })
    expect(t.getState()).toEqual({ kind: 'failed', reason: 'aborted' })
  })
})

describe('R2 beverage evidence bounds (synthetic checksum-valid packets)', () => {
  const reading = (cmd: number, rawRi: number) => frame(cmd, [2, 0, 138,
    (rawRi >>> 24) & 255, (rawRi >>> 16) & 255, (rawRi >>> 8) & 255, rawRi & 255])
  it.each([0, 133298, 138661, 0xffffffff])('rejects invalid single RI %s before publishing a candidate', rawRi => {
    const s = createR2MeasurementSession(100)
    expect(s.push(join(start, finish, temp, reading(0, rawRi)), 200)).toEqual({ kind: 'failed', reason: 'protocol' })
  })
  it.each([0, 133298, 138661])('rejects invalid average round RI %s', rawRi => {
    const s = createR2MeasurementSession(100)
    expect(s.push(join(averageStart, roundOne[0], roundOne[1], reading(1, rawRi)), 200))
      .toEqual({ kind: 'failed', reason: 'protocol' })
  })
  it.each([133299, 138660])('retains the declared RI endpoint %s without rounding', rawRi => {
    const s = createR2MeasurementSession(100)
    expect(s.push(join(start, finish, temp, reading(0, rawRi)), 200)).toMatchObject({
      kind: 'complete', result: { samples: [{ tdsPercent: 1.38, refractiveIndex: rawRi / 100000 }] },
    })
  })
})
