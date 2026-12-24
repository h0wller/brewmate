import { describe, expect, it } from 'vitest'
import { appendLiveReading, beginLiveReceiptEpoch, breakLiveTrace, createLiveTrace, liveTraceStatus } from './liveTrace'
import type { WeightSampleReading } from '../types'

const reading = (g: number, ms: number, tare = 0, driver = 'futula'): WeightSampleReading => ({
  g, evidence: { version: 1, kind: 'instrument_reading', instrument: { type: 'scale', transport: 'web_bluetooth', driverId: driver },
    sourceUnit: 'г', deviceValueG: g + tare, siteTareOffsetG: tare, deviceStable: true, receivedAtMs: ms },
})

describe('live trace uses actual receipt timing', () => {
  it('uses only distinct valid received gram packets, yields signed mass rate after one second', () => {
    const trace = createLiveTrace()
    appendLiveReading(trace, reading(20, 1000), 0.1, 1000)
    appendLiveReading(trace, reading(16, 1500), 0.8, 1500)
    expect(liveTraceStatus(trace, 1500)).toEqual({ fresh: true, g: 16, rate: null })
    appendLiveReading(trace, reading(12, 2000), 1.8, 2000)
    expect(liveTraceStatus(trace, 2000)).toEqual({ fresh: true, g: 12, rate: -8 })
    // An identical receipt time is not a new real reading (site tare or sampler replay).
    appendLiveReading(trace, reading(12, 2000), 2.2, 2200)
    expect(trace.segments.flat()).toHaveLength(3)
    expect(liveTraceStatus(trace, 4001)).toEqual({ fresh: false, g: null, rate: null })
  })

  it('never draws bridges over gaps, disconnect, tare changes, invalid units or driver changes', () => {
    const trace = createLiveTrace()
    const put = (g: number, ms: number, tare = 0, driver?: string) =>
      appendLiveReading(trace, reading(g, ms, tare, driver), ms / 1000, ms)
    put(1, 1000); put(3, 2000)
    put(8, 5000) // gap
    expect(trace.segments.map(s => s.length)).toEqual([2, 1])
    expect(liveTraceStatus(trace, 5000).rate).toBeNull()
    breakLiveTrace(trace) // disconnect
    put(9, 5500); put(10, 6000, 9) // site tare changed
    breakLiveTrace(trace) // unknown unit / device command
    put(2, 6500); put(3, 7000, 0, 'other')
    expect(trace.segments.map(s => s.length)).toEqual([2, 1, 1, 1, 1, 1])
    expect(trace.segments.slice(1).flat().every(p => p.rate === null)).toBe(true)
  })

  it('rejects invalid evidence, receipt clock rollback/future time and inconsistent mass', () => {
    const trace = createLiveTrace()
    appendLiveReading(trace, { g: 20 }, 1, 1000)
    appendLiveReading(trace, reading(20, 1000), 1, 5000)
    appendLiveReading(trace, reading(20, 4000), 1, 3000)
    const inconsistent = reading(20, 3000)
    inconsistent.evidence!.deviceValueG = 50
    appendLiveReading(trace, inconsistent, 2, 3000)
    expect(trace.segments).toEqual([])
    appendLiveReading(trace, reading(10, 5000), 5, 5000)
    appendLiveReading(trace, reading(12, 4900), 5.2, 5000)
    expect(trace.segments.flat()).toHaveLength(1)
    expect(liveTraceStatus(trace, 5000).fresh).toBe(false)
  })

  it('only a new observed clock epoch permits lower wall receipts, preserving prior segments and replay rejection', () => {
    const trace = createLiveTrace()
    appendLiveReading(trace, reading(5, 8000), 1, 8000)
    appendLiveReading(trace, reading(10, 9000), 2, 9000)
    breakLiveTrace(trace) // ordinary disconnect/tare does not reset monotonic protection
    expect(appendLiveReading(trace, reading(20, 2000), 2.5, 2000)).toBe(false)
    beginLiveReceiptEpoch(trace)
    expect(liveTraceStatus(trace, 2000)).toEqual({ fresh: false, g: null, rate: null })
    expect(appendLiveReading(trace, reading(20, 2000), 2.5, 2000)).toBe(true)
    expect(liveTraceStatus(trace, 2000).rate).toBeNull()
    expect(appendLiveReading(trace, reading(25, 3000), 3.5, 3000)).toBe(true)
    expect(liveTraceStatus(trace, 3000)).toEqual({ fresh: true, g: 25, rate: 5 })
    expect(appendLiveReading(trace, reading(999, 3000), 4, 3100)).toBe(false)
    expect(trace.segments.map(segment => segment.map(point => point.receivedAtMs))).toEqual([[8000, 9000], [2000, 3000]])
    expect(liveTraceStatus(trace, 3100).fresh).toBe(false)
  })

})
