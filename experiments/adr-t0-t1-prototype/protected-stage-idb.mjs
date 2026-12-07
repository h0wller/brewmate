// B2a #161: isolated byte-level staging kernel, never imported by the app.
// A caller must supply an already-open experiment database with this store and
// a separately validated/encoded capture. This does not validate semantics,
// establish an atomic legacy capture, activate anything, or protect against an
// arbitrary same-origin script using put/delete. No legacy storage is accessed.
export const STAGE_STORE = 'protected-stage'
export const STAGE_SLOT = 'legacy-capture-v1'

function errorStatus(error) {
  if (error?.name === 'QuotaExceededError') return 'quota'
  if (!error || error.name === 'AbortError') return 'aborted'
  return 'storage_failed'
}

/** Exact encoded string equality, not hash equality or logical JSON equality.
 * A regenerated envelope with different timestamp bytes is divergent. Only a
 * committed IDB transaction is acknowledged; durability against disk failure,
 * eviction and unsupported browsers is not demonstrated by this experiment.
 */
export function stageEnvelope(db, raw) {
  if (typeof raw !== 'string' || raw.length === 0) return Promise.resolve({ status: 'invalid' })
  return new Promise(resolve => {
    let tx
    try { tx = db.transaction(STAGE_STORE, 'readwrite') }
    catch (error) { resolve({ status: errorStatus(error) }); return }

    let outcome = 'storage_failed'
    let failure
    tx.oncomplete = () => resolve({ status: outcome })
    tx.onabort = () => resolve({ status: failure ?? errorStatus(tx.error) })

    const abort = error => {
      failure = errorStatus(error)
      try { tx.abort() } catch { /* an already-aborting transaction still emits abort */ }
    }

    try {
      const store = tx.objectStore(STAGE_STORE)
      // A cursor distinguishes an absent key from a present value of undefined.
      // All reads and the non-overwriting add use this same readwrite scope.
      const existing = store.openCursor(STAGE_SLOT)
      existing.onsuccess = () => {
        try {
          const cursor = existing.result
          if (cursor) {
            const value = cursor.value
            outcome = typeof value !== 'string' || value.length === 0
              ? 'corrupt' : value === raw ? 'verified_repeat' : 'divergent'
            return
          }
          const added = store.add(raw, STAGE_SLOT)
          added.onsuccess = () => {
            try {
              const check = store.get(STAGE_SLOT)
              check.onsuccess = () => {
                try {
                  if (check.result !== raw) {
                    abort(new Error('stage readback mismatch'))
                    return
                  }
                  outcome = 'staged'
                } catch (error) { abort(error) }
              }
            } catch (error) { abort(error) }
          }
        } catch (error) { abort(error) }
      }
      // Request errors deliberately use the default IDB abort behavior.
      // Never resolve from a request success event or suppress its errors.
    } catch (error) { abort(error) }
  })
}

// B2b3b: synthetic experiment only, not an application activation marker.
export const ACTIVE_COPY_SLOT = 'experimental-active-copy-v1'
export const ACTIVATION_SLOT = 'experimental-activation-marker-v1'
export const ACTIVATION_MARKER = 'experimental-marker-v1'

export async function commitExperimentalMarker() { return { status: 'storage_failed' } }
