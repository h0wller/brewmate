import type { BeanProfile } from '../types'
import type { BeanMutationResult } from '../storage'
import { stableJson } from '../sync/merge'

type PendingEdit = {
  expected: BeanProfile
  desired: BeanProfile
  finish: Array<(saved: boolean) => void>
}

export interface BeanEditState {
  beans: BeanProfile[]
  pending: number
  saving: boolean
  error: string | null
}

/** Coalesces only edits of the same visible record while waiting for the
 * existing lock. The first acknowledged expected record never changes.
 * A failed edit remains a draft; retry never silently rebases it. */
export function createBeanEditQueue(
  initial: BeanProfile[],
  deps: {
    withLock: <T>(operation: () => T) => Promise<T>
    commit: (expected: BeanProfile, desired: BeanProfile) => BeanMutationResult
    onState: (state: BeanEditState) => void
  },
) {
  let confirmed = initial
  const pending = new Map<string, PendingEdit>()
  let running = false
  let blocked = false
  let error: string | null = null

  const state = (): BeanEditState => {
    const beans = confirmed.map(bean => pending.get(bean.id)?.desired ?? bean)
    // Keep an unsaved draft available even if a different commit returned
    // a list without that row. It is not a new-create intent.
    for (const [id, edit] of pending) {
      if (!beans.some(bean => bean.id === id)) beans.push(edit.desired)
    }
    return { beans, pending: pending.size, saving: running, error }
  }
  const publish = () => deps.onState(state())
  const finish = (edit: PendingEdit, saved: boolean) => {
    for (const resolve of edit.finish.splice(0)) resolve(saved)
  }
  const stop = (message: string) => {
    blocked = true
    error = message
    for (const edit of pending.values()) finish(edit, false)
  }

  async function flush(): Promise<void> {
    if (running || blocked || !pending.size) return
    running = true
    publish()
    try {
      while (pending.size && !blocked) {
        const id = pending.keys().next().value
        if (id === undefined) break
        const saved = await deps.withLock(() => {
          const edit = pending.get(id)
          if (!edit) return true
          const result = deps.commit(edit.expected, edit.desired)
          if ('error' in result) {
            stop(result.error)
            return false
          }
          confirmed = result.beans
          pending.delete(id)
          finish(edit, true)
          error = null
          publish()
          return true
        })
        if (!saved) break
      }
    } catch (reason) {
      stop(reason instanceof Error ? reason.message : String(reason))
    } finally {
      running = false
      publish()
    }
  }

  function edit(expected: BeanProfile, desired: BeanProfile): Promise<boolean> {
    const visible = state().beans.find(bean => bean.id === expected.id)
    if (!visible || desired.id !== expected.id || desired.createdAt !== expected.createdAt ||
        stableJson(visible) !== stableJson(expected)) {
      error = 'Запись о зерне изменилась. Устаревший результат не применён.'
      publish()
      return Promise.resolve(false)
    }
    const previous = pending.get(expected.id)
    const intent = previous ?? { expected, desired, finish: [] }
    intent.desired = desired
    pending.set(expected.id, intent)
    if (blocked) {
      publish()
      return Promise.resolve(false)
    }
    const result = new Promise<boolean>(resolve => intent.finish.push(resolve))
    publish()
    void flush()
    return result
  }

  async function retry(): Promise<void> {
    blocked = false
    error = null
    await flush()
  }

  /** For successful create/delete/import publication only. Do not erase a
   * draft by replacing the projection during an unresolved edit. */
  function replace(beans: BeanProfile[]): boolean {
    if (pending.size || running) return false
    confirmed = beans
    error = null
    publish()
    return true
  }

  return { state, edit, retry, replace }
}
