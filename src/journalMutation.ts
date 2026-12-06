/** One origin-wide gate for the current application's journal, deletion markers
 * and extraction sidecar. Callback is synchronous; never hold across network I/O.
 * This serializes cooperating contexts, not a transaction across localStorage keys.
 */
export const JOURNAL_MUTATION_LOCK = 'brewmate:journal-mutation:v1'
const UNSUPPORTED = 'Браузер не поддерживает безопасную совместную запись журнала. Обновите браузер; исходные данные доступны для экспорта.'
const TIMEOUT = 'Журнал занят другой вкладкой. Повторите сохранение.'
let held = false

function manager(): LockManager | undefined {
  const locks = globalThis.navigator?.locks
  return locks && typeof locks.request === 'function' ? locks : undefined
}

export async function withJournalMutation<T>(operation: () => T): Promise<T> {
  const locks = manager()
  if (!locks) throw new Error(UNSUPPORTED)
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 10000)
  try {
    return await locks.request(JOURNAL_MUTATION_LOCK, { mode: 'exclusive', signal: controller.signal }, lock => {
      clearTimeout(timeout)
      if (!lock) throw new Error(TIMEOUT)
      held = true
      try { return operation() }
      finally { held = false }
    })
  } catch (error) {
    if (controller.signal.aborted) throw new Error(TIMEOUT)
    throw error
  } finally { clearTimeout(timeout) }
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
