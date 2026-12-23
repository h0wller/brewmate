import type { WeightSampleReading } from '../types'

/** Live display only; never replace the saved journal's instrument evidence. */
export const LIVE_MAX_GAP_MS = 2000
const MAX_POINTS = 2400
const RATE_WINDOW_MS = 3000

export type LivePoint = {
  t: number
  g: number
  receivedAtMs: number
  rate: number | null
  driverId: string
  tare: number
}

export type LiveTrace = {
  segments: LivePoint[][]
  open: boolean
  lastReceipt: number | null
  count: number
  trimmed: boolean
}

export const createLiveTrace = (): LiveTrace => ({
  segments: [], open: false, lastReceipt: null, count: 0, trimmed: false,
})

export function breakLiveTrace(trace: LiveTrace) {
  trace.open = false
}

/** Only an independently observed host clock correction starts a receipt epoch.
 *  Disconnect/tare merely break the segment and retain replay protection. */
export function beginLiveReceiptEpoch(trace: LiveTrace) {
  breakLiveTrace(trace)
  trace.lastReceipt = null
}

export function appendLiveReading(trace: LiveTrace, reading: WeightSampleReading | null, t: number, now: number): boolean {
  const e = reading?.evidence
  if (!reading || !e || e.version !== 1 || e.kind !== 'instrument_reading' ||
      e.instrument?.type !== 'scale' || e.instrument.transport !== 'web_bluetooth' || typeof e.instrument.driverId !== 'string' || !e.instrument.driverId.trim() ||
      e.sourceUnit !== 'г' || typeof e.deviceStable !== 'boolean' ||
      !Number.isFinite(reading.g) || !Number.isFinite(e.deviceValueG) || !Number.isFinite(e.siteTareOffsetG) ||
      Math.abs(e.deviceValueG - e.siteTareOffsetG - reading.g) > 1e-6 ||
      !Number.isSafeInteger(e.receivedAtMs) || !Number.isFinite(now) ||
      e.receivedAtMs > now || now - e.receivedAtMs > LIVE_MAX_GAP_MS ||
      !Number.isFinite(t) || t < 0) {
    breakLiveTrace(trace)
    return false
  }
  const last = trace.segments.at(-1)?.at(-1)
  if (trace.lastReceipt !== null && e.receivedAtMs <= trace.lastReceipt) {
    // Replayed site-tare updates share an old receipt. Never append them as real samples.
    if (e.receivedAtMs < trace.lastReceipt || !last || last.g !== reading.g || last.tare !== e.siteTareOffsetG) breakLiveTrace(trace)
    return false
  }
  trace.lastReceipt = e.receivedAtMs
  if (!trace.open || !last || last.driverId !== e.instrument.driverId ||
      last.tare !== e.siteTareOffsetG || t <= last.t || e.receivedAtMs - last.receivedAtMs > LIVE_MAX_GAP_MS) {
    trace.segments.push([])
  }
  const segment = trace.segments.at(-1)!
  // Coalesce sub-100ms display points without synthesizing receipt times.
  if (segment.length && e.receivedAtMs - segment.at(-1)!.receivedAtMs < 100) return false
  const earliest = segment.find(p => p.receivedAtMs >= e.receivedAtMs - RATE_WINDOW_MS)
  const span = earliest ? e.receivedAtMs - earliest.receivedAtMs : 0
  const rate = earliest && span >= 1000 ? (reading.g - earliest.g) * 1000 / span : null
  segment.push({ t, g: reading.g, receivedAtMs: e.receivedAtMs, rate,
    driverId: e.instrument.driverId, tare: e.siteTareOffsetG })
  trace.open = true
  trace.count++
  // Bound memory during unusually long sessions; clearly disclose omitted oldest points.
  if (trace.count > MAX_POINTS) {
    trace.segments[0].shift()
    if (!trace.segments[0].length) trace.segments.shift()
    trace.count--
    trace.trimmed = true
  }
  return true
}

export type LiveTraceStatus = { fresh: boolean; g: number | null; rate: number | null }
export const noLiveReading: LiveTraceStatus = { fresh: false, g: null, rate: null }

export function liveTraceStatus(trace: LiveTrace, now: number): LiveTraceStatus {
  const latest = trace.segments.at(-1)?.at(-1)
  const fresh = !!latest && trace.open && now >= latest.receivedAtMs && now - latest.receivedAtMs <= LIVE_MAX_GAP_MS
  return fresh ? { fresh: true, g: latest.g, rate: latest.rate } : noLiveReading
}

/** A render snapshot owns its arrays; the notification handler owns the mutable trace. */
export const copyLiveTrace = (trace: LiveTrace): LiveTrace => ({ ...trace, segments: trace.segments.map(s => s.slice()) })
