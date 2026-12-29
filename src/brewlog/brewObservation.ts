import type { BrewLog, BrewLogFieldSourceV1 } from '../types'
import type { BrewOperatorObservation } from './brewEvidence'
import { sanitizeBrewLogProvenance } from './provenance'
import { withJournalMutation } from '../journalMutation'
import { inspectRawJsonFidelity } from '../rawJsonInspection'
import { retainsOpaqueCupFields } from './opaqueFields'
import { logForStorage } from './grindSource'
import { sanitizeData, stableJson, wouldDiscardOpaqueCurveEvidence } from '../sync/merge'

/** Local-only saved operator report, deliberately outside journal/sync data. */
export const BREW_OBSERVATION_PREFIX = 'brewmate.observation.v1.'
type Anchor = { logId: string; createdAt: number; startedAt: number }
type DurationSource = Extract<BrewLogFieldSourceV1, { kind: 'timer' | 'estimated' }>
type Context = { method: 'v60'; recipeId: string | null; durationS: number | null; durationSource: DurationSource | null }

export interface BrewObservationV1 {
  version: 1
  source: 'user_reported'
  recordedAtMs: number
  cup: Anchor
  context: Context
  /** Null = explicitly cleared; no stored envelope = never recorded. */
  answers: BrewOperatorObservation | null
}

type ReadIO = {
  store: Pick<Storage, 'getItem'>
  readLogs: () => readonly BrewLog[] | null
  readDeleted: () => Readonly<Record<string, number>>
}
export interface BrewObservationIO extends ReadIO {
  store: Pick<Storage, 'getItem' | 'setItem'>
  mutate: <T>(operation: () => T) => Promise<T>
  now: () => number
}
export type BrewObservationRead =
  | { kind: 'missing'; raw: null }
  | { kind: 'saved' | 'cleared'; raw: string; record: BrewObservationV1 }
  | { kind: 'unavailable'; reason: string }

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value))
const only = (value: Record<string, unknown>, keys: readonly string[]) =>
  Reflect.ownKeys(value).every(key => typeof key === 'string' && keys.includes(key))
const exact = (value: Record<string, unknown>, keys: readonly string[]) =>
  only(value, keys) && keys.every(key => Object.hasOwn(value, key))
const id = (value: unknown): value is string =>
  typeof value === 'string' && !!value.trim() && !Object.hasOwn(Object.prototype, value)
const timestamp = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0)
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0
const nonnegative = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && !Object.is(value, -0)

function validAnchor(value: unknown): value is Anchor {
  return object(value) && exact(value, ['logId', 'createdAt', 'startedAt']) && id(value.logId) &&
    timestamp(value.createdAt) && value.createdAt > 0 && timestamp(value.startedAt) && value.startedAt > 0 && value.startedAt <= value.createdAt
}

export function brewObservationKey(log: Pick<BrewLog, 'id' | 'createdAt' | 'startedAt'>): string | undefined {
  const anchor = { logId: log.id, createdAt: log.createdAt, startedAt: log.startedAt }
  return validAnchor(anchor) ? BREW_OBSERVATION_PREFIX + JSON.stringify([anchor.logId, anchor.createdAt, anchor.startedAt]) : undefined
}

function validDurationSource(value: unknown): value is DurationSource | null {
  if (value === null) return true
  if (!object(value)) return false
  if (value.kind === 'timer') return exact(value, ['kind', 'clock', 'capturedAtMs']) &&
    value.clock === 'app_wall_clock' && timestamp(value.capturedAtMs)
  return value.kind === 'estimated' && exact(value, ['kind', 'estimatedAtMs', 'method', 'version', 'inputs']) &&
    timestamp(value.estimatedAtMs) && typeof value.method === 'string' && !!value.method.trim() &&
    typeof value.version === 'string' && !!value.version.trim() && Array.isArray(value.inputs) &&
    Array.from(value.inputs).every(input => typeof input === 'string' && !!input.trim())
}

function validContext(value: unknown): value is Context {
  return object(value) && exact(value, ['method', 'recipeId', 'durationS', 'durationSource']) && value.method === 'v60' &&
    (value.recipeId === null || id(value.recipeId)) && (value.durationS === null || nonnegative(value.durationS)) &&
    validDurationSource(value.durationSource) && (value.durationS !== null || value.durationSource === null)
}

function cleanAnswers(value: unknown): BrewOperatorObservation | null | undefined {
  if (value === null) return null
  if (!object(value) || !only(value, ['finish','flow','pourCount','pouringDurationS'])) return
  const { finish, flow, pourCount, pouringDurationS } = value
  const result: BrewOperatorObservation = {}
  if (finish !== undefined) {
    if (finish !== 'with-timer' && finish !== 'timer-left-running' && finish !== 'unknown') return
    result.finish = finish
  }
  if (flow !== undefined) {
    if (flow !== 'slow' && flow !== 'normal' && flow !== 'fast' && flow !== 'unknown') return
    result.flow = flow
  }
  if (pourCount !== undefined) {
    if (!positive(pourCount) || !Number.isSafeInteger(pourCount)) return
    result.pourCount = pourCount
  }
  if (pouringDurationS !== undefined) {
    if (!positive(pouringDurationS)) return
    result.pouringDurationS = pouringDurationS
  }
  return Object.keys(result).length ? result : undefined
}

/** Unknown versions/keys/ambiguous JSON are never projected into a valid report. */
export function parseBrewObservation(raw: string): BrewObservationV1 | null {
  if (inspectRawJsonFidelity(raw) !== 'ok') return null
  try {
    const value: unknown = JSON.parse(raw)
    if (!object(value) || !exact(value, ['version','source','recordedAtMs','cup','context','answers']) ||
        value.version !== 1 || value.source !== 'user_reported' || !timestamp(value.recordedAtMs) ||
        !validAnchor(value.cup) || !validContext(value.context)) return null
    const answers = cleanAnswers(value.answers)
    return answers === undefined ? null : { version: 1, source: 'user_reported', recordedAtMs: value.recordedAtMs,
      cup: value.cup, context: value.context, answers }
  } catch { return null }
}

function binding(log: BrewLog): { cup: Anchor; context: Context } | undefined {
  const cup = { logId: log.id, createdAt: log.createdAt, startedAt: log.startedAt }
  if (!validAnchor(cup)) return
  // Do not turn malformed/future provenance into ordinary missing evidence.
  const projected = sanitizeBrewLogProvenance(log)
  if (log.provenance !== undefined && (log.provenance.version !== 1 ||
      stableJson(projected.provenance) !== stableJson(log.provenance))) return
  const context = {
    method: log.method, recipeId: log.recipeId === undefined ? null : log.recipeId,
    durationS: log.durationS === undefined ? null : log.durationS,
    durationSource: log.provenance?.fields?.durationS ?? null,
  }
  return validContext(context) ? { cup, context } : undefined
}

function currentBinding(expected: BrewLog, io: ReadIO) {
  const key = brewObservationKey(expected)
  const wanted = binding(expected)
  if (!key || !wanted) throw new Error('Исходные данные чашки не подтверждены.')
  const matches = io.readLogs()?.filter(log => log && log.id === expected.id)
  const current = matches?.[0]
  if (matches?.length !== 1 || !current ||
      (current.updatedAt !== undefined && !timestamp(current.updatedAt))) throw new Error('Чашка изменилась или удалена.')
  const deleted = io.readDeleted()
  // A marker covering this cup's creation also withholds an old sidecar if
  // a generic LWW merge later reintroduces the same anchor with newer updatedAt.
  if (Object.hasOwn(deleted, current.id) && (!timestamp(deleted[current.id]) ||
      deleted[current.id] >= current.createdAt || deleted[current.id] >= (current.updatedAt ?? 0))) {
    throw new Error('Чашка удалена или метка удаления не подтверждена.')
  }
  if (stableJson(binding(current)) !== stableJson(wanted)) throw new Error('Исходные данные чашки изменились.')
  return { key, ...wanted }
}

const unavailable = (reason: string): BrewObservationRead => ({ kind: 'unavailable', reason })
const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'Не удалось прочитать или сохранить наблюдение.'
// Read and validate the same raw string before decoding. The shared journal
// readers use JSON.parse first, which cannot expose duplicate member names.
function checkedRaw(store: ReadIO['store'], key: string, empty: string): unknown {
  const raw = store.getItem(key) ?? empty
  if (inspectRawJsonFidelity(raw) !== 'ok') throw new Error('Исходные данные журнала повреждены или неоднозначны.')
  return JSON.parse(raw)
}

function checkedJournal(store: ReadIO['store']): readonly BrewLog[] {
  const entries = checkedRaw(store, 'brewmate.logs.v1', '[]')
  if (!Array.isArray(entries) || entries.some(entry => !object(entry) || !id(entry.id)) ||
      wouldDiscardOpaqueCurveEvidence({ logs: entries })) throw new Error('Исходный журнал не подтверждён.')
  // Keep the existing protected-journal rule: refuse when its display
  // projection would discard opaque fields, but never use that projection.
  for (const entry of entries) {
    if (retainsOpaqueCupFields(entry, undefined)) continue
    const [projected] = sanitizeData({ logs: [entry] }).logs
    if (!retainsOpaqueCupFields(entry, projected ? logForStorage(projected) : undefined)) {
      throw new Error('Исходный журнал содержит несовместимые данные.')
    }
  }
  return entries as BrewLog[]
}

function checkedDeleted(store: ReadIO['store']): Readonly<Record<string, number>> {
  const markers = checkedRaw(store, 'brewmate.deleted.v1', '{}')
  if (!object(markers) || !Object.entries(markers).every(([key, value]) => id(key) && timestamp(value))) {
    throw new Error('Исходные метки удаления не подтверждены.')
  }
  return markers as Record<string, number>
}

function defaultIO(): BrewObservationIO {
  const store = localStorage
  return { store, readLogs: () => checkedJournal(store), readDeleted: () => checkedDeleted(store),
    mutate: withJournalMutation, now: Date.now }
}

export function readBrewObservation(log: BrewLog, dependencies?: ReadIO): BrewObservationRead {
  try {
    const io = dependencies ?? defaultIO()
    const { key, cup, context } = currentBinding(log, io)
    const raw = io.store.getItem(key)
    // An ordinary journal writer need not hold the report lock. Recheck anchor
    // and source before exposing a report; a replaced/deleted cup never borrows it.
    currentBinding(log, io)
    if (raw === null) return { kind: 'missing', raw: null }
    const record = parseBrewObservation(raw)
    if (!record || stableJson(record.cup) !== stableJson(cup) || stableJson(record.context) !== stableJson(context)) {
      return unavailable('Наблюдение не относится к текущим данным чашки или имеет неизвестный формат. Исходная запись сохранена.')
    }
    return { kind: record.answers === null ? 'cleared' : 'saved', raw, record }
  } catch (error) { return unavailable(errorMessage(error)) }
}

/** Explicit Save/Clear only. No journal rewrite; lock serializes cooperating
 * report writers. Parent and raw report are rechecked before/after one write. */
export async function saveBrewObservation(log: BrewLog, expectedRaw: string | null,
  answers: BrewOperatorObservation | null, dependencies?: BrewObservationIO): Promise<BrewObservationRead> {
  try {
    const io = dependencies ?? defaultIO()
    const cleaned = cleanAnswers(answers)
    if (cleaned === undefined) return unavailable('Наблюдение заполнено некорректно.')
    const initial = binding(log)
    if (!initial) return unavailable('Исходные данные чашки не подтверждены.')
    const initialWitness = stableJson(initial)
    return await io.mutate(() => {
      if (stableJson(binding(log)) !== initialWitness) return unavailable('Исходные данные чашки изменились.')
      const current = readBrewObservation(log, io)
      if (current.kind === 'unavailable') return current
      if (current.raw !== expectedRaw) return unavailable('Наблюдение изменилось в другой вкладке. Ваши ответы не сохранены.')
      const { key, cup, context } = currentBinding(log, io)
      if (io.store.getItem(key) !== expectedRaw) return unavailable('Наблюдение изменилось в другой вкладке. Ваши ответы не сохранены.')
      if (current.kind !== 'missing' && stableJson(current.record.answers) === stableJson(cleaned)) return current
      const now = io.now()
      if (!timestamp(now)) return unavailable('Время записи не подтверждено.')
      const record: BrewObservationV1 = { version: 1, source: 'user_reported', recordedAtMs: now, cup, context, answers: cleaned }
      const raw = JSON.stringify(record)
      // No blind retry or rollback: a thrown setItem may still have committed.
      try { io.store.setItem(key, raw) } catch { /* independently confirm below */ }
      const confirmed = readBrewObservation(log, io)
      return confirmed.kind !== 'unavailable' && confirmed.raw === raw ? confirmed :
        unavailable('Сохранение наблюдения не подтверждено. Проверьте запись и повторите действие.')
    })
  } catch (error) { return unavailable(errorMessage(error)) }
}
