import type { BrewLog, LogDraft } from '../types'
import { stableJson } from '../sync/merge'
import { createBrewLogProvenance } from './provenance'

// Every value the timer sent, including absent optional values. Comparing only
// the common plan fields cannot prove that the measured cup was committed.
const DRAFT_FIELDS = [
  'recipeId', 'title', 'method', 'doseG', 'waterG', 'tempC', 'grind', 'steps',
  'beanId', 'beanRoastDate', 'waterTdsBand', 'waterPlan', 'waterSnapshot',
  'waterTrialTarget', 'durationS', 'finalG', 'curve', 'trial', 'reference',
] as const satisfies readonly (keyof LogDraft)[]

/** Stored row (not the sanitized UI projection), compared to the durable
 * draft's reconstructed write. Fails closed for unknown/missing evidence. */
export function savedDraftMatches(existing: BrewLog, draft: LogDraft): boolean {
  if (DRAFT_FIELDS.some(field => stableJson({ value: existing[field] }) !== stableJson({ value: draft[field] }))) return false
  if (!Number.isFinite(existing.createdAt) || existing.createdAt < 0 ||
      !Number.isFinite(existing.startedAt) || existing.startedAt !== existing.createdAt - draft.durationS * 1000) return false
  const expected = createBrewLogProvenance({
    ...draft, id: existing.id, beanName: existing.beanName,
    createdAt: existing.createdAt, startedAt: existing.startedAt,
  }, existing.createdAt)
  const actual = existing.provenance
  if (!actual || actual.version !== 1 || !actual.fields || typeof actual.fields !== 'object') return false
  // Sensory feedback and updatedAt may legitimately change after saving. All
  // other sources must be exactly the initial record's sources.
  const { rating: _rating, taste: _taste, notes: _notes, ...sources } = actual.fields
  const comparable = { ...actual, fields: sources }
  if (stableJson(comparable) === stableJson(expected)) return true
  // Pre-marker Switch and V60 timer rows can match an already-committed draft without
  // the new marker. No backfill; present but invalid markers still fail.
  if ((draft.method !== 'hario-switch' && draft.method !== 'v60') || !expected.fields?.waterSnapshot || Object.hasOwn(sources,'waterSnapshot')) return false
  const { waterSnapshot: _legacy, ...legacyFields } = expected.fields
  return stableJson(comparable) === stableJson({ ...expected, fields: legacyFields })
}
