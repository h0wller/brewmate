import { describe, it, expect } from 'vitest'
import type { WeightSample } from '../../src/types'
import { compareSeries, compareTraces, type Trace } from './compare'

const steps = [{ duration: 4, pourTo: 100 }, { duration: 4, pourTo: 200 }]
const sample = (t: number, g: number, receipt = 10000 + t * 1000): WeightSample => ({
  t, g, evidence: { version: 1, kind: 'instrument_reading',
    instrument: { type: 'scale', transport: 'web_bluetooth', driverId: 'fixture' },
    sourceUnit: 'г', deviceValueG: g, siteTareOffsetG: 0, deviceStable: true,
    receivedAtMs: receipt },
})
const trace = (values: number[], interval = 1): Trace => ({
  cupKey: 'a', lotKey: 'fixture-lot', conditionsKey: 'same-confirmed-conditions', planRevision: 'fixture-plan-v1', method: 'switch',
  placement: 'whole-setup', scaleKey: 'fixture-scale', noTareConfirmed: true,
  samples: values.map((g, i) => sample(i * interval, g)),
})
const a = () => trace([0, 25, 50, 75, 100, 125, 150, 175, 200])
const b = () => ({ ...trace([0, 20, 40, 60, 80, 110, 140, 170, 200]), cupKey: 'b' })

describe('isolated curve observation comparison', () => {
  it('distinguishes the same final mass, but different scheduled windows', () => {
    const result = compareTraces(a(), b(), steps, 1)
    expect(result.reason).toBeNull()
    expect(result.alignment).toBe('scheduled-time-windows-only')
    expect(result.windows.map(w => w.differenceG)).toEqual([-20, 20])
    expect(result.windows[0].meanMassChangesGPerS).toEqual([25, 20])
    expect(result.windows[0].coveredS).toEqual([4, 4])
    expect(result.windows[0].rangeG).toEqual([80, 100])
    expect(result.windows[0].comparableCups).toBe(2)
  })
  it('does not conflate observed span, final weight and brew completion', () => {
    const late = { ...trace([0, 20, 40, 60, 80, 100, 120, 140, 160, 180, 200]), cupKey: 'b' }
    const result = compareTraces(a(), late, steps, 1)
    expect(result.traces.map(t => t.observationSpanS)).toEqual([8, 10])
    expect(result.traces.map(t => t.raw.at(-1)?.g)).toEqual([200, 200])
    expect(result.windows.map(w => w.differenceG)).toEqual([-20, -20])
  })
  it('rejects conflicting duplicate notifications and inconsistent raw mass', () => {
    const x = a()
    x.samples = [sample(0, 0), sample(1, 25), sample(2, 30, 11000)]
    expect(compareTraces(x, b(), steps, 1).reason).toBe('conflicting-receipt')
    x.samples = [sample(0, 0), { ...sample(1, 25), g: 200 }]
    expect(compareTraces(x, b(), steps, 1).reason).toBe('missing-or-invalid-evidence')
  })
  it('does not count the same notification as another observation or bridge the outage', () => {
    const x = a()
    x.samples = [sample(0, 0), sample(1, 25), sample(2, 25, 11000), sample(3, 25, 11000),
      sample(4, 100), ...x.samples.slice(5)]
    const result = compareTraces(x, b(), steps, 1)
    expect(result.traces[0].repeatedNotifications).toBe(2)
    expect(result.windows[0].coveredS[0]).toBe(1)
    expect(result.windows[0].differenceG).toBeNull()
    expect(result.windows[1].differenceG).toBe(20)
  })
  it('does not bridge a host receipt gap even when timer samples look close', () => {
    const x = a()
    x.samples = x.samples.map((s, i) => sample(s.t, s.g, 10000 + i * 2000))
    const result = compareTraces(x, b(), steps, 1)
    expect(result.windows[0].coveredS[0]).toBe(0)
    expect(result.windows[0].differenceG).toBeNull()
  })
  it('treats a downsampled or slower trace conservatively under the same acquisition policy', () => {
    const x = trace([0, 50, 100, 150, 200], 2)
    expect(compareTraces(x, b(), steps, 1).windows[0].differenceG).toBeNull()
    expect(compareTraces(x, b(), steps, 2).windows[0].differenceG).toBe(-20)
  })
  it('leaves legacy traces visible, but gives no quantitative comparisons', () => {
    const x = { ...a(), samples: a().samples.map(({ t, g }) => ({ t, g })) }
    const result = compareTraces(x, b(), steps, 1)
    expect(result.reason).toBe('missing-or-invalid-evidence')
    expect(result.traces[0].raw).toHaveLength(9)
    expect(result.windows.every(w => w.differenceG === null)).toBe(true)
  })
  it.each([
    { placement: 'unknown' }, { placement: 'receiver' }, { placement: 'kettle' },
    { noTareConfirmed: false }, { scaleKey: 'other-scale' }, { lotKey: undefined },
    { planRevision: 'other-plan' }, { method: 'v60' }, { cupKey: 'a' }, { conditionsKey: undefined },
  ] satisfies Partial<Trace>[])('refuses mismatched/unconfirmed context %j', change => {
    const result = compareTraces(a(), { ...b(), ...change }, steps, 1)
    expect(result.reason).toBe('unconfirmed-or-different-context')
    expect(result.windows.every(w => w.massChangesG.every(g => g === null))).toBe(true)
  })
  it('does not label receiver mass as inflow or kettle mass as beverage', () => {
    const x = { ...a(), placement: 'receiver' as const }
    expect(compareTraces(x, { ...b(), placement: 'receiver' }, steps, 1).placement).toBe('receiver')
    const y = { ...a(), placement: 'kettle' as const, samples: a().samples.map(s => sample(s.t, 200 - s.g)) }
    const report = compareTraces(y, { ...y, cupKey: 'b' }, steps, 1)
    expect(report.windows[0].massChangesG).toEqual([-100, -100])
    expect(report.traces[0].extraction).toBeNull()
  })
  it('refuses a change of tare, invalid unit or driver', () => {
    for (const change of [{ siteTareOffsetG: 10 }, { sourceUnit: 'oz' }, { receivedAtMs: 1 }]) {
      const x = a()
      x.samples = x.samples.map((s, i) => i === 4 ? { ...s, evidence: { ...s.evidence!, ...change } } as WeightSample : s)
      expect(compareTraces(x, b(), steps, 1).windows[0].differenceG).toBeNull()
    }
    const y = b()
    y.samples = y.samples.map(s => ({ ...s, evidence: { ...s.evidence!, instrument: { ...s.evidence!.instrument, driverId: 'other' } } }))
    expect(compareTraces(a(), y, steps, 1).reason).toBe('different-driver')
  })
  it('uses the existing cup calculator and never substitutes the last scale sample for beverage mass', () => {
    const measurement = { version: 1, selectedReadingIndex: 0,
      readings: [{ source: 'manual', instrument: 'difluid-r2', tdsPercent: 1.26, recordedAtMs: 1 }],
      actualDryDose: { grams: 12, source: 'user_reported', recordedAtMs: 1 },
      beverageMass: { grams: 170, source: 'user_reported', recordedAtMs: 1 } }
    const report = compareTraces({ ...a(), confirmedMeasurement: measurement, tasteNote: 'synthetic' },
      { ...b(), confirmedMeasurement: { ...measurement, beverageMass: undefined } }, steps, 1)
    expect(report.traces[0].extraction?.yieldPercent).toBeCloseTo(17.85)
    expect(report.traces[1].extraction).toBeNull()
    expect(report.traces[1].tds?.percent).toBe(1.26)
    expect(report.traces[0].tasteNote).toBe('synthetic')
  })
  it('rejects invalid experiment intervals and does not invent a zero for absent samples', () => {
    expect(() => compareTraces(a(), b(), steps, 0)).toThrow()
    expect(() => compareTraces(a(), b(), [{ duration: 0, pourTo: 2 }], 1)).toThrow()
    const result = compareTraces({ ...a(), samples: [] }, b(), steps, 1)
    expect(result.windows[0].massChangesG[0]).toBeNull()
    expect(result.windows[0].differenceG).toBeNull()
  })
  it('refuses a single-observation trace with an explicit reason and no quantitative result', () => {
    const single = { ...a(), samples: [sample(0, 0)] }
    const result = compareTraces(single, b(), steps, 1)
    expect(result.reason).toBe('insufficient-observations')
    expect(result.traces[0].observationSpanS).toBeNull()
    expect(result.traces[0].raw).toHaveLength(1)
    for (const w of result.windows) {
      expect(w.massChangesG).toEqual([null, null])
      expect(w.meanMassChangesGPerS).toEqual([null, null])
      expect(w.differenceG).toBeNull()
      expect(w.rangeG).toBeNull()
      expect(w.comparableCups).toBe(0)
    }
  })
})

const c = () => ({ ...trace([0, 30, 60, 90, 120, 140, 160, 180, 200]), cupKey: 'c' })
describe('same-condition repeated-cup series', () => {
  it('describes three complete cups with the same final mass, no quality ranking', () => {
    const r=compareSeries([a(),b(),c()],steps,1)
    expect(r.reason).toBeNull()
    expect(r.totalCups).toBe(3)
    expect(r.windows.map(w=>w.massChangesG)).toEqual([[100,80,120],[100,120,80]])
    expect(r.windows.map(w=>w.medianG)).toEqual([100,100])
    expect(r.windows.map(w=>w.rangeG)).toEqual([[80,120],[80,120]])
    expect(r.windows.map(w=>w.spreadG)).toEqual([40,40])
    expect(r.windows[0].coveredCups).toBe(3)
    expect(r.windows[0].missingCupIndices).toEqual([])
  })
  it('median and spread are invariant to order of cups', () => {
    const first=compareSeries([a(),b(),c()],steps,1),reordered=compareSeries([c(),a(),b()],steps,1)
    expect(reordered.windows.map(w=>[w.medianG,w.rangeG,w.spreadG])).toEqual(first.windows.map(w=>[w.medianG,w.rangeG,w.spreadG]))
  })
  it('does not present a full-cohort estimate for a subset with missing coverage', () => {
    const incomplete=c();incomplete.samples=incomplete.samples.filter(s=>s.t!==2)
    const r=compareSeries([a(),b(),incomplete],steps,1)
    expect(r.reason).toBeNull()
    expect(r.windows[0].massChangesG).toEqual([100,80,null])
    expect(r.windows[0].coveredCups).toBe(2)
    expect(r.windows[0].missingCupIndices).toEqual([2])
    expect(r.windows[0].medianG).toBeNull();expect(r.windows[0].rangeG).toBeNull();expect(r.windows[0].spreadG).toBeNull()
    expect(r.windows[1].coveredCups).toBe(3);expect(r.windows[1].spreadG).toBe(40)
  })
  it('never counts a cup twice even if neither duplicate is the first one', () => {
    const r=compareSeries([a(),b(),{...c(),cupKey:'b'}],steps,1)
    expect(r.reason).toBe('duplicate-cup');expect(r.windows[0].rangeG).toBeNull()
  })
  it('keeps changed grind/other condition separated instead of comparing A and B', () => {
    const r=compareSeries([a(),b(),{...c(),conditionsKey:'other'}],steps,1)
    expect(r.reason).toBe('unconfirmed-or-different-context');expect(r.windows[0].massChangesG).toEqual([null,null,null])
  })
  it('an invalid evidence member blocks the group rather than dropping it', () => {
    const invalid={...c(),samples:c().samples.map(({t,g})=>({t,g}))}
    const r=compareSeries([a(),b(),invalid],steps,1)
    expect(r.reason).toBe('missing-or-invalid-evidence');expect(r.cups[2].evidenceReason).toBe('missing-or-invalid-evidence');expect(r.windows[0].coveredCups).toBe(0)
  })
  it('retains signed kettle mass and never infers brew extraction', () => {
    const kettle=(t:Trace)=>({...t,placement:'kettle' as const,samples:t.samples.map(s=>sample(s.t,200-s.g))})
    const r=compareSeries([kettle(a()),kettle(b()),kettle(c())],steps,1)
    expect(r.placement).toBe('kettle');expect(r.windows[0].rangeG).toEqual([-120,-80]);expect(r.windows[0].medianG).toBe(-100);expect(r.cups.every(t=>t.extraction===null)).toBe(true)
  })
  it('requires at least two cups and predeclared valid windows', () => {
    expect(()=>compareSeries([a()],steps,1)).toThrow();expect(()=>compareSeries([a(),b()],steps,0)).toThrow()
  })
  it('same two cups agree with pair and complete zero remains a measured zero', () => {
    expect(compareSeries([a(),b()],steps,1).windows[0].rangeG).toEqual(compareTraces(a(),b(),steps,1).windows[0].rangeG)
    const flat={...trace(Array(9).fill(0)),cupKey:'flat'};const r=compareSeries([flat,{...flat,cupKey:'flat-2'}],steps,1)
    expect(r.windows[0].spreadG).toBe(0);expect(r.windows[0].medianG).toBe(0)
  })
})
