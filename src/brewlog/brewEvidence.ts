import type { BrewLog, BrewLogProvenanceFieldV1, BrewTaste, WeightSample } from '../types'
import { calculateCupExtraction, readExtractionMeasurement, readMassObservation } from '../extraction/measurement'
import type { ExtractionRecord } from '../extraction/records'
import { matchesExtractionRecordCup } from '../extraction/records'
import { hasHiddenGrindFieldsInObject, sameGrinderProfile } from '../grinders/grind'
import { stableJson } from '../sync/merge'
import { waterSnapshot } from '../water/profiles'
import { stepStats, weightAt } from './curve'
import { LIVE_MAX_GAP_MS } from './liveTrace'
import { hasUserReportedBrewLogField, sanitizeBrewLogProvenance } from './provenance'
import { repeatPlanFromLog } from './repeatPlan'

/** Voluntary, current-cup answers. Not persisted as measured/device facts. */
export interface BrewOperatorObservation {
  finish?: 'with-timer' | 'timer-left-running' | 'unknown'
  flow?: 'slow' | 'normal' | 'fast' | 'unknown'
  pourCount?: number
  pouringDurationS?: number
}

export type BrewObservationQuestion =
  | { kind: 'finish'; text: string; options: { value: NonNullable<BrewOperatorObservation['finish']>; label: string }[] }
  | { kind: 'flow'; text: string; options: { value: NonNullable<BrewOperatorObservation['flow']>; label: string }[] }

type WindowCoverage = 'covered' | 'no-trace' | 'unknown-plan' | 'uncovered' | 'invalid-reading' | 'gap' | 'clock-mismatch' | 'instrument-changed'
export interface BrewWindowEvidence {
  startS: number
  endS: number
  plannedAddedG: number
  /** Net scale-coordinate change from attached saved trace, not independently
   * authenticated, and NOT water poured or beverage mass. */
  scaleChangeG: number | null
  coverage: WindowCoverage
}

export type BrewMeasurementEvidence =
  | { status: 'unavailable' | 'choose-record' | 'invalid' }
  | {
    status: 'recorded'
    recordId: string
    tdsPercent: number
    source: 'manual' | 'ble'
    instrument: 'difluid-r2' | 'other-refractometer'
    actualDryDoseG: number | null
    beverageMassG: number | null
    /** Calculated recovered beverage solids, not grounds extraction or taste. */
    recoveredYieldPercent: number | null
  }

export interface BrewEvidenceOptions {
  history?: readonly BrewLog[]
  extractionRecords?: readonly ExtractionRecord[]
  measurementRecordId?: string
  observation?: BrewOperatorObservation
}

const finiteNonnegative = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0
const fields = (log: BrewLog) => log.provenance?.version === 1 ? log.provenance.fields : undefined
function recipeWitness(log: BrewLog, keys: readonly BrewLogProvenanceFieldV1[]) {
  return typeof log.recipeId === 'string' && !!log.recipeId.trim() && keys.every(key => {
    const field = fields(log)?.[key]
    return field?.kind === 'recipe_snapshot' && field.recipeId === log.recipeId
  })
}
function timerSeconds(log: BrewLog): number | null {
  const field = fields(log)?.durationS
  return field?.kind === 'timer' && field.clock === 'app_wall_clock' &&
    finiteNonnegative(field.capturedAtMs) && finiteNonnegative(log.durationS) ? log.durationS : null
}

/** Same validated provenance distinction as evidence analysis, for read-only labels. */
export function readBrewTimerSeconds(log:BrewLog):number|null {
  return timerSeconds(sanitizeBrewLogProvenance(log))
}

// Saved samples are quantized to 0.1s. The live-trace bound is deliberately
// conservative for a journal downsample; sparse logs remain unknown, not interpolated
// across gaps. Receipt/timer agreement does not prove that the real brew was unpaused.
const MAX_CLOCK_DISAGREEMENT_MS = 200

function windowChange(
  curve: readonly WeightSample[], startS: number, endS: number, originalPlan: boolean,
): Pick<BrewWindowEvidence, 'scaleChangeG' | 'coverage'> {
  const missing = (coverage: WindowCoverage) => ({ scaleChangeG: null, coverage })
  if (!originalPlan) return missing('unknown-plan')
  if (!Array.isArray(curve)) return missing('invalid-reading')
  if (!curve.length) return missing('no-trace')
  // Do not reorder or silently filter malformed coordinates.
  if (Array.from(curve).some((sample, i) => !sample || !finiteNonnegative(sample.t) || !Number.isFinite(sample.g) ||
      (i > 0 && sample.t <= curve[i - 1].t))) return missing('invalid-reading')
  const left = curve.findLastIndex(sample => sample.t <= startS)
  const right = curve.findIndex(sample => sample.t >= endS)
  if (left < 0 || right <= left) return missing('uncovered')
  const segment = curve.slice(left, right + 1)
  for (let i = 0; i < segment.length; i++) {
    // Invalid V1 evidence has already been removed by the provenance reader.
    const point = segment[i]
    const e = point.evidence
    if (!e || e.version !== 1 || e.kind !== 'instrument_reading' ||
        !e.instrument || !finiteNonnegative(e.receivedAtMs)) return missing('invalid-reading')
    if (!i) continue
    const previous = segment[i - 1]
    const p = previous.evidence!
    if (p.instrument.driverId !== e.instrument.driverId || p.siteTareOffsetG !== e.siteTareOffsetG) {
      return missing('instrument-changed')
    }
    const timerMs = Math.round((point.t - previous.t) * 1000)
    const receiptMs = e.receivedAtMs - p.receivedAtMs
    if (receiptMs <= 0 || receiptMs > LIVE_MAX_GAP_MS || timerMs > LIVE_MAX_GAP_MS) return missing('gap')
    if (Math.abs(receiptMs - timerMs) > MAX_CLOCK_DISAGREEMENT_MS) return missing('clock-mismatch')
  }
  const first = weightAt(segment, startS)
  const last = weightAt(segment, endS)
  const delta = first === undefined || last === undefined ? NaN : last - first
  return Number.isFinite(delta) ? { scaleChangeG: Number(delta.toFixed(1)), coverage: 'covered' } : missing('invalid-reading')
}

function measurementFor(log: BrewLog, records: readonly ExtractionRecord[], selected?: string): BrewMeasurementEvidence {
  const related = records.filter(record => record.logId === log.id && !(matchesExtractionRecordCup(record, log) && readMassObservation(record.measurement)))
  if (!related.length && selected === undefined) return { status: 'unavailable' }
  if (selected === undefined && related.length > 1) return { status: 'choose-record' }
  const matching = selected === undefined ? related : related.filter(record => record.id === selected)
  if (matching.length !== 1 || records.filter(record => record.id === matching[0].id).length !== 1) return { status: 'invalid' }
  const record = matching[0]
  if (record.version !== 1 || typeof record.id !== 'string' || !record.id.trim() ||
      record.id === record.logId || !matchesExtractionRecordCup(record, log)) return { status: 'invalid' }
  const m = readExtractionMeasurement(record.measurement)
  if (!m) return { status: 'invalid' }
  const reading = m.readings[m.selectedReadingIndex]
  return {
    status: 'recorded', recordId: record.id, tdsPercent: reading.tdsPercent, source: reading.source, instrument: reading.instrument,
    actualDryDoseG: m.actualDryDose?.grams ?? null, beverageMassG: m.beverageMass?.grams ?? null,
    recoveredYieldPercent: calculateCupExtraction(m)?.yieldPercent ?? null,
  }
}

function sensoryFor(log: BrewLog): { taste: BrewTaste | null; rating: number | null } {
  return {
    taste: hasUserReportedBrewLogField(log, 'taste') ? log.taste! : null,
    rating: hasUserReportedBrewLogField(log, 'rating') ? log.rating! : null,
  }
}

// Equal recorded water profiles are not chemical assays. Require explicit,
// complete, losslessly readable records; equality of absent fields proves nothing.
function completeWater(value: unknown) {
  const snapshot = waterSnapshot(value)
  if (!snapshot || stableJson(value) !== stableJson(snapshot)) return
  if (snapshot.unit === 'mass' ? snapshot.ghMgKg === undefined || snapshot.alkalinityMgKg === undefined
    : snapshot.gh === undefined || snapshot.alkalinity === undefined || snapshot.tds === undefined) return
  return snapshot
}

const PLAN_KEYS = ['method', 'doseG', 'waterG', 'tempC', 'steps'] as const
const HISTORY_KEYS = [...PLAN_KEYS, 'beanId', 'beanRoastDate', 'grind'] as const
const KNOWN_STEP_KEYS = new Set(['duration', 'pourTo', 'valve', 'note'])
function losslessSteps(log: BrewLog, plan: NonNullable<ReturnType<typeof repeatPlanFromLog>>) {
  // The repeat projection can strip future instructions. Do not equate plans
  // (or declare a fully witnessed original plan) based on a lossy projection.
  return log.steps.every(step => Object.keys(step).every(key => KNOWN_STEP_KEYS.has(key))) &&
    stableJson(log.steps) === stableJson(plan.steps)
}
function validRoastDate(date: string | undefined) {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false
  const parsed = new Date(date + 'T00:00:00Z')
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date
}

function historyContext(log: BrewLog) {
  const plan = repeatPlanFromLog(log)
  const actualWater = completeWater(log.waterSnapshot)
  const plannedWater = completeWater(log.waterPlan)
  if (!plan || plan.method !== 'v60' || !losslessSteps(log, plan) || !recipeWitness(log, HISTORY_KEYS) ||
      !plan.beanId?.trim() || !validRoastDate(plan.beanRoastDate) || plan.tempC <= 0 || plan.tempC > 100 ||
      !plan.grind?.setting || !sameGrinderProfile(plan.grind.grinder, plan.grind.grinder) ||
      hasHiddenGrindFieldsInObject(log.grind) || !actualWater || !plannedWater ||
      plan.steps.at(-1)?.pourTo !== plan.waterG || !log.id ||
      !finiteNonnegative(log.createdAt) || !finiteNonnegative(log.startedAt)) return
  const { title: _title, ...settings } = plan
  return stableJson({ recipeId: log.recipeId, settings, actualWater })
}

function priorMatches(log: BrewLog, history: readonly BrewLog[], records: readonly ExtractionRecord[]) {
  const witness = historyContext(log)
  if (!witness) return []
  const counts = new Map<string, number>()
  for (const cup of history) counts.set(cup.id, (counts.get(cup.id) ?? 0) + 1)
  if ((counts.get(log.id) ?? 0) > 1) return []
  const sameId = history.find(cup => cup.id === log.id)
  if (sameId && (sameId.createdAt !== log.createdAt || sameId.startedAt !== log.startedAt ||
      historyContext(sanitizeBrewLogProvenance(sameId)) !== witness)) return []
  return history
    .filter(cup => cup.id !== log.id && counts.get(cup.id) === 1 && cup.createdAt < log.createdAt)
    .map(sanitizeBrewLogProvenance)
    .filter(cup => historyContext(cup) === witness)
    .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
    .map(cup => ({
      cupId: cup.id, createdAt: cup.createdAt, timerS: timerSeconds(cup),
      sensory: sensoryFor(cup), measurement: measurementFor(cup, records),
    }))
}

function clockLabel(seconds: number) {
  const rounded = Math.round(seconds)
  return Math.floor(rounded / 60) + ':' + String(rounded % 60).padStart(2, '0')
}

function observationQuestion(log: BrewLog, timerS: number | null, deltaS: number | null, observation: BrewOperatorObservation): BrewObservationQuestion | null {
  if (log.method !== 'v60') return null
  if (timerS !== null && deltaS !== null && deltaS !== 0 && observation.finish === undefined) {
    return { kind: 'finish', text: 'Таймер закончили вместе с завариванием или он работал дальше?',
      options: [{ value: 'with-timer', label: 'Закончил вместе с чашкой' }, { value: 'timer-left-running', label: 'Таймер остался включён' }, { value: 'unknown', label: 'Не помню' }] }
  }
  if (observation.flow === undefined) return { kind: 'flow', text: 'Как шёл слив после последнего вливания?',
    options: [{ value: 'slow', label: 'Медленно / забивался' }, { value: 'normal', label: 'Равномерно' }, { value: 'fast', label: 'Быстро' }, { value: 'unknown', label: 'Не знаю' }] }
  return null
}

/** Read-only analysis for Enso. No localStorage, current profile substitution,
 * actual pour inference, automatic history comparison or recipe adjustment. */
export function analyzeBrewEvidence(raw: BrewLog, options: BrewEvidenceOptions = {}) {
  const log = sanitizeBrewLogProvenance(raw)
  const source = repeatPlanFromLog(log)
  const originalPlan = !!source && losslessSteps(log, source) && recipeWitness(log, PLAN_KEYS)
  const steps = source ? stepStats([], source.steps) : []
  const plannedS = steps.at(-1)?.end ?? null
  const recordedS = timerSeconds(log)
  const deviationS = recordedS !== null && plannedS !== null && originalPlan ? recordedS - plannedS : null
  const windows: BrewWindowEvidence[] = steps.map(step => ({
    startS: step.start, endS: step.end, plannedAddedG: step.planG,
    ...windowChange(log.curve ?? [], step.start, step.end, originalPlan),
  }))
  const answer = options.observation
  const observation: BrewOperatorObservation = {
    finish: answer?.finish && ['with-timer', 'timer-left-running', 'unknown'].includes(answer.finish) ? answer.finish : undefined,
    flow: answer?.flow && ['slow', 'normal', 'fast', 'unknown'].includes(answer.flow) ? answer.flow : undefined,
    pourCount: answer?.pourCount, pouringDurationS: answer?.pouringDurationS,
  }
  const additionWindows = steps.filter(step => step.planG > 0).length
  const comparablePourCount = log.method === 'v60' && originalPlan && additionWindows > 0 &&
    source?.steps.at(-1)?.pourTo === source?.waterG &&
    Number.isSafeInteger(observation.pourCount) && (observation.pourCount ?? 0) > 0
  return {
    pourCountMismatch: comparablePourCount && observation.pourCount !== additionWindows,
    plan: source ? {
      source: originalPlan ? 'recipe-snapshot' as const : 'unverified-record' as const,
      durationS: plannedS, additionWindows,
      doseG: source.doseG, waterG: source.waterG, temperatureC: source.tempC > 0 ? source.tempC : null,
      grind: source.grind ?? null,
      grindSource: source.grind ? (recipeWitness(log, ['grind']) ? 'recipe-snapshot' as const : 'unverified-record' as const) : null,
    } : null,
    timer: {
      recordedS, deviationS,
      label: recordedS === null ? 'Длительность таймера не подтверждена.'
        : 'Таймер: ' + clockLabel(recordedS) + (deviationS === null ? '' :
          ' / план ' + clockLabel(plannedS!) + (deviationS === 0 ? '' :
          ' (' + (deviationS > 0 ? '+' : '−') + clockLabel(Math.abs(deviationS)) + ')')) + '. Это не измерение времени контакта или слива.',
    },
    trace: {
      windows, coveredWindows: windows.filter(window => window.coverage === 'covered').length,
      /** No scale placement or physical pour-event marker is saved today. */
      actualPoursFromScale: null,
      actualPouringDurationFromScaleS: null,
    },
    reported: {
      finish: observation.finish ?? null, flow: observation.flow ?? null,
      pourCount: Number.isSafeInteger(observation.pourCount) && finiteNonnegative(observation.pourCount) ? observation.pourCount : null,
      pouringDurationS: finiteNonnegative(observation.pouringDurationS) ? observation.pouringDurationS : null,
    },
    sensory: sensoryFor(log),
    measurement: measurementFor(log, options.extractionRecords ?? [], options.measurementRecordId),
    matchingRecordedPlan: priorMatches(log, options.history ?? [], options.extractionRecords ?? []),
    question: observationQuestion(log, recordedS, deviationS, observation),
  }
}
