import type { BrewLog } from '../types'
import { readExtractionMeasurement, readMassObservation } from '../extraction/measurement'
import { matchesExtractionRecordCup } from '../extraction/records'
import { readStoredExtractionSnapshot } from '../extraction/storedHistoryReader'

type Snapshot = ReturnType<typeof readStoredExtractionSnapshot>
export type RepeatDoseContext = { kind: 'none' } | { kind: 'different'; actual: number; witness: string } | { kind: 'conflict'; doses: number[]; witness: string }
export type RepeatDoseChoice = { planned: number; chosen: number; witness: string }

/** Actual dry dose is a user report attached to this exact saved cup, not a plan. */
export function repeatDoseContext(log: BrewLog, snapshot: Snapshot): RepeatDoseContext {
  if (!['v60', 'hario-switch', 'moccamaster'].includes(log.method)) return { kind: 'none' }
  const reports = (snapshot.records ?? []).flatMap(record => {
    if (snapshot.staged.has(record.id) || !matchesExtractionRecordCup(record, log)) return []
    const mass = (readExtractionMeasurement(record.measurement) ?? readMassObservation(record.measurement))?.actualDryDose
    return mass ? [{ id: record.id, grams: mass.grams, recordedAtMs: mass.recordedAtMs }] : []
  }).sort((a,b) => a.id.localeCompare(b.id))
  const doses = [...new Set(reports.map(report => report.grams))].sort((a,b)=>a-b)
  if (!doses.length || (doses.length === 1 && doses[0] === log.doseG)) return { kind: 'none' }
  const witness = JSON.stringify(reports)
  return doses.length === 1 ? { kind:'different', actual:doses[0], witness } : { kind:'conflict', doses, witness }
}
export function readRepeatDoseContext(log: BrewLog): RepeatDoseContext {
  try { return repeatDoseContext(log, readStoredExtractionSnapshot()) }
  catch { return {kind:'none'} } // Unreadable records grant no actual-dose authority.
}
export function doseChoiceStillCurrent(log: BrewLog, context: RepeatDoseContext, choice?: RepeatDoseChoice): boolean {
  if (!choice) return context.kind === 'none'
  return context.kind !== 'none' && choice.planned === log.doseG && context.witness === choice.witness &&
    (choice.chosen === choice.planned || (context.kind === 'different' && choice.chosen === context.actual))
}

/** A plan-based comparison may not learn from a cup with a known different
 * or conflicting actual dose. Missing historical reports remain unknown. */
export function planDosesComparable(snapshot: Snapshot, ...cups: BrewLog[]): boolean {
  return cups.every(cup => repeatDoseContext(cup,snapshot).kind === 'none')
}
