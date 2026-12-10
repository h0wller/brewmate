import type { GrinderProfile } from '../types'
import { emptyProfile } from './profile'
import { commitProfileChange, readProfileSnapshot } from './profileCommit'
import type { ProfileSnapshot } from './profileCommit'
import { assertJournalMutationHeld } from '../journalMutation'

export interface ProfileEditorState {
  committed: GrinderProfile
  draft: GrinderProfile | null
  busy: boolean
  error: string | null
  available: boolean
  staleDraft: boolean
}
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

/** App-owned draft; consumers outside the editor use committed, never draft.
 * Explicit save/discard is a proposed UI contract, not an automatic merge. */
export function createProfileEditor() {
  let snapshot: ProfileSnapshot | null = null
  let initialError: string | null = null
  try { snapshot = readProfileSnapshot() }
  catch (error) { initialError = message(error) }
  let state: ProfileEditorState = {
    committed: snapshot?.profile ?? emptyProfile(), draft: null, busy: false,
    error: initialError, available: snapshot !== null, staleDraft: false,
  }
  const listeners = new Set<() => void>()
  const update = (patch: Partial<ProfileEditorState>) => {
    state = { ...state, ...patch }
    for (const listener of [...listeners]) listener()
  }
  const readFresh = () => {
    try {
      const fresh = readProfileSnapshot()
      // A repeated read of identical persisted bytes must not invalidate a rendered view.
      if (!snapshot || snapshot.raw !== fresh.raw) snapshot = fresh
      update({ committed: snapshot.profile, draft: null, error: null, available: true, staleDraft: false })
      return true
    } catch (error) {
      update({ error: message(error) })
      return false
    }
  }
  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    stage(next: GrinderProfile, expectedView: GrinderProfile): boolean {
      if (state.busy || !snapshot || state.staleDraft) return false
      // The proposed value must be derived from the exact profile the UI rendered,
      // not attached to a newer persistence witness after a clean refresh.
      if (expectedView !== (state.draft ?? state.committed)) {
        if (state.draft) {
          update({ error: 'Устаревшее действие отклонено. Текущий черновик сохранён.' })
        } else {
          update({ draft: structuredClone(next), staleDraft: true, error: 'Профиль изменился после отображения. Сохранение устаревшего черновика остановлено; скачайте или отбросьте его.' })
        }
        return false
      }
      // Keep user input exact (including undefined); JSON normalization belongs
      // at the commit boundary, not in each keystroke.
      update({ draft: structuredClone(next), error: null })
      return true
    },
    async save(): Promise<boolean> {
      if (state.busy || !snapshot || !state.draft || state.staleDraft) return false
      const expected = snapshot.raw
      const draft = state.draft
      update({ busy: true, error: null })
      try {
        const result = await commitProfileChange(expected, draft)
        if (result.status !== 'saved') {
          update({ busy: false, error: result.message })
          return false
        }
        snapshot = result.snapshot
        update({ busy: false, draft: null, committed: snapshot.profile, error: null, available: true })
        return true
      } catch (error) {
        update({ busy: false, error: message(error) })
        return false
      }
    },
    // Explicit discard only; a read failure never destroys a draft.
    discard(): boolean {
      return !state.busy && readFresh()
    },
    // Post-restore / explicit clean refresh must not overwrite an editor draft.
    refresh(): boolean {
      return !state.busy && state.draft === null && readFresh()
    },
    assertRestoreReady(): void {
      if (state.busy || state.draft) throw new Error('Сначала сохраните или отдельно скопируйте и отбросьте черновик кофемолки.')
    },
  }
}

/** Existing backup policy, evaluated on fresh persisted bytes while the
 * caller holds the shared mutation lock. No write performed here. */
export function planProfileRestoreUnderLock(
  raw: unknown,
  policy: (raw: unknown, current: GrinderProfile) => GrinderProfile | null,
): GrinderProfile | null {
  assertJournalMutationHeld()
  return policy(raw, readProfileSnapshot().profile)
}

/** A successful raw writer alone is not acknowledgement of a restore. */
export function confirmProfileRestoreUnderLock(restored: GrinderProfile): boolean {
  try {
    assertJournalMutationHeld()
    return readProfileSnapshot().raw === JSON.stringify(restored)
  } catch { return false }
}
