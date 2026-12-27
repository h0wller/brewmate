import { coveredStepStats } from '../../src/brewlog/curve'
import { calculateCupExtraction, readExtractionMeasurement } from '../../src/extraction/measurement'
import type { BrewStep, WeightSample } from '../../src/types'

type Placement = 'whole-setup' | 'receiver' | 'kettle' | 'unknown'
/** Explicit observations supplied to the experiment, never inferred from old logs. */
export interface Trace {
  cupKey?: string
  lotKey?: string
  /** Operator-confirmed same water, grind, dose and temperature; not a derived hash. */
  conditionsKey?: string
  planRevision?: string
  method: 'v60' | 'switch'
  placement: Placement
  scaleKey?: string
  noTareConfirmed: boolean
  samples: readonly WeightSample[]
  /** Only a measurement already associated with this cup by the caller. */
  confirmedMeasurement?: unknown
  tasteNote?: string
}

type Point = Pick<WeightSample, 't' | 'g'>
interface Observations {
  points: Point[]
  repeated: number
  reason: string | null
}

function observations(trace: Trace): Observations {
  const points: Point[] = []
  let previous: WeightSample | undefined
  let repeated = 0
  const fail = (reason: string): Observations => ({ points, repeated, reason })
  for (const sample of trace.samples) {
    if (!sample || !Number.isFinite(sample.t) || sample.t < 0 ||
        !Number.isFinite(sample.g) || (previous && sample.t <= previous.t)) return fail('invalid-time-or-mass')
    const e = sample.evidence
    if (!e || e.version !== 1 || e.kind !== 'instrument_reading' ||
        e.instrument?.type !== 'scale' || e.instrument.transport !== 'web_bluetooth' ||
        typeof e.instrument.driverId !== 'string' || !e.instrument.driverId.trim() ||
        typeof e.deviceStable !== 'boolean' || e.sourceUnit !== 'г' ||
        !Number.isSafeInteger(e.receivedAtMs) || e.receivedAtMs < 0 ||
        !Number.isFinite(e.siteTareOffsetG) || !Number.isFinite(e.deviceValueG) ||
        sample.g !== Math.round((e.deviceValueG - e.siteTareOffsetG) * 10) / 10) return fail('missing-or-invalid-evidence')
    const prev = previous?.evidence
    if (prev) {
      if (prev.instrument.driverId !== e.instrument.driverId ||
          prev.siteTareOffsetG !== e.siteTareOffsetG) return fail('instrument-or-tare-changed')
      if (prev.receivedAtMs > e.receivedAtMs) return fail('receipt-clock-reversed')
      if (prev.receivedAtMs === e.receivedAtMs) {
        if (previous!.g !== sample.g || prev.deviceValueG !== e.deviceValueG) return fail('conflicting-receipt')
        repeated++
        previous = sample
        continue
      }
    }
    // Preserve the first timer observation of a notification, not its later repeats.
    points.push({ t: sample.t, g: sample.g })
    previous = sample
  }
  // Fewer than two distinct observations can never cover a window: refuse
  // explicitly instead of returning a null reason with only null results.
  const reason = points.length === 0 ? 'no-observations'
    : points.length < 2 ? 'insufficient-observations' : null
  return { points, repeated, reason }
}

const knownKey = (key?: string) => typeof key === 'string' && key.trim().length > 0
function compatible(a: Trace, b: Trace): boolean {
  return (a.method === 'v60' || a.method === 'switch') && a.method === b.method &&
    knownKey(a.cupKey) && knownKey(b.cupKey) && a.cupKey !== b.cupKey &&
    knownKey(a.lotKey) && a.lotKey === b.lotKey &&
    knownKey(a.conditionsKey) && a.conditionsKey === b.conditionsKey &&
    knownKey(a.planRevision) && a.planRevision === b.planRevision &&
    knownKey(a.scaleKey) && a.scaleKey === b.scaleKey &&
    (['whole-setup', 'receiver', 'kettle'] as const).some(p => a.placement === p) &&
    a.placement === b.placement && a.noTareConfirmed === true && b.noTareConfirmed === true
}

/** Acquisition tolerance is explicitly chosen by the experimenter; not a coffee quality threshold.
 * Return seconds covered by adjacent observations, refusing to bridge long gaps.
 * Boundary interpolation and deltas are delegated to the current journal implementation. */
function windows(obs: Observations, steps: BrewStep[], maxGapS: number, receipts: Trace['samples']) {
  const points = obs.points
  // Receipt time is host clock, not the scale clock. Use it only as an additional gap veto.
  const receiptByTime = new Map(receipts.filter(s => s && Number.isFinite(s.t)).map(s => [s.t, s.evidence?.receivedAtMs]))
  return coveredStepStats(points, steps).map(stat => {
    let coveredS = 0
    for (let i = 1; i < points.length; i++) {
      const left = points[i - 1], right = points[i]
      const overlap = Math.min(stat.end, right.t) - Math.max(stat.start, left.t)
      const receiptGapS = ((receiptByTime.get(right.t) ?? NaN) - (receiptByTime.get(left.t) ?? NaN)) / 1000
      if (overlap > 0 && right.t - left.t <= maxGapS &&
          receiptGapS > 0 && receiptGapS <= maxGapS) coveredS += overlap
    }
    const duration = stat.end - stat.start
    const complete = Math.abs(coveredS - duration) <= 1e-8
    return {
      startS: stat.start, endS: stat.end,
      distinctObservations: points.filter(p => p.t >= stat.start && p.t <= stat.end).length,
      coveredS,
      massChangeG: complete && !obs.reason ? stat.actualG : null,
      meanMassChangeGPerS: complete && !obs.reason ? stat.actualRate : null,
    }
  })
}

function validateWindows(steps: BrewStep[], maxGapS: number) {
  if (!Number.isFinite(maxGapS) || maxGapS <= 0 ||
      !steps.length || steps.some(s => !Number.isFinite(s.duration) || s.duration <= 0 ||
        !Number.isFinite(s.pourTo) || s.pourTo < 0) ||
      !Number.isFinite(steps.reduce((sum, s) => sum + s.duration, 0))) throw new Error('Invalid experiment window')
}

/** Only scheduled elapsed-time windows, NOT evidence of actual valve moves or pours.
 * No comparison score, best cup, suggested grind, or causal taste inference. */
export function compareTraces(a: Trace, b: Trace, steps: BrewStep[], maxGapS: number) {
  validateWindows(steps, maxGapS)
  const first = observations(a), second = observations(b)
  const reason = !compatible(a, b) ? 'unconfirmed-or-different-context' : first.reason ?? second.reason ??
    (a.samples[0]?.evidence?.instrument.driverId !== b.samples[0]?.evidence?.instrument.driverId ? 'different-driver' : null)
  const am = windows(first, steps, maxGapS, a.samples)
  const bm = windows(second, steps, maxGapS, b.samples)
  return {
    reason,
    placement: reason ? 'unknown' : a.placement,
    alignment: 'scheduled-time-windows-only' as const,
    maxGapS,
    // Preserve raw points for visual comparison even when metadata is missing.
    traces: [a, b].map((t, i) => {
      const measurement = readExtractionMeasurement(t.confirmedMeasurement)
      const selected = measurement?.readings[measurement.selectedReadingIndex]
      return {
        raw: t.samples.filter(p => p && Number.isFinite(p.t) && Number.isFinite(p.g)).map(p => ({ t: p.t, g: p.g })),
        observationSpanS: [first, second][i].points.length >= 2
          ? [first, second][i].points.at(-1)!.t - [first, second][i].points[0].t : null,
        distinctObservations: [first, second][i].points.length,
        repeatedNotifications: [first, second][i].repeated,
        tds: selected ? { percent: selected.tdsPercent, source: selected.source, instrument: selected.instrument } : null,
        extraction: calculateCupExtraction(measurement),
        tasteNote: t.tasteNote,
      }
    }),
    windows: am.map((x, i) => {
      const y = bm[i]
      const comparable = !reason && x.massChangeG !== null && y.massChangeG !== null
      return {
        startS: x.startS, endS: x.endS,
        observations: [x.distinctObservations, y.distinctObservations],
        coveredS: [x.coveredS, y.coveredS],
        massChangesG: reason ? [null, null] : [x.massChangeG, y.massChangeG],
        meanMassChangesGPerS: reason ? [null, null] : [x.meanMassChangeGPerS, y.meanMassChangeGPerS],
        comparableCups: comparable ? 2 : 0,
        rangeG: comparable ? [Math.min(x.massChangeG!, y.massChangeG!), Math.max(x.massChangeG!, y.massChangeG!)] : null,
        differenceG: comparable ? y.massChangeG! - x.massChangeG! : null,
      }
    }),
  }
}

/** Descriptive repeated-cup cohort: one confirmed condition at a time.
 * A/B experiments call separately for A and B. No cross-condition cause or quality score.
 * Missing coverage remains an explicit missing member; never silently drop it.
 */
export function compareSeries(traces: readonly Trace[], steps: BrewStep[], maxGapS: number) {
  validateWindows(steps, maxGapS)
  if (traces.length < 2) throw new Error('Series requires at least two recorded cups')
  const first = traces[0]
  const obs = traces.map(observations)
  const duplicate = new Set(traces.map(t => t.cupKey)).size !== traces.length
  const reason = duplicate ? 'duplicate-cup' :
    !traces.slice(1).every(t => compatible(first, t)) ? 'unconfirmed-or-different-context' :
    obs.find(o => o.reason)?.reason ??
    (traces.some(t => t.samples[0]?.evidence?.instrument.driverId !== first.samples[0]?.evidence?.instrument.driverId) ? 'different-driver' : null)
  const perCup = traces.map((t, i) => windows(obs[i], steps, maxGapS, t.samples))
  return {
    reason,
    placement: reason ? 'unknown' : first.placement,
    alignment: 'scheduled-time-windows-only' as const,
    totalCups: traces.length,
    maxGapS,
    cups: traces.map((t, i) => {
      const measurement = readExtractionMeasurement(t.confirmedMeasurement)
      const selected = measurement?.readings[measurement.selectedReadingIndex]
      return { cupKey: t.cupKey, distinctObservations: obs[i].points.length,
        repeatedNotifications: obs[i].repeated, evidenceReason: obs[i].reason,
        tds: selected ? { percent: selected.tdsPercent, source: selected.source, instrument: selected.instrument } : null,
        extraction: calculateCupExtraction(measurement), tasteNote: t.tasteNote }
    }),
    windows: perCup[0].map((w, index) => {
      const values = perCup.map(c => c[index])
      const massChangesG = values.map(v => reason ? null : v.massChangeG)
      const known = massChangesG.filter((v): v is number => v !== null).sort((a, b) => a - b)
      const n = known.length
      // Require full cohort coverage, not an easier-looking subset of cups.
      const complete = n === traces.length
      return { startS: w.startS, endS: w.endS,
        coveredS: values.map(v => v.coveredS), observations: values.map(v => v.distinctObservations),
        massChangesG, meanMassChangesGPerS: values.map(v => reason ? null : v.meanMassChangeGPerS),
        coveredCups: n, totalCups: traces.length,
        missingCupIndices: massChangesG.flatMap((v, i) => v === null ? [i] : []),
        medianG: complete ? known[Math.floor((n - 1) / 2)] / 2 + known[Math.floor(n / 2)] / 2 : null,
        rangeG: complete ? [known[0], known[n - 1]] : null,
        spreadG: complete ? known[n - 1] - known[0] : null,
      }
    }),
  }
}
