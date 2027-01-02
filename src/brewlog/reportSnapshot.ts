import type { BrewLog } from '../types'
import { readJournalForBackup, readStoredDeleted } from '../storage'
import { sanitizeData } from '../sync/merge'
import { EXTRACTION_RECORDS_KEY } from '../extraction/storedHistoryReader'
import { decisionKey, readDecision, sourceKey } from './cupDecision'
import { selectSeries, type CupSeries } from './series'

export function reportWitness(keys: readonly string[]) {
  try {
    return {
      journal: localStorage.getItem('brewmate.logs.v1'),
      deleted: localStorage.getItem('brewmate.deleted.v1'),
      // Read only the decision and link keys of the journal being examined.
      inputs: Object.fromEntries(keys.map(key => [key, localStorage.getItem(key)])),
      measurements: localStorage.getItem(EXTRACTION_RECORDS_KEY),
    }
  } catch { return null }
}
type Witness = ReturnType<typeof reportWitness>
export const sameSeriesEvidence = (a: Witness, b: Witness) =>
  !!a && !!b && a.journal === b.journal && a.deleted === b.deleted &&
  JSON.stringify(a.inputs) === JSON.stringify(b.inputs)

export interface ReportSnapshot {
  series: CupSeries
  keys: string[]
  witness: NonNullable<Witness>
  decisions: Map<BrewLog, string>
}

/** Rebuild from persisted cups, not from a possibly old React history.
 * The single captured decision/link map feeds both membership and verdicts.
 * Recheck observed raw inputs; this is not a cross-tab atomic snapshot.
 */
export function openReportSnapshot(log: BrewLog): ReportSnapshot | undefined {
  try {
    const initial = reportWitness([])
    if (!initial) return
    const { entries } = readJournalForBackup()
    if (!entries) return
    const deleted = readStoredDeleted()
    // Verify that the validated projection's inputs match the raw bytes we
    // witness, even when a later read of storage could already have changed.
    if (JSON.stringify(entries) !== JSON.stringify(JSON.parse(initial.journal ?? '[]')) ||
        JSON.stringify(deleted) !== JSON.stringify(JSON.parse(initial.deleted ?? '{}'))) return
    const all = sanitizeData({ logs: entries }).logs
    const history = all.filter(cup => !Object.hasOwn(deleted, cup.id) || deleted[cup.id] < (cup.updatedAt ?? 0))
    const keys = Array.from(new Set(all.flatMap(cup => [
      decisionKey(cup), ...(cup.recipeId ? [sourceKey(cup.recipeId)] : []),
    ]))).sort()
    const witness = reportWitness(keys)
    if (!witness || initial.journal !== witness.journal || initial.deleted !== witness.deleted) return
    const read = (key: string) => witness.inputs[key] ?? null
    const series = selectSeries(log, history, read, 'report')
    if (!series || !sameSeriesEvidence(witness, reportWitness(keys))) return
    const decisions = new Map(history.map(cup => {
      const decision = readDecision(cup, read)
      return [cup, decision === undefined ? 'не прочитано' : decision ?? 'нет вердикта']
    }))
    return { series, keys, witness, decisions }
  } catch { return undefined }
}
