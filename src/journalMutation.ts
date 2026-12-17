/** One origin-wide gate for the current application's recipes, journal,
 * deletion markers and extraction sidecar. Callback is synchronous; never hold across network I/O.
 * This serializes cooperating contexts, not a transaction across localStorage keys.
 */
export const JOURNAL_MUTATION_LOCK = 'brewmate:journal-mutation:v1'
const UNSUPPORTED = 'Браузер не поддерживает безопасную совместную запись журнала. Обновите браузер; исходные данные доступны для экспорта.'
const TIMEOUT = 'Журнал занят другой вкладкой. Повторите сохранение.'
let held = false

function manager(): LockManager | undefined {
  try {
    const locks = globalThis.navigator?.locks
    return locks && typeof locks.request === 'function' ? locks : undefined
  } catch {
    return undefined
  }
}

export function canUseJournalMutation(): boolean {
  return manager() !== undefined
}

/** Do not queue two bean-to-recipe saves behind the journal lock: WebKit
 * can hand over the lock before another tab sees the new localStorage value. */
export async function withBeanRecipeCreation<T>(operation: () => T): Promise<T> {
  const locks = manager()
  if (!locks) throw new Error(UNSUPPORTED)
  return locks.request('brewmate:bean-recipe-create:v1', { ifAvailable: true }, lock => {
    if (!lock) throw new Error('В другой вкладке уже сохраняется рецепт. Повтори попытку, когда он сохранится.')
    return withJournalMutation(operation)
  })
}

export async function withJournalMutation<T>(operation: () => T, signal?: AbortSignal): Promise<T> {
  const locks = manager()
  if (!locks) throw new Error(UNSUPPORTED)
  const controller = new AbortController()
  let timedOut = false
  const cancel = () => controller.abort()
  const cancelled = () => new DOMException('Операция отменена.', 'AbortError')
  if (signal?.aborted) throw cancelled()
  signal?.addEventListener('abort', cancel, { once: true })
  const timeout = setTimeout(() => { timedOut = true; controller.abort() }, 10000)
  try {
    return await locks.request(JOURNAL_MUTATION_LOCK, { mode: 'exclusive', signal: controller.signal }, lock => {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', cancel)
      if (timedOut || !lock) throw new Error(TIMEOUT)
      if (controller.signal.aborted) throw cancelled()
      held = true
      try { return operation() }
      finally { held = false }
    })
  } catch (error) {
    if (timedOut) throw new Error(TIMEOUT)
    if (controller.signal.aborted) throw cancelled()
    throw error
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', cancel)
  }
}

/** Backup remains available when safe writes are unsupported. */
export async function withJournalRead<T>(operation: () => T): Promise<T> {
  return manager() ? withJournalMutation(operation) : operation()
}

/** Defensive check at the browser persistence boundary. Non-browser callers
 * are the deterministic storage kernel tests, not competing UI contexts. */
export function assertJournalMutationHeld(): void {
  if (typeof window !== 'undefined' && !held) throw new Error('Безопасная блокировка журнала не получена.')
}
