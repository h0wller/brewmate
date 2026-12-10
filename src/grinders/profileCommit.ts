import type { GrinderProfile } from '../types'
import { GRINDER_KEY, emptyProfile, saveProfile } from './profile'
import { isGrindSize } from './size'
import { assertJournalMutationHeld, withJournalMutation } from '../journalMutation'
import { reportStorageError } from '../storageError'

export interface ProfileSnapshot { raw: string | null; profile: GrinderProfile }
export type ProfileCommitResult =
  | { status: 'saved'; snapshot: ProfileSnapshot }
  | { status: 'conflict' | 'refused' | 'unconfirmed'; message: string }

const invalid = 'Профиль кофемолки повреждён или несовместим. Исходные данные не изменены.'
const conflict = 'Профиль кофемолки изменён в другой вкладке. Ваши правки не сохранены.'
const uncertain = 'Не удалось подтвердить запись профиля. Проверьте сохранённые данные перед повтором.'

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function onlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every(key => keys.includes(key))
}

/* Unlike the tolerant display reader, never silently normalize an existing
   stored value before using it as a mutation witness. Unknown shapes refuse. */
function decode(raw: string | null): GrinderProfile {
  if (raw === null) return emptyProfile()
  const value: unknown = JSON.parse(raw)
  if (!object(value) || !onlyKeys(value, ['grinder', 'calibration', 'redClix']) ||
      !object(value.calibration) ||
      !Object.entries(value.calibration).every(([key, setting]) => isGrindSize(key) && typeof setting === 'string') ||
      (value.redClix !== undefined && typeof value.redClix !== 'boolean')) throw new Error(invalid)
  if (value.grinder !== undefined) {
    const grinder = value.grinder
    if (!object(grinder) || !onlyKeys(grinder, ['id', 'label']) ||
        typeof grinder.id !== 'string' || !grinder.id.trim() ||
        (grinder.label !== undefined && typeof grinder.label !== 'string')) throw new Error(invalid)
  }
  return value as unknown as GrinderProfile
}

/** Read-only; a failed/unsupported read must not become an empty save. */
export function readProfileSnapshot(): ProfileSnapshot {
  const raw = localStorage.getItem(GRINDER_KEY)
  return { raw, profile: decode(raw) }
}

/** Synchronous commit for callers already holding the existing shared lock.
    Raw equality is a conservative whole-object witness, not cross-version CAS. */
export function commitProfileChangeUnderLock(expectedRaw: string | null, next: GrinderProfile): ProfileCommitResult {
  let encoded: string
  let desired: GrinderProfile
  try {
    assertJournalMutationHeld()
    const current = readProfileSnapshot()
    if (current.raw !== expectedRaw) return { status: 'conflict', message: conflict }
    encoded = JSON.stringify(next)
    if (typeof encoded !== 'string') throw new Error(invalid)
    desired = decode(encoded)
  } catch (error) {
    reportStorageError(GRINDER_KEY, error)
    return { status: 'refused', message: invalid }
  }
  if (!saveProfile(desired)) return { status: 'refused', message: 'Не удалось сохранить профиль кофемолки.' }
  try {
    const snapshot = readProfileSnapshot()
    if (snapshot.raw === encoded) return { status: 'saved', snapshot }
  } catch (error) { reportStorageError(GRINDER_KEY, error) }
  return { status: 'unconfirmed', message: uncertain }
}

/** No fallback to an unlocked write. Caller must retain draft on non-success. */
export async function commitProfileChange(expectedRaw: string | null, next: GrinderProfile, signal?: AbortSignal): Promise<ProfileCommitResult> {
  try {
    return await withJournalMutation(() => commitProfileChangeUnderLock(expectedRaw, next), signal)
  } catch (error) {
    reportStorageError(GRINDER_KEY, error)
    return { status: 'refused', message: error instanceof Error ? error.message : String(error) }
  }
}
