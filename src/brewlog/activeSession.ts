import { waterSnapshot, type WaterSnapshot } from '../water/profiles'
import type { Recipe, WeightSample } from '../types'
import { stableJson } from '../sync/merge'
import { downsample } from './curve'
import { reportStorageError, safeWrite } from '../storageError'

export type ActiveBrewStatus = 'run' | 'pause' | 'done'

export interface ActiveBrewSession {
  recipeId: string
  status: ActiveBrewStatus
  elapsed: number
  savedAt: number
  samples: WeightSample[]
  waterSnapshot?: WaterSnapshot
  entryId?: string
  planWitness?: string
  gaps?: TimeGap[]
}

/** Wall time the monotonic clock cannot vouch for: after `at` counted seconds, `s` more may have passed. */
export type TimeGap = { at: number; s: number }

export interface RestoredActiveBrewSession {
  status: 'pause' | 'done'
  elapsed: number
  samples: WeightSample[]
  waterSnapshot?: WaterSnapshot
  restored: true
  entryId?: string
}

interface StoredActiveBrewSession extends ActiveBrewSession {
  version: 1
}

type StorageReader = Pick<Storage, 'getItem' | 'removeItem'>
type StorageWriter = Pick<Storage, 'setItem'>

const VERSION = 1
const MAX_CURVE_POINTS = 240
const ENTRY_ID = /^[a-f0-9]{20}$/
const KEY_PREFIX = 'brewmate.active-brew.v1:'

// Favorite and last-write metadata are not changes to the brewing plan.
export function brewPlanWitness(recipe: Recipe): string {
  const { favorite: _favorite, updatedAt: _updatedAt, ...plan } = recipe
  return stableJson(plan)
}

export const activeBrewSessionKey = (recipeId: string): string =>
  KEY_PREFIX + encodeURIComponent(recipeId)

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function validStatus(value: unknown): value is ActiveBrewStatus {
  return value === 'run' || value === 'pause' || value === 'done'
}

const validGaps = (value: unknown): value is TimeGap[] => Array.isArray(value) && value.every(gap =>
  isRecord(gap) && [gap.at, gap.s].every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0))

function isValidInstrumentEvidenceV1(value: unknown, grams: number): value is NonNullable<WeightSample['evidence']> {
  if (!isRecord(value) || value.version !== 1 || value.kind !== 'instrument_reading' || !isRecord(value.instrument)) {
    return false
  }

  const instrument = value.instrument
  const deviceValueG = value.deviceValueG
  const siteTareOffsetG = value.siteTareOffsetG
  if (
    instrument.type !== 'scale'
    || instrument.transport !== 'web_bluetooth'
    || typeof instrument.driverId !== 'string' || !instrument.driverId.trim()
    || (instrument.driverLabel !== undefined && (typeof instrument.driverLabel !== 'string' || !instrument.driverLabel.trim()))
    || value.sourceUnit !== 'г'
    || typeof deviceValueG !== 'number' || !Number.isFinite(deviceValueG)
    || typeof siteTareOffsetG !== 'number' || !Number.isFinite(siteTareOffsetG)
    || typeof value.deviceStable !== 'boolean'
    || typeof value.receivedAtMs !== 'number' || !Number.isFinite(value.receivedAtMs) || value.receivedAtMs < 0
  ) return false

  const expectedGrams = deviceValueG - siteTareOffsetG
  return Number.isFinite(expectedGrams) && Math.round(expectedGrams * 10) / 10 === grams
}

function sanitizeSample(value: unknown): WeightSample | undefined {
  if (
    !isRecord(value)
    || typeof value.t !== 'number' || !Number.isFinite(value.t) || value.t < 0
    || typeof value.g !== 'number' || !Number.isFinite(value.g)
  ) return undefined

  /* Preserve additive fields from newer clients while sanitizing known v1 evidence. */
  const sample = { ...value } as unknown as WeightSample
  if (!Object.prototype.hasOwnProperty.call(value, 'evidence')) return sample

  const evidence = value.evidence
  /* Unknown future versions are opaque; do not destroy data written by a newer client. */
  if (isRecord(evidence)
    && Object.prototype.hasOwnProperty.call(evidence, 'version')
    && evidence.version !== 1) {
    return sample
  }

  if (isValidInstrumentEvidenceV1(evidence, value.g)) return sample

  delete sample.evidence
  return sample
}

function sanitizeSamples(value: unknown): WeightSample[] {
  if (!Array.isArray(value)) return []
  const samples = value
    .map(sanitizeSample)
    .filter((sample): sample is WeightSample => sample !== undefined)
  return downsample(samples, MAX_CURVE_POINTS)
}

function removeCorruptSession(storage: StorageReader, key: string): void {
  try {
    storage.removeItem(key)
  } catch (error) {
    reportStorageError(key, error, 'remove')
  }
}

function parseSession(raw: string, recipeId: string): ActiveBrewSession | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)
      || parsed.version !== VERSION
      || parsed.recipeId !== recipeId
      || !validStatus(parsed.status)
      || typeof parsed.elapsed !== 'number'
      || !Number.isFinite(parsed.elapsed)
      || parsed.elapsed < 0
      || typeof parsed.savedAt !== 'number'
      || !Number.isFinite(parsed.savedAt)
      || parsed.savedAt < 0
      || (parsed.gaps !== undefined && !validGaps(parsed.gaps))
      || (parsed.planWitness !== undefined && (typeof parsed.planWitness !== 'string' || !parsed.planWitness))
      || (parsed.entryId !== undefined && (parsed.status !== 'done' || typeof parsed.entryId !== 'string' || !ENTRY_ID.test(parsed.entryId)))) {
      return null
    }

    return {
      recipeId,
      ...(typeof parsed.planWitness === 'string' ? { planWitness: parsed.planWitness } : {}),
      ...(typeof parsed.entryId === 'string' ? { entryId: parsed.entryId } : {}),
      ...(validGaps(parsed.gaps) && parsed.gaps.length ? { gaps: parsed.gaps } : {}),
      status: parsed.status,
      elapsed: parsed.elapsed,
      savedAt: parsed.savedAt,
      waterSnapshot: waterSnapshot(parsed.waterSnapshot),
      samples: sanitizeSamples(parsed.samples),
    }
  } catch {
    return null
  }
}

function readSession(storage: StorageReader, recipeId: string): ActiveBrewSession | null {
  const key = activeBrewSessionKey(recipeId)
  let raw: string | null

  try {
    raw = storage.getItem(key)
  } catch (error) {
    reportStorageError(key, error)
    return null
  }
  if (raw === null) return null

  const session = parseSession(raw, recipeId)
  if (!session) removeCorruptSession(storage, key)
  return session
}

/** Persist one unfinished session separately from BrewLog and AppData. */
export function saveActiveBrewSession(storage: StorageWriter, session: ActiveBrewSession): boolean {
  if (!session.recipeId
    || !validStatus(session.status)
    || !Number.isFinite(session.elapsed) || session.elapsed < 0
    || !Number.isFinite(session.savedAt) || session.savedAt < 0
    || (session.planWitness !== undefined && (typeof session.planWitness !== 'string' || !session.planWitness))
    || (session.entryId !== undefined && (session.status !== 'done' || !ENTRY_ID.test(session.entryId)))) {
    reportStorageError(activeBrewSessionKey(session.recipeId), new Error('Некорректная сессия заваривания'))
    return false
  }

  const stored: StoredActiveBrewSession = {
    version: VERSION,
    recipeId: session.recipeId,
    ...(session.planWitness ? { planWitness: session.planWitness } : {}),
    status: session.status,
    ...(session.entryId ? { entryId: session.entryId } : {}),
    ...(session.gaps?.length ? { gaps: session.gaps } : {}),
    elapsed: session.elapsed,
    savedAt: session.savedAt,
    waterSnapshot: waterSnapshot(session.waterSnapshot),
    samples: sanitizeSamples(session.samples),
  }
  return safeWrite(storage, activeBrewSessionKey(session.recipeId), stored)
}

/**
 * Read a draft for one recipe. A running session is never resumed automatically:
 * elapsed wall-clock time is projected, then the restored session is paused.
 */
export function restoreActiveBrewSession(
  storage: StorageReader,
  recipeId: string,
  totalSeconds: number,
  now = Date.now(),
  manualFinish = false,
): RestoredActiveBrewSession | null {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0 || !Number.isFinite(now)) return null
  const saved = readSession(storage, recipeId)
  return saved ? projectActiveBrewSession(saved, totalSeconds, now, manualFinish) : null
}

/** Project the already-validated original read; do not re-read mutable bytes. */
export function projectActiveBrewSession(saved: ActiveBrewSession, totalSeconds: number, now: number, manualFinish: boolean): RestoredActiveBrewSession | null {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0 || !Number.isFinite(now)) return null
  const projectedElapsed = saved.status === 'run'
    ? saved.elapsed + Math.max(0, now - saved.savedAt) / 1000
    : saved.elapsed
  const elapsed = manualFinish ? projectedElapsed : Math.min(totalSeconds, projectedElapsed)
  const status = saved.status === 'done' || (!manualFinish && elapsed >= totalSeconds) ? 'done' : 'pause'

  return {
    status,
    elapsed,
    ...(saved.entryId ? { entryId: saved.entryId } : {}),
    waterSnapshot: saved.waterSnapshot,
    samples: saved.samples,
    restored: true,
  }
}

type ActiveBrewInspection =
  | { kind: 'none' | 'unknown' }
  | { kind: 'present'; status: ActiveBrewStatus }

/** A recipe-list read must never trigger the timer's restore cleanup. */
export function inspectActiveBrewSession(
  storage: Pick<Storage, 'getItem'>,
  recipeId: string,
): ActiveBrewInspection {
  try {
    const raw = storage.getItem(activeBrewSessionKey(recipeId))
    if (raw === null) return { kind: 'none' }
    const session = parseSession(raw, recipeId)
    return session ? { kind: 'present', status: session.status } : { kind: 'unknown' }
  } catch {
    return { kind: 'unknown' }
  }
}

export type BrewPlanInspection =
  | { kind: 'none' }
  | { kind: 'match'; session: ActiveBrewSession }
  | { kind: 'blocked'; raw?: string; reason: 'unbound' | 'changed' | 'unreadable' }

/** No destructive cleanup or automatic upgrade: old drafts have no evidence
 * tying their elapsed time and samples to today's recipe. */
export function inspectBrewPlan(storage: Pick<Storage, 'getItem'>, recipeId: string, witness: string): BrewPlanInspection {
  try {
    const raw = storage.getItem(activeBrewSessionKey(recipeId))
    if (raw === null) return { kind: 'none' }
    const session = parseSession(raw, recipeId)
    if (!session) return { kind: 'blocked', raw, reason: 'unreadable' }
    if (!session.planWitness) return { kind: 'blocked', raw, reason: 'unbound' }
    return session.planWitness === witness ? { kind: 'match', session } : { kind: 'blocked', raw, reason: 'changed' }
  } catch { return { kind: 'blocked', reason: 'unreadable' } }
}

export function getActiveBrewSessionStatus(
  storage: Pick<Storage, 'getItem'>,
  recipeId: string,
): ActiveBrewStatus | null {
  const inspected = inspectActiveBrewSession(storage, recipeId)
  return inspected.kind === 'present' ? inspected.status : null
}

export function hasActiveBrewSession(storage: StorageReader, recipeId: string): boolean {
  return getActiveBrewSessionStatus(storage, recipeId) !== null
}


export function beginActiveBrewSession(
  storage: StorageReader & StorageWriter,
  session: ActiveBrewSession,
): { cleared: boolean; saved: boolean } {
  if (!clearActiveBrewSession(storage, session.recipeId)) {
    return { cleared: false, saved: false }
  }
  return { cleared: true, saved: saveActiveBrewSession(storage, session) }
}

/** Clear only after the brew is logged, explicitly reset, or its recipe is deleted. */
export function clearActiveBrewSession(
  storage: Pick<Storage, 'removeItem'>,
  recipeId: string,
): boolean {
  const key = activeBrewSessionKey(recipeId)
  try {
    storage.removeItem(key)
    return true
  } catch (error) {
    reportStorageError(key, error, 'remove')
    return false
  }
}
