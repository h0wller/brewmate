import { createR2FrameStream, decodeR2Packet } from './difluidR2'
import type { R2Packet } from './difluidR2'
import { isR2BeverageTds, isR2NativeSample } from './difluidR2Evidence'

/** One-shot, explicitly armed measurement session. No device I/O or persistence. */
export type R2Sample = Readonly<{
  tdsPercent: number
  sampleTemperature: Readonly<{ value: number; unit: 'C' | 'F' }>
  refractiveIndex: number
}>
export type R2Result = Readonly<{
  mode: 'single' | 'average'
  tdsPercent: number
  samples: readonly R2Sample[]
  receivedAtMs: number
}>
export type R2SessionState =
  | { kind: 'waiting' }
  | { kind: 'measuring'; mode: 'single' | 'average'; roundsCompleted: number; totalRounds?: number }
  | { kind: 'complete'; result: R2Result }
  | { kind: 'failed'; reason: 'protocol' | 'device' | 'concentration' | 'timeout' | 'clock' | 'aborted' }
type Phase = 'start' | 'singleFinish' | 'singleTemperature' | 'singleReading' |
  'averageNext' | 'roundTemperature' | 'roundReading' | 'roundAverage' | 'roundProgress'
type Temperature = Extract<R2Packet, { kind: 'temperature' }>
type Reading = Extract<R2Packet, { kind: 'reading' }>
type Failure = Extract<R2SessionState, { kind: 'failed' }>['reason']

export const R2_SESSION_TIMEOUT_MS = 120_000
const validClock = (value: number) => Number.isSafeInteger(value) && value >= 0

/**
 * One arm accepts exactly one complete documented sequence. Construct only after
 * the adapter has verified the device and finished its information exchange;
 * only forward notifications from that connection generation. A fresh object
 * (and transport fence) is required for every new arm.
 *
 * Receipt/arm times are caller-supplied, nondecreasing integer milliseconds.
 * The caller schedules tick at the fixed deadline and aborts on disconnect,
 * unmount, cup change or cancellation. No packet restarts a terminal session.
 * The result is a protocol-complete candidate, not an authenticated or saved
 * measurement. No device I/O, automatic persistence, or calibration.
 */
export function createR2MeasurementSession(armedAtMs: number): {
  getState: () => R2SessionState
  push: (chunk: Uint8Array, receivedAtMs: number) => R2SessionState
  tick: (nowMs: number) => R2SessionState
  abort: () => R2SessionState
} {
  const stream = createR2FrameStream()
  const deadline = armedAtMs + R2_SESSION_TIMEOUT_MS
  let lastAt = armedAtMs
  let state: R2SessionState = Object.freeze({ kind: 'waiting' })
  let phase: Phase = 'start'
  let bufferedBytes = 0
  let temperature: Temperature | undefined
  let roundSample: R2Sample | undefined
  let runningAverage: number | undefined
  let totalRounds: number | undefined
  const samples: R2Sample[] = []

  const publish = (next: R2SessionState): R2SessionState => {
    state = Object.freeze(next)
    return state
  }
  const terminal = () => state.kind === 'complete' || state.kind === 'failed'
  const clearPartial = () => {
    stream.reset()
    bufferedBytes = 0
    temperature = undefined
    roundSample = undefined
    runningAverage = undefined
    totalRounds = undefined
    samples.length = 0
  }
  const fail = (reason: Failure): R2SessionState => {
    clearPartial()
    return publish({ kind: 'failed', reason })
  }
  if (!validClock(armedAtMs) || !validClock(deadline)) fail('clock')

  const tick = (nowMs: number): R2SessionState => {
    if (terminal()) return state
    if (!validClock(nowMs) || nowMs < lastAt) return fail('clock')
    if (nowMs >= deadline) return fail('timeout')
    lastAt = nowMs
    return state
  }
  const progress = (mode: 'single' | 'average') => publish({
    kind: 'measuring', mode, roundsCompleted: samples.length,
    ...(totalRounds === undefined ? {} : { totalRounds }),
  })
  const sampleOf = (reading: Reading, temp: Temperature): R2Sample => Object.freeze({
    tdsPercent: reading.tdsPercent,
    sampleTemperature: Object.freeze({ value: temp.sample, unit: temp.unit }),
    refractiveIndex: reading.refractiveIndex,
  })
  const complete = (mode: 'single' | 'average', tdsPercent: number) => publish({
    kind: 'complete',
    result: Object.freeze({
      mode, tdsPercent, receivedAtMs: lastAt, samples: Object.freeze([...samples]),
    }),
  })

  function accept(packet: R2Packet): R2SessionState {
    if (terminal()) return fail('protocol')
    switch (phase) {
      case 'start':
        if (packet.kind === 'status' && packet.mode === 'single' && packet.code === 11) {
          phase = 'singleFinish'
          return progress('single')
        }
        if (packet.kind === 'status' && packet.mode === 'average' && packet.code === 4) {
          phase = 'averageNext'
          return progress('average')
        }
        break
      case 'singleFinish':
        if (packet.kind === 'status' && packet.mode === 'single' && packet.code === 0) {
          phase = 'singleTemperature'
          return state
        }
        break
      case 'singleTemperature':
        if (packet.kind === 'temperature' && packet.mode === 'single') {
          temperature = packet
          phase = 'singleReading'
          return state
        }
        break
      case 'singleReading':
        if (packet.kind === 'reading' && packet.mode === 'single' && temperature) {
          if (!isR2BeverageTds(packet.tdsPercent)) return fail('concentration')
          const sample = sampleOf(packet, temperature)
          if (!isR2NativeSample(sample)) return fail('protocol')
          samples.push(sample)
          return complete('single', packet.tdsPercent)
        }
        break
      case 'averageNext':
        if (packet.kind === 'status' && packet.mode === 'average') {
          if (packet.code === 6 && totalRounds !== undefined && samples.length === totalRounds &&
              runningAverage !== undefined) return complete('average', runningAverage)
          if (packet.code === 5 && (totalRounds === undefined || samples.length < totalRounds)) {
            temperature = undefined
            roundSample = undefined
            runningAverage = undefined
            phase = 'roundTemperature'
            return state
          }
        }
        break
      case 'roundTemperature':
        if (packet.kind === 'temperature' && packet.mode === 'average') {
          temperature = packet
          phase = 'roundReading'
          return state
        }
        break
      case 'roundReading':
        if (packet.kind === 'reading' && packet.mode === 'average' && temperature) {
          if (!isR2BeverageTds(packet.tdsPercent)) return fail('concentration')
          roundSample = sampleOf(packet, temperature)
          if (!isR2NativeSample(roundSample)) return fail('protocol')
          phase = 'roundAverage'
          return state
        }
        break
      case 'roundAverage':
        if (packet.kind === 'running-average') {
          if (!isR2BeverageTds(packet.tdsPercent)) return fail('concentration')
          runningAverage = packet.tdsPercent
          phase = 'roundProgress'
          return state
        }
        break
      case 'roundProgress':
        if (packet.kind === 'average-progress' && roundSample && runningAverage !== undefined &&
            packet.round === samples.length + 1 &&
            (totalRounds === undefined || packet.total === totalRounds)) {
          totalRounds = packet.total
          samples.push(roundSample)
          phase = 'averageNext'
          return progress('average')
        }
        break
    }
    // Includes calibration, unknown/unsupported loop or keepalive statuses,
    // a mid-measurement join, skipped/duplicate/out-of-order and mixed modes.
    return fail('protocol')
  }

  return {
    getState: () => state,
    tick,
    abort: () => fail('aborted'),
    push(chunk, receivedAtMs) {
      tick(receivedAtMs)
      if (terminal()) return state
      const { frames, invalid } = stream.push(chunk)
      if (invalid) return fail('protocol')
      bufferedBytes += chunk.length - frames.reduce((sum, frame) => sum + frame.length, 0)
      const packets = frames.map(decodeR2Packet)
      // Do not publish a completed result from a coalesced notification that
      // also carries a device error or a malformed/unsupported action packet.
      if (packets.some(packet => packet?.kind === 'device-error' || packet?.kind === 'unknown-device-error')) {
        return fail('device')
      }
      if (packets.some(packet => packet === null)) return fail('protocol')
      for (const packet of packets) {
        if (!packet) return fail('protocol')
        const next = accept(packet)
        if (next.kind === 'failed') return next
      }
      const result = state as R2SessionState
      if (result.kind === 'complete') {
        // A trailing unfinished frame prevents safe acceptance of this batch.
        if (bufferedBytes !== 0) return fail('protocol')
        clearPartial()
      }
      return state
    },
  }
}
