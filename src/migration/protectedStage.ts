import { DATA_KEYS, EXTRACTION_RECORDS_KEY } from '../storage'
import { inspectRawJson, inspectRawJsonFidelity } from './rawJsonInspection'
import { GRIND_CHECKS_KEY, PHOTO_GRIND_PROFILES_KEY, sanitizeChecks, sanitizePhotoProfiles } from '../grind/store'
import { GRINDER_KEY, sanitizeProfile } from '../grinders/profile'
import { DIAL_IN_PROFILES_KEY } from '../beans/dialInProfile'
import { isGrindSize } from '../grinders/size'
import { matchesExtractionRecordCup, readExtractionRecords } from '../extraction/records'
import { captureLegacySource, inspectLegacyConflicts, type LegacyConflict, type LegacyPreflight, type LegacySourceReader } from './legacyPreflight'

/**
 * Explicit, non-authoritative migration stage (B1). Not wired to the application.
 *
 * Copy the allowlisted legacy capture into a separate protected namespace while
 * leaving the legacy source untouched. This is an immutable copy, not an
 * authoritative migration marker or reader: a clean preflight still does not
 * authorize activation. Import and the authoritative marker are separate slices.
 *
 * Storage boundary: a single reserved localStorage key holding one checksummed
 * envelope. localStorage has no compare-and-swap, so this is NOT an atomic
 * create. Cooperating current clients are serialized by a Web Lock; the write is
 * read back; and an existing stage is never overwritten when it is divergent or
 * unreadable. A non-cooperating writer (an old tab does not know this key, but
 * another script could still write it) can race us, and the read-back catches
 * ONLY a write that lands AFTER our setItem. A writer that lands BETWEEN our
 * getItem and setItem is silently overwritten by our setItem; that is not
 * detected (identity is checked before the write, not re-read under a lock).
 * Per-key setItem is all-or-nothing, so after a restart the key is either absent
 * or a complete envelope; the checksum classifies a damaged value as corrupt.
 * Unknown top-level envelope fields are also classified as corrupt, not ignored.
 */

export const PROTECTED_STAGE_KEY = 'brewmate.migration.protected-stage.v1'
export const STAGE_LOCK_NAME = 'brewmate:migration-stage:v1'

export type ProtectedStageStore = Pick<Storage, 'getItem' | 'setItem'>

/* Reuse the capture shape #156 already exports instead of duplicating it.
   Extract keeps a mutable entries array, which normalizeCapture only reads. */
export type LegacyCapture = Extract<LegacyPreflight, { status: 'captured' }>

export type ProtectedStageResult =
  | { status: 'staged' }
  | { status: 'verified_repeat' }
  | { status: 'divergent' }
  | { status: 'corrupt' }
  | { status: 'quota' }
  | { status: 'write_failed' }
  | { status: 'read_failed' }
  | { status: 'invalid_capture' }
  | { status: 'refused'; reason: 'unsupported' | 'busy' | 'aborted' }

export type StageLock = <T>(operation: () => T) => Promise<T>

export class StageLockError extends Error {
  readonly reason: 'unsupported' | 'busy' | 'aborted'
  constructor(reason: 'unsupported' | 'busy' | 'aborted') {
    super(`Stage lock ${reason}`)
    this.name = 'StageLockError'
    this.reason = reason
  }
}

/** Same bounded Web Lock pattern as journalMutation, under a migration-only name.
 * It serializes cooperating contexts; it does not protect against old clients. */
export function stageLock(
  manager: Pick<LockManager, 'request'> | undefined,
  timeoutMs = 10_000,
): StageLock {
  return async operation => {
    if (!manager) throw new StageLockError('unsupported')
    const controller = new AbortController()
    let timedOut = false
    const timeout = setTimeout(() => { timedOut = true; controller.abort() }, timeoutMs)
    try {
      return await manager.request(
        STAGE_LOCK_NAME,
        { mode: 'exclusive', signal: controller.signal },
        lock => {
          if (timedOut || !lock) throw new StageLockError('busy')
          return operation()
        },
      )
    } catch (error) {
      if (timedOut) throw new StageLockError('busy')
      if (controller.signal.aborted) throw new StageLockError('aborted')
      throw error
    } finally {
      clearTimeout(timeout)
    }
  }
}

type Entry = { key: string; raw: string | null }
type Envelope = { version: 1; stageId: string; capturedAtMs: number; entries: Entry[]; checksum: string }

/* FNV-1a is integrity against accidental damage, not a security primitive:
   same-origin scripts can already read and write this storage. Identity is
   decided by exact raw equality, so a collision cannot accept a different copy. */
function fingerprint(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

function identityOf(entries: readonly Entry[]): string {
  return JSON.stringify({ version: 1, entries: entries.map(entry => [entry.key, entry.raw]) })
}

function stageIdOf(entries: readonly Entry[]): string {
  return fingerprint(identityOf(entries))
}

function checksumOf(envelope: Omit<Envelope, 'checksum'>): string {
  return fingerprint(JSON.stringify({
    version: envelope.version,
    stageId: envelope.stageId,
    capturedAtMs: envelope.capturedAtMs,
    entries: envelope.entries.map(entry => [entry.key, entry.raw]),
  }))
}

/** Only the exact allowlisted keys, in order, with string-or-missing raw values.
 * Rebuilds entries so a foreign capture cannot smuggle extra fields or keys. */
function normalizeCapture(capture: LegacyCapture): Entry[] | null {
  if (!capture || capture.status !== 'captured' || !Array.isArray(capture.entries)) return null
  if (capture.entries.length !== DATA_KEYS.length) return null
  const entries: Entry[] = []
  for (let i = 0; i < DATA_KEYS.length; i++) {
    const entry = capture.entries[i]
    if (!entry || entry.key !== DATA_KEYS[i]) return null
    const raw = entry.raw
    if (raw !== null && typeof raw !== 'string') return null
    entries.push(Object.freeze({ key: DATA_KEYS[i], raw }))
  }
  return Object.freeze(entries) as Entry[]
}

type Parsed = { kind: 'absent' } | { kind: 'corrupt' } | { kind: 'valid'; envelope: Envelope }

function parseEnvelope(raw: string | null): Parsed {
  if (raw === null) return { kind: 'absent' }
  let value: unknown
  try { value = JSON.parse(raw) } catch { return { kind: 'corrupt' } }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { kind: 'corrupt' }
  const envelope = value as Record<string, unknown>
  const keys = Object.keys(envelope)
  if (keys.length !== 5 || !['version', 'stageId', 'capturedAtMs', 'entries', 'checksum'].every(key => keys.includes(key))) {
    return { kind: 'corrupt' }
  }
  if (envelope.version !== 1 || typeof envelope.stageId !== 'string' || typeof envelope.checksum !== 'string') {
    return { kind: 'corrupt' }
  }
  const at = envelope.capturedAtMs
  if (typeof at !== 'number' || !Number.isFinite(at) || at < 0) return { kind: 'corrupt' }
  if (!Array.isArray(envelope.entries) || envelope.entries.length !== DATA_KEYS.length) return { kind: 'corrupt' }
  const entries: Entry[] = []
  for (let i = 0; i < DATA_KEYS.length; i++) {
    const entry = envelope.entries[i] as Record<string, unknown> | null
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return { kind: 'corrupt' }
    if (Object.keys(entry).length !== 2 || entry.key !== DATA_KEYS[i]) return { kind: 'corrupt' }
    if (entry.raw !== null && typeof entry.raw !== 'string') return { kind: 'corrupt' }
    entries.push({ key: DATA_KEYS[i], raw: entry.raw as string | null })
  }
  const parsed: Envelope = { version: 1, stageId: envelope.stageId, capturedAtMs: at, entries, checksum: envelope.checksum }
  if (parsed.stageId !== stageIdOf(entries)) return { kind: 'corrupt' }
  const { checksum, ...rest } = parsed
  if (checksum !== checksumOf(rest)) return { kind: 'corrupt' }
  return { kind: 'valid', envelope: parsed }
}

/** The same exact B1 representation is used by both storage paths. */
function serializeEnvelope(entries: Entry[], capturedAtMs: number): string {
  const stageId = stageIdOf(entries)
  const withoutChecksum = { version: 1 as const, stageId, capturedAtMs, entries }
  return JSON.stringify({ ...withoutChecksum, checksum: checksumOf(withoutChecksum) })
}

function isQuota(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const name = 'name' in error ? error.name : undefined
  const code = 'code' in error ? error.code : undefined
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED' || code === 22 || code === 1014
}

/**
 * Stage one captured legacy source. The source is never read or written here;
 * only the passed capture value is copied. Results intentionally carry no user
 * values, keys or hashes, so they are safe to surface or log.
 */
export async function stageProtectedCapture(
  capture: LegacyCapture,
  store: ProtectedStageStore,
  lock: StageLock = stageLock(globalThis.navigator?.locks),
  options: { now?: () => number } = {},
): Promise<ProtectedStageResult> {
  const entries = normalizeCapture(capture)
  if (!entries) return { status: 'invalid_capture' }
  const capturedAtMs = (options.now ?? Date.now)()
  // An invalid injected clock is a caller bug, not legacy data: classify as
  // write_failed rather than invalid_capture, so it never implies bad input.
  if (!Number.isFinite(capturedAtMs) || capturedAtMs < 0) return { status: 'write_failed' }

  try {
    return await lock(() => {
      let raw: string | null
      try { raw = store.getItem(PROTECTED_STAGE_KEY) } catch { return { status: 'read_failed' } as const }
      const existing = parseEnvelope(raw)
      if (existing.kind === 'corrupt') return { status: 'corrupt' } as const
      if (existing.kind === 'valid') {
        const same = existing.envelope.entries.every((entry, i) => entry.raw === entries[i].raw)
        return { status: same ? 'verified_repeat' : 'divergent' } as const
      }

      const serialized = serializeEnvelope(entries, capturedAtMs)
      try { store.setItem(PROTECTED_STAGE_KEY, serialized) }
      catch (error) { return isQuota(error) ? { status: 'quota' } as const : { status: 'write_failed' } as const }

      // Read-back is the only proof we have that our value survived the write.
      try { if (store.getItem(PROTECTED_STAGE_KEY) !== serialized) return { status: 'write_failed' } as const }
      catch { return { status: 'read_failed' } as const }
      return { status: 'staged' } as const
    })
  } catch (error) {
    if (error instanceof StageLockError) return { status: 'refused', reason: error.reason }
    return { status: 'write_failed' }
  }
}

/** B2b1: byte encoding and limited inspection only; not an activation grant. */
export type ProtectedStageEncoding =
  | { status: 'encoded'; raw: string }
  | { status: 'invalid_capture' }
  | { status: 'invalid_clock' }

export type ProtectedStageInspection =
  | { status: 'absent' }
  | { status: 'corrupt' }
  | { status: 'shared_identity_checked' }
  | { status: 'blocked'; reason: 'invalid_json' | 'ambiguous_json' | 'raw_json_limit' }
  | { status: 'blocked'; reason: 'legacy_conflicts'; findings: LegacyConflict[] }

/**
 * Encode once for explicit non-authoritative staging. Keep the returned raw
 * string unchanged for a retry (the timestamp is part of the exact bytes).
 * Encoding is not semantic validation. Raw can contain private user data;
 * never log it or include it in diagnostics.
 */
export function encodeProtectedCapture(capture: LegacyCapture, capturedAtMs: number): ProtectedStageEncoding {
  if (!Number.isFinite(capturedAtMs) || capturedAtMs < 0) return { status: 'invalid_clock' }
  try {
    const entries = normalizeCapture(capture)
    if (!entries) return { status: 'invalid_capture' }
    return { status: 'encoded', raw: serializeEnvelope(entries, capturedAtMs) }
  } catch {
    // Foreign input or getters can throw. Do not expose their values/errors.
    return { status: 'invalid_capture' }
  }
}

/**
 * Inspect the persisted envelope, without writing or returning its contents.
 * This only verifies the B1 format/checksum, JSON syntax of the allowlisted
 * raw strings and the six shared-ID collections. Under the protected retired-ID
 * policy, even a live record newer than its marker is ambiguous. Keep the
 * source and stage unchanged; do not choose a winner or silently sanitize.
 *
 * A clean result is NOT full semantic validation or permission to activate:
 * extraction/cup anchors, photo profiles, grinder, numeric fidelity,
 * source drift, storage durability and the activation marker are separate.
 * The B1 checksum detects accidental damage; it is not authentication.
 */
export function inspectProtectedStage(raw: string | null): ProtectedStageInspection {
  if (raw === null) return { status: 'absent' }
  if (typeof raw !== 'string') return { status: 'corrupt' }
  // Check the outer envelope before JSON.parse can erase duplicate members.
  const envelopeCheck = inspectRawJson(raw)
  if (envelopeCheck === 'raw_json_limit') return { status: 'blocked', reason: envelopeCheck }
  if (envelopeCheck !== 'ok') return { status: 'corrupt' }
  const parsed = parseEnvelope(raw)
  if (parsed.kind === 'absent') return { status: 'absent' }
  if (parsed.kind === 'corrupt') return { status: 'corrupt' }

  const entries = parsed.envelope.entries
  const markerKey = 'brewmate.deleted.v1'
  let blankMarkerId = false
  try {
    for (const entry of entries) {
      if (entry.raw === null) continue
      const rawCheck = inspectRawJson(entry.raw)
      if (rawCheck !== 'ok') return { status: 'blocked', reason: rawCheck }
      const value: unknown = JSON.parse(entry.raw)
      // Match the protected SQL contract without trimming or dropping any stored ID.
      if (entry.key === markerKey && value !== null && typeof value === 'object' && !Array.isArray(value)) {
        blankMarkerId = Object.keys(value).some(id => !id.trim())
      }
    }
  } catch {
    return { status: 'blocked', reason: 'invalid_json' }
  }

  const findings = inspectLegacyConflicts({ status: 'captured', entries })
  if (blankMarkerId && !findings.some(finding => finding.code === 'invalid_markers')) {
    findings.unshift({ key: markerKey, code: 'invalid_markers' })
  }
  if (findings.length > 0) return { status: 'blocked', reason: 'legacy_conflicts', findings }
  return { status: 'shared_identity_checked' }
}

/** B2b2a: still a limited diagnostic; never an activation grant. */
export type ProtectedExtractionInspection =
  | Exclude<ProtectedStageInspection, { status: 'shared_identity_checked' }>
  | { status: 'extraction_identity_checked' }
  | { status: 'blocked'; reason: 'invalid_extraction' | 'pending_or_unsupported_extraction' |
      'duplicate_extraction_id' | 'unverified_cup' }

/**
 * Inspect immutable observation identities without promoting ambiguous local
 * staging witnesses. Reuse the ordinary extraction envelope parser and exact
 * cup matcher, but reject even identical duplicate records instead of
 * deduplicating. Unknown nested measurement JSON is not interpreted.
 *
 * The stage remains untouched. Orphans, retired parents, unsupported outer
 * formats and staged recovery envelopes must be explicitly resolved; a clean
 * result checks only the documented identities, not readiness to activate.
 */
export function inspectProtectedExtraction(raw: string | null): ProtectedExtractionInspection {
  const prior = inspectProtectedStage(raw)
  if (prior.status !== 'shared_identity_checked') return prior

  const parsed = parseEnvelope(raw)
  if (parsed.kind !== 'valid') return { status: 'corrupt' }
  const extractionRaw = parsed.envelope.entries.find(entry => entry.key === EXTRACTION_RECORDS_KEY)?.raw
  if (extractionRaw === null) return { status: 'extraction_identity_checked' }
  if (extractionRaw === undefined) return { status: 'corrupt' }

  try {
    const value: unknown = JSON.parse(extractionRaw)
    if (!Array.isArray(value)) return { status: 'blocked', reason: 'pending_or_unsupported_extraction' }

    const seen = new Set<string>()
    for (const candidate of value as unknown[]) {
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
        return { status: 'blocked', reason: 'invalid_extraction' }
      }
      const id = (candidate as Record<string, unknown>).id
      if (typeof id !== 'string' || !id.trim()) return { status: 'blocked', reason: 'invalid_extraction' }
      if (seen.has(id)) return { status: 'blocked', reason: 'duplicate_extraction_id' }
      seen.add(id)
    }
    const records = readExtractionRecords(value)
    if (!records || records.length !== value.length) return { status: 'blocked', reason: 'invalid_extraction' }

    // Earlier shared-identity inspection established array shape, string IDs
    // and uniqueness. Witness fields must still match exact finite numbers;
    // matchesExtractionRecordCup rejects absent/invalid record anchors.
    const logsRaw = parsed.envelope.entries.find(entry => entry.key === 'brewmate.logs.v1')?.raw
    if (logsRaw === undefined) return { status: 'corrupt' }
    const logs = JSON.parse(logsRaw ?? '[]') as { id: string; createdAt: number; startedAt: number }[]
    const parents = new Map(logs.map(log => [log.id, log]))
    for (const record of records) {
      const parent = parents.get(record.logId)
      if (!parent || !matchesExtractionRecordCup(record, parent)) {
        return { status: 'blocked', reason: 'unverified_cup' }
      }
    }
    return { status: 'extraction_identity_checked' }
  } catch {
    // Existing parsers may throw on invalid outer or non-JSON nested values.
    // Never surface raw input, IDs or exception details.
    return { status: 'blocked', reason: 'invalid_extraction' }
  }
}

/** B2b2b: limited grind evidence and profile shape inspection. */
export type ProtectedGrindInspection =
  | Exclude<ProtectedExtractionInspection, { status: 'extraction_identity_checked' }>
  | { status: 'grind_profile_checked' }
  | { status: 'blocked'; reason: 'invalid_grind_checks' | 'invalid_photo_profiles' |
      'duplicate_photo_profile' | 'invalid_grinder_profile' }

function dataObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** The ordinary profile reader normalizes known fields. Compare only those
 * fields to detect loss, never use its output as the imported snapshot.
 * Unknown metadata is kept in the original raw bytes. */
function hasExactGrinderFields(value: unknown): boolean {
  if (!dataObject(value) || !dataObject(value.calibration)) return false
  const projected = sanitizeProfile(value)
  if (Object.hasOwn(value, 'grinder')) {
    if (!dataObject(value.grinder) || typeof value.grinder.id !== 'string' ||
      !projected.grinder || projected.grinder.id !== value.grinder.id) return false
    if (Object.hasOwn(value.grinder, 'label') &&
      (typeof value.grinder.label !== 'string' || projected.grinder.label !== value.grinder.label)) return false
  }
  if (Object.hasOwn(value, 'redClix') &&
    (typeof value.redClix !== 'boolean' || projected.redClix !== value.redClix)) return false
  for (const [size, setting] of Object.entries(value.calibration)) {
    if (!isGrindSize(size) || typeof setting !== 'string' || projected.calibration[size] !== setting) return false
  }
  return true
}

/**
 * Inspect only collection survival and known profile identities/fields.
 * Reuse existing reader constraints (including caps) to detect loss without
 * rewriting, normalizing or choosing a winner. A historical photo check may
 * have fallen out of the capped checks collection, so its existence is not
 * inferred or required here. Optional grind-check field validity, unknown
 * fields, source drift and activation remain separate concerns.
 */
export function inspectProtectedGrind(raw: string | null): ProtectedGrindInspection {
  const prior = inspectProtectedExtraction(raw)
  if (prior.status !== 'extraction_identity_checked') return prior
  const parsed = parseEnvelope(raw)
  if (parsed.kind !== 'valid') return { status: 'corrupt' }
  const read = (key: string) => parsed.envelope.entries.find(entry => entry.key === key)?.raw
  const checksRaw = read(GRIND_CHECKS_KEY)
  const photoRaw = read(PHOTO_GRIND_PROFILES_KEY)
  const grinderRaw = read(GRINDER_KEY)
  if (checksRaw === undefined || photoRaw === undefined || grinderRaw === undefined) return { status: 'corrupt' }

  try {
    if (checksRaw !== null) {
      const checks: unknown = JSON.parse(checksRaw)
      if (!Array.isArray(checks) || sanitizeChecks(checks).length !== checks.length) {
        return { status: 'blocked', reason: 'invalid_grind_checks' }
      }
    }
  } catch { return { status: 'blocked', reason: 'invalid_grind_checks' } }

  try {
    if (photoRaw !== null) {
      const photos: unknown = JSON.parse(photoRaw)
      if (!Array.isArray(photos)) return { status: 'blocked', reason: 'invalid_photo_profiles' }
      const accepted = sanitizePhotoProfiles(photos)
      if (accepted.length !== photos.length) return { status: 'blocked', reason: 'invalid_photo_profiles' }
      const identities = new Set<string>()
      for (const profile of accepted) {
        if (!profile.grinderId.trim() || !profile.checkId.trim()) return { status: 'blocked', reason: 'invalid_photo_profiles' }
        // Match mergePhotoProfiles' composite identity, not a joined string.
        const identity = JSON.stringify([profile.grinderId, profile.size])
        if (identities.has(identity)) return { status: 'blocked', reason: 'duplicate_photo_profile' }
        identities.add(identity)
      }
    }
  } catch { return { status: 'blocked', reason: 'invalid_photo_profiles' } }

  try {
    if (grinderRaw !== null && !hasExactGrinderFields(JSON.parse(grinderRaw))) {
      return { status: 'blocked', reason: 'invalid_grinder_profile' }
    }
  } catch { return { status: 'blocked', reason: 'invalid_grinder_profile' } }
  return { status: 'grind_profile_checked' }
}

/** B2b3a: observed source equality is not permission to activate. */
export type ProtectedSourceInspection =
  | Exclude<ProtectedGrindInspection, { status: 'grind_profile_checked' }>
  | { status: 'observed_source_match' }
  | Extract<LegacyPreflight, { status: 'blocked' }>

/**
 * Recheck an inspected stage against the currently observed legacy values.
 * Do not compare hashes or parsed values: missing, whitespace and unknown
 * fields are all significant. Capture already performs two reads and active
 * session scans, without reading credentials or draft contents.
 *
 * Matching observations are NOT an atomic snapshot, a lock against an old
 * client, or permission to activate. ABA and later writes remain possible.
 * Neither source nor protected copy is modified, and no bytes are returned.
 */
export function inspectProtectedSource(raw: string | null, source: LegacySourceReader): ProtectedSourceInspection {
  const prior = inspectProtectedGrind(raw)
  if (prior.status !== 'grind_profile_checked') return prior
  const parsed = parseEnvelope(raw)
  if (parsed.kind !== 'valid') return { status: 'corrupt' }

  const current = captureLegacySource(source)
  if (current.status !== 'captured') return current
  const entries = parsed.envelope.entries
  if (current.entries.length !== entries.length ||
    current.entries.some((entry, i) => entry.key !== entries[i].key || entry.raw !== entries[i].raw)) {
    return { status: 'blocked', reason: 'source_changed' }
  }
  return { status: 'observed_source_match' }
}

/** B2 experimental arithmetic admission, not a calendar or future-date limit.
 * Known stored epoch-ms fields are integer clocks. Refuse rather than round
 * ambiguous historical values. Missing optional fields stay absent.
 */
function safeEpochMs(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function safePresentClocks(record: Record<string, unknown>, fields: readonly string[]): boolean {
  return fields.every(field => !Object.hasOwn(record, field) || safeEpochMs(record[field]))
}

/** Apply only to known identity/order fields, never to nested opaque
 * measurement/provenance or generic field names in unrelated collections.
 * Existing semantic diagnostics still decide shape and required fields.
 */
function safeImportClocks(key: string, value: unknown): boolean {
  if (key === 'brewmate.deleted.v1') {
    return !dataObject(value) || Object.values(value).every(safeEpochMs)
  }
  if (!Array.isArray(value)) return true
  return value.every(candidate => {
    if (!dataObject(candidate)) return true
    switch (key) {
      case 'brewmate.recipes.v1':
        // mutateStoredRecipe increments previous + 1; admit one safe successor.
        // This is not a guarantee of safe arithmetic on future writes.
        return safePresentClocks(candidate, ['createdAt', 'updatedAt']) &&
          (!Object.hasOwn(candidate, 'updatedAt') || (candidate.updatedAt as number) < Number.MAX_SAFE_INTEGER)
      case 'brewmate.beans.v1':
      case 'brewmate.cupping.v1':
        return safePresentClocks(candidate, ['createdAt', 'updatedAt'])
      case 'brewmate.logs.v1':
        return safePresentClocks(candidate, ['createdAt', 'updatedAt', 'startedAt'])
      case GRIND_CHECKS_KEY:
        // at is used both in retention sorting and as a historical revision.
        return safePresentClocks(candidate, ['at', 'createdAt', 'updatedAt'])
      case PHOTO_GRIND_PROFILES_KEY:
        return safePresentClocks(candidate, ['updatedAt'])
      case DIAL_IN_PROFILES_KEY:
        return safePresentClocks(candidate, ['savedAt'])
      case EXTRACTION_RECORDS_KEY:
        return !Object.hasOwn(candidate, 'cupAnchor') || !dataObject(candidate.cupAnchor) ||
          safePresentClocks(candidate.cupAnchor, ['createdAt', 'startedAt'])
      default:
        return true
    }
  })
}

export type ProtectedImportInspection =
  | Exclude<ProtectedSourceInspection, { status: 'observed_source_match' }>
  | { status: 'observed_source_fidelity_checked' }
  | { status: 'blocked'; reason: 'numeric_fidelity' | 'unsafe_timestamp' }

/** Read-only stronger import check. Validate the original envelope and each
 * allowlisted raw entry before ordinary domain parsing can lose information.
 * Then check the selected identity/order clocks before source equality.
 * This limited admission diagnostic does not establish future write arithmetic,
 * PostgreSQL compatibility, source isolation or permission to activate.
 */
export function inspectProtectedImportSource(raw: string | null, source: LegacySourceReader): ProtectedImportInspection {
  if (raw === null) return { status: 'absent' }
  if (typeof raw !== 'string') return { status: 'corrupt' }
  const envelopeCheck = inspectRawJsonFidelity(raw)
  if (envelopeCheck === 'numeric_fidelity' || envelopeCheck === 'raw_json_limit') {
    return { status: 'blocked', reason: envelopeCheck }
  }
  if (envelopeCheck !== 'ok') return { status: 'corrupt' }
  const parsed = parseEnvelope(raw)
  if (parsed.kind !== 'valid') return { status: 'corrupt' }
  for (const entry of parsed.envelope.entries) {
    if (entry.raw === null) continue
    const check = inspectRawJsonFidelity(entry.raw)
    if (check !== 'ok') return { status: 'blocked', reason: check }
  }

  // Keep the entire raw-fidelity pass ahead of interpreting field values.
  if (!safeEpochMs(parsed.envelope.capturedAtMs)) {
    return { status: 'blocked', reason: 'unsafe_timestamp' }
  }
  try {
    for (const entry of parsed.envelope.entries) {
      if (entry.raw !== null && !safeImportClocks(entry.key, JSON.parse(entry.raw))) {
        return { status: 'blocked', reason: 'unsafe_timestamp' }
      }
    }
  } catch {
    return { status: 'blocked', reason: 'invalid_json' }
  }

  const prior = inspectProtectedSource(raw, source)
  return prior.status === 'observed_source_match' ? { status: 'observed_source_fidelity_checked' } : prior
}
