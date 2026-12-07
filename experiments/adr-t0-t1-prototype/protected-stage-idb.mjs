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

/**
 * Synthetic marker-last experiment. The caller supplies the exact staged bytes.
 * This is not an authoritative reader, a domain migration, or a proof that
 * legacy localStorage remained unchanged. Only the single IDB transaction is
 * atomic. Neither existing stage nor a partial/corrupt pair is repaired.
 */
export function commitExperimentalMarker(db, raw) {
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
      try { tx.abort() } catch { /* an already-aborting transaction emits abort */ }
    }

    try {
      const store = tx.objectStore(STAGE_STORE)
      // Cursor presence distinguishes a missing slot from a stored undefined.
      const read = (key, accept) => {
        const request = store.openCursor(key)
        request.onsuccess = () => {
          try {
            const cursor = request.result
            accept({ exists: cursor !== null, value: cursor?.value })
          } catch (error) { abort(error) }
        }
      }
      const addVerified = (key, value, next) => {
        const request = store.add(value, key)
        request.onsuccess = () => {
          try {
            read(key, actual => {
              if (!actual.exists || actual.value !== value) {
                abort(new Error('experimental marker readback mismatch'))
                return
              }
              next()
            })
          } catch (error) { abort(error) }
        }
      }

      read(STAGE_SLOT, stage => {
        read(ACTIVE_COPY_SLOT, active => {
          read(ACTIVATION_SLOT, marker => {
            if (!stage.exists) {
              outcome = active.exists || marker.exists ? 'incomplete' : 'missing_stage'
              return
            }
            if (typeof stage.value !== 'string' || stage.value.length === 0) {
              outcome = 'corrupt'
              return
            }
            if (stage.value !== raw) {
              outcome = 'divergent'
              return
            }
            if (active.exists !== marker.exists) {
              outcome = 'incomplete'
              return
            }
            if (active.exists) {
              outcome = active.value === raw && marker.value === ACTIVATION_MARKER
                ? 'verified_repeat' : 'corrupt'
              return
            }
            // Both additions and their readbacks are inside the same
            // readwrite transaction. The marker is queued only after the
            // exact active copy is read back. No request success acknowledges
            // the operation; only transaction completion does.
            addVerified(ACTIVE_COPY_SLOT, raw, () => {
              addVerified(ACTIVATION_SLOT, ACTIVATION_MARKER, () => {
                outcome = 'marker_committed'
              })
            })
          })
        })
      })
      // Request errors deliberately retain the default IndexedDB abort path.
    } catch (error) { abort(error) }
  })
}
