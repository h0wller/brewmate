import { describe, expect, it } from 'vitest'
import type { BrewLog, WeightSample } from '../types'
import type { ExtractionRecord } from '../extraction/records'
import { analyzeBrewEvidence, readBrewTimerSeconds } from './brewEvidence'
import { createBrewLogProvenance } from './provenance'

const grinder = { id: 'comandante-c40', label: 'Моя кухонная', profileId: '11111111-1111-4111-8111-111111111111' }
const water = { name: 'Своя', gh: 60, alkalinity: 40, tds: 100 }
const source: BrewLog = {
  id: 'a', title: 'V60', recipeId: 'plan-a', method: 'v60', doseG: 15, waterG: 250, tempC: 93,
  beanId: 'bean-a', beanRoastDate: '2026-12-01',
  grind: { grinder, setting: '22' }, waterSnapshot: water, waterPlan: water,
  steps: [{ duration: 45, pourTo: 45 }, { duration: 45, pourTo: 150 }, { duration: 90, pourTo: 250 }],
  durationS: 180, startedAt: 1800000000000 - 180000, createdAt: 1800000000000,
  taste: 'balanced', rating: 4,
}

function recorded(patch: Partial<BrewLog> = {}): BrewLog {
  const log = { ...source, ...patch }
  log.startedAt = log.createdAt - log.durationS * 1000
  log.provenance = createBrewLogProvenance(log, log.createdAt)
  log.provenance.fields = {
    ...log.provenance.fields,
    ...(log.taste !== undefined ? { taste: { kind: 'user_reported', capturedAtMs: log.createdAt } } : {}),
    ...(log.rating !== undefined ? { rating: { kind: 'user_reported', capturedAtMs: log.createdAt } } : {}),
  }
  return log
}

function samples(): WeightSample[] {
  return Array.from({ length: 181 }, (_, t) => {
    const g = t
    return { t, g, evidence: { version: 1, kind: 'instrument_reading',
      instrument: { type: 'scale', transport: 'web_bluetooth', driverId: 'futula' }, sourceUnit: 'г',
      deviceValueG: g, deviceStable: true, siteTareOffsetG: 0, receivedAtMs: 1799999820000 + t * 1000 } }
  })
}

function extraction(log: BrewLog, id = 'm1'): ExtractionRecord {
  return {
    version: 1, id, logId: log.id, cupAnchor: { createdAt: log.createdAt, startedAt: log.startedAt },
    measurement: {
      version: 1, selectedReadingIndex: 0,
      readings: [{ source: 'manual', instrument: 'difluid-r2', tdsPercent: 1.3, recordedAtMs: log.createdAt + 500 }],
      actualDryDose: { source: 'user_reported', grams: 15, recordedAtMs: log.createdAt + 100 },
      beverageMass: { source: 'user_reported', grams: 225, recordedAtMs: log.createdAt + 200 },
    },
  }
}

describe('V60 evidence from saved cup', () => {
  it('distinguishes 13 minute timer and 3 minute plan, asks about the actual finish', () => {
    const log = recorded({ durationS: 780 })
    const before = JSON.stringify(log)
    const result = analyzeBrewEvidence(log)
    expect(result.plan).toMatchObject({ durationS: 180, additionWindows: 3, source: 'recipe-snapshot' })
    expect(result.timer).toMatchObject({ recordedS: 780, deviationS: 600, label: expect.stringContaining('13:00 / план 3:00 (+10:00)') })
    expect(result.timer.label).toContain('не измерение времени контакта или слива')
    expect(result.trace).toMatchObject({ coveredWindows: 0, actualPoursFromScale: null, actualPouringDurationFromScaleS: null })
    expect(result.trace.windows.map(window => window.scaleChangeG)).toEqual([null, null, null])
    expect(result.question?.kind).toBe('finish')
    expect(result.measurement).toEqual({ status: 'unavailable' })
    expect(result.sensory).toEqual({ taste: 'balanced', rating: 4 })
    expect(JSON.stringify(log)).toBe(before)
  })

  it('does not silently turn legacy duration/taste into a fact; no plan-backed trace comparison', () => {
    const result = analyzeBrewEvidence({ ...source, durationS: 780, curve: samples() })
    expect(result.plan?.source).toBe('unverified-record')
    expect(result.timer).toMatchObject({ recordedS: null, deviationS: null })
    expect(result.sensory).toEqual({ taste: null, rating: null })
    expect(result.trace.windows.map(window => window.coverage)).toEqual(['unknown-plan', 'unknown-plan', 'unknown-plan'])
    expect(result.question?.kind).toBe('flow')
  })

  it('does not compare actual timer against a plan changed after brew', () => {
    const log = recorded({ durationS: 780 })
    log.provenance!.fields!.steps = { kind: 'user_edited', capturedAtMs: log.createdAt + 1 }
    const result = analyzeBrewEvidence(log)
    expect(result.timer).toMatchObject({ recordedS: 780, deviationS: null })
    expect(result.plan?.source).toBe('unverified-record')
    expect(result.question?.kind).toBe('flow')
  })

  it('does not reask an answered finish question or treat response as a measurement', () => {
    const log = recorded({ durationS: 780 })
    const result = analyzeBrewEvidence(log, { observation: { finish: 'timer-left-running' } })
    expect(result.reported).toMatchObject({ finish: 'timer-left-running', flow: null, pourCount: null, pouringDurationS: null })
    expect(result.timer.recordedS).toBe(780)
    expect(result.question?.kind).toBe('flow')
    const answered = analyzeBrewEvidence(log, { observation: { finish: 'unknown', flow: 'slow', pourCount: 4, pouringDurationS: 80 } })
    expect(answered.question).toBeNull()
    expect(answered.reported).toEqual({ finish: 'unknown', flow: 'slow', pourCount: 4, pouringDurationS: 80 })
    expect(answered.trace.actualPoursFromScale).toBeNull()
    expect(answered.trace.actualPouringDurationFromScaleS).toBeNull()
    expect(analyzeBrewEvidence(log, { observation: { pourCount: -1, pouringDurationS: NaN } }).reported)
      .toMatchObject({ pourCount: null, pouringDurationS: null })
  })

  it('counts planned increasing-water windows rather than all steps', () => {
    const log = recorded({ steps: [{ duration: 20, pourTo: 40 }, { duration: 20, pourTo: 40 }, { duration: 20, pourTo: 250 }] })
    expect(analyzeBrewEvidence(log).plan).toMatchObject({ additionWindows: 2, durationS: 60 })
    expect(analyzeBrewEvidence(log).trace.windows.map(window => window.plannedAddedG)).toEqual([40, 0, 210])
  })

  it('only compares known positive reported counts with a complete original V60 plan', () => {
    for (const [pourCount, mismatch] of [[5, true], [3, false], [undefined, false], [0, false], [1.5, false]] as const) {
      expect(analyzeBrewEvidence(recorded(), { observation: { pourCount } }).pourCountMismatch).toBe(mismatch)
    }
    const legacy = { ...source, provenance: undefined }
    expect(analyzeBrewEvidence(legacy, { observation: { pourCount: 5 } }).pourCountMismatch).toBe(false)
    expect(analyzeBrewEvidence(recorded({ steps: [{duration: 180, pourTo: 200}] }), { observation: { pourCount: 5 } }).pourCountMismatch).toBe(false)
    expect(analyzeBrewEvidence(recorded({ steps: [{duration: 20, pourTo: 40}, {duration: 20, pourTo: 40}, {duration: 20, pourTo: 250}] }), { observation: { pourCount: 2 } }).pourCountMismatch).toBe(false)
  })

  it('reports observed net scale changes, never inferred pours/contact time, even with full coverage', () => {
    const result = analyzeBrewEvidence(recorded({ curve: samples() }))
    expect(result.trace.coveredWindows).toBe(3)
    expect(result.trace.windows.map(window => window.scaleChangeG)).toEqual([45, 45, 90])
    expect(result.trace.windows.map(window => window.plannedAddedG)).toEqual([45, 105, 100])
    expect(result.trace.actualPoursFromScale).toBeNull()
    expect(result.trace.actualPouringDurationFromScaleS).toBeNull()
    expect(result.question?.kind).toBe('flow')
  })

  it('does not substitute zero for missing data; actual observed no-change remains zero', () => {
    let curve = samples().filter(point => point.t < 60 || point.t > 75)
    const incomplete = analyzeBrewEvidence(recorded({ curve }))
    expect(incomplete.trace.windows.map(window => window.coverage)).toEqual(['covered', 'gap', 'covered'])
    expect(incomplete.trace.windows.map(window => window.scaleChangeG)).toEqual([45, null, 90])
    curve = samples().map(point => ({ ...point, g: 0, evidence: { ...point.evidence!, deviceValueG: 0 } }))
    expect(analyzeBrewEvidence(recorded({ curve })).trace.windows.map(window => window.scaleChangeG)).toEqual([0, 0, 0])
  })

  it('does not bridge a pause, repeated receipt, or tare change; unaffected windows survive', () => {
    const pause = samples().map(point => point.t >= 60
      ? { ...point, evidence: { ...point.evidence!, receivedAtMs: point.evidence!.receivedAtMs + 500 } } : point)
    expect(analyzeBrewEvidence(recorded({ curve: pause })).trace.windows.map(w => w.coverage))
      .toEqual(['covered', 'clock-mismatch', 'covered'])
    const repeated = samples().map(point => point.t === 60
      ? { ...point, evidence: { ...point.evidence!, receivedAtMs: point.evidence!.receivedAtMs - 1000 } } : point)
    expect(analyzeBrewEvidence(recorded({ curve: repeated })).trace.windows[1]).toMatchObject({ coverage: 'gap', scaleChangeG: null })
    const tare = samples().map(point => point.t >= 60
      ? { ...point, evidence: { ...point.evidence!, siteTareOffsetG: 50, deviceValueG: point.g + 50 } } : point)
    expect(analyzeBrewEvidence(recorded({ curve: tare })).trace.windows[1]).toMatchObject({ coverage: 'instrument-changed', scaleChangeG: null })
  })

  it('rejects invalid sample evidence and uncovered edges instead of extrapolating', () => {
    const curve = samples().filter(point => point.t >= 1 && point.t <= 179)
    curve[59].evidence!.deviceValueG = -123
    const result = analyzeBrewEvidence(recorded({ curve }))
    expect(result.trace.windows.map(w => w.coverage)).toEqual(['uncovered', 'invalid-reading', 'uncovered'])
    expect(result.trace.windows.map(w => w.scaleChangeG)).toEqual([null, null, null])
  })

  it('uses the pinned saved extraction record only, without plan-based EY', () => {
    const log = recorded()
    const first = extraction(log)
    expect(analyzeBrewEvidence(log, { extractionRecords: [first] }).measurement).toMatchObject({
      status: 'recorded', recordId: 'm1', tdsPercent: 1.3, source: 'manual', instrument: 'difluid-r2', actualDryDoseG: 15, beverageMassG: 225,
    })
    const full = analyzeBrewEvidence(log, { extractionRecords: [first] }).measurement
    expect(full.status === 'recorded' && full.recoveredYieldPercent).toBeCloseTo(19.5)
    expect(analyzeBrewEvidence(log, { extractionRecords: [first, extraction(log, 'm2')] }).measurement)
      .toEqual({ status: 'choose-record' })
    expect(analyzeBrewEvidence(log, { extractionRecords: [first, extraction(log, 'm2')], measurementRecordId: 'm2' }).measurement)
      .toMatchObject({ status: 'recorded', recordId: 'm2' })
    expect(analyzeBrewEvidence(log, { extractionRecords: [{ ...first, cupAnchor: undefined }] }).measurement).toEqual({ status: 'invalid' })
    expect(analyzeBrewEvidence(log, { extractionRecords: [{ ...first, cupAnchor: { ...first.cupAnchor!, startedAt: 1 } }] }).measurement).toEqual({ status: 'invalid' })
    const tdsOnly = { ...first, measurement: { ...(first.measurement as object), actualDryDose: undefined, beverageMass: undefined } }
    expect(analyzeBrewEvidence(log, { extractionRecords: [tdsOnly] }).measurement)
      .toMatchObject({ status: 'recorded', tdsPercent: 1.3, recoveredYieldPercent: null, actualDryDoseG: null, beverageMassG: null })
  })

  it('only admits earlier uniquely identified cups with the same known recorded plan/context', () => {
    const current = recorded()
    const older = recorded({ id: 'prior', createdAt: current.createdAt - 3600000, durationS: 195, taste: 'bitter' })
    const prior = (id: string, patch: Partial<BrewLog>) => recorded({ ...older, id, ...patch })
    const history = [
      current, older,
      prior('other-method', { method: 'hario-switch' }),
      prior('other-lot', { beanId: 'bean-b' }),
      prior('other-roast', { beanRoastDate: '2026-12-02' }),
      prior('other-grind', { grind: { ...current.grind!, setting: '23' } }),
      prior('other-temp', { tempC: 92 }),
      prior('other-water', { waterSnapshot: { ...water, gh: 65 } }),
      prior('other-recipe', { recipeId: 'plan-b' }),
      prior('different-pours', { steps: [{ duration: 180, pourTo: 250 }] }),
      prior('unknown-water', { waterSnapshot: undefined }),
      prior('unknown-grinder', { grind: { setting: '22' } }),
      prior('future', { createdAt: current.createdAt + 1 }),
      prior('dup', {}), prior('dup', {}),
      { ...older, id: 'legacy', provenance: undefined },
    ]
    const before = JSON.stringify(history)
    const result = analyzeBrewEvidence(current, { history, extractionRecords: [extraction(older, 'm-prior')] })
    expect(result.matchingRecordedPlan).toEqual([expect.objectContaining({
      cupId: 'prior', timerS: 195, sensory: { taste: 'bitter', rating: 4 },
      measurement: expect.objectContaining({ status: 'recorded', recordId: 'm-prior' }),
    })])
    expect(analyzeBrewEvidence(recorded({ grind: undefined }), { history }).matchingRecordedPlan).toEqual([])
    expect(JSON.stringify(history)).toBe(before)
  })
})

it('rejects sparse or malformed curve data without throwing', () => {
  const curve = samples()
  delete curve[62]
  expect(analyzeBrewEvidence(recorded({ curve })).trace.windows.every(window => window.coverage === 'invalid-reading')).toBe(true)
  expect(analyzeBrewEvidence({ ...recorded(), curve: {} as WeightSample[] }).trace.windows.every(window => window.coverage === 'invalid-reading')).toBe(true)
})

it('rejects stale source identity and does not infer a current state from old same-ID data', () => {
  const log = recorded()
  const older = recorded({ id: 'prior', createdAt: log.createdAt - 3600000 })
  const staleCurrent = recorded({ createdAt: log.createdAt - 1000 })
  expect(analyzeBrewEvidence(log, { history: [staleCurrent, older] }).matchingRecordedPlan).toEqual([])
})

it('does not present a legacy or manually edited grind as a recipe-snapshot value', () => {
  const log = recorded()
  log.provenance!.fields!.grind = { kind: 'user_edited', capturedAtMs: log.createdAt + 1 }
  expect(analyzeBrewEvidence(log).plan?.grindSource).toBe('unverified-record')
  expect(analyzeBrewEvidence(log).timer.deviationS).toBe(0)
})

it('does not equate a future step instruction stripped by the repeat-plan projection with a known plan', () => {
  const log = recorded()
  const older = recorded({ id: 'prior', createdAt: log.createdAt - 3600000 })
  const futureStep = { ...older.steps[0], futureInstruction: { temperature: 70 } }
  const opaque = { ...older, steps: [futureStep, ...older.steps.slice(1)] }
  expect(analyzeBrewEvidence(log, { history: [older] }).matchingRecordedPlan.map(cup => cup.cupId)).toEqual(['prior'])
  expect(analyzeBrewEvidence(log, { history: [opaque] }).matchingRecordedPlan).toEqual([])
  expect(analyzeBrewEvidence(opaque, { history: [older] }).matchingRecordedPlan).toEqual([])
  expect(analyzeBrewEvidence(opaque).plan?.source).toBe('unverified-record')
  expect(analyzeBrewEvidence(opaque).timer.deviationS).toBeNull()
})

it('rejects whitespace-only measurement IDs and IDs that collide with the cup ID', () => {
  const cup = recorded()
  for (const id of ['', ' \t ', cup.id]) {
    const record = extraction(cup, id)
    expect(analyzeBrewEvidence(cup, { extractionRecords: [record] }).measurement).toEqual({ status: 'invalid' })
    expect(analyzeBrewEvidence(cup, { extractionRecords: [record], measurementRecordId: id }).measurement).toEqual({ status: 'invalid' })
  }
})


it('read-only display uses precisely the existing timer source, including explicit zero',()=>{
  const known=recorded({durationS:300}),zero=recorded({durationS:0}),legacy=recorded({durationS:780})
  const missing={...legacy,provenance:{...legacy.provenance!,fields:{...legacy.provenance!.fields}}}
  delete missing.provenance.fields.durationS
  const absent={...zero,provenance:undefined}
  const estimated={...legacy,provenance:{...legacy.provenance!,fields:{...legacy.provenance!.fields,durationS:{kind:'estimated',estimatedAtMs:legacy.createdAt,method:'unknown',version:'1',inputs:[]}}}} as BrewLog
  const opaque={...legacy,provenance:{...legacy.provenance!,version:2}} as unknown as BrewLog
  const malformed={...legacy,provenance:{...legacy.provenance!,fields:{...legacy.provenance!.fields,durationS:{kind:'timer',capturedAtMs:-1,clock:'other'}}}} as unknown as BrewLog
  for(const [log,wanted] of [[known,300],[zero,0],[missing,null],[absent,null],[estimated,null],[opaque,null],[malformed,null]] as const){
    const before=JSON.stringify(log)
    expect(readBrewTimerSeconds(log)).toBe(wanted)
    expect(readBrewTimerSeconds(log)).toBe(analyzeBrewEvidence(log).timer.recordedS)
    expect(JSON.stringify(log)).toBe(before)
  }
})

it('a validated anchored mass-only report cannot be selected as TDS or hide a real TDS reading',()=>{
  const log = recorded()
  const mass = {...extraction(log,'mass'),measurement:{version:2,actualDryDose:{grams:14,source:'user_reported',recordedAtMs:log.createdAt+1}}}
  const tds = extraction(log,'tds')
  expect(analyzeBrewEvidence(log,{extractionRecords:[mass]}).measurement).toEqual({status:'unavailable'})
  expect(analyzeBrewEvidence(log,{extractionRecords:[mass,tds]}).measurement).toMatchObject({status:'recorded',recordId:'tds',tdsPercent:1.3})
  expect(analyzeBrewEvidence(log,{extractionRecords:[mass,tds],measurementRecordId:'mass'}).measurement).toEqual({status:'invalid'})
})
