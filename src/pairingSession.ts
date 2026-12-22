import { applyLocalData } from './sync/applyLocal'
import { guestPairStore, hostPairStore } from './sync/pairing'
import type { SyncStore } from './sync/sync'
import { sanitizeData } from './sync/merge'
import type { AppData } from './sync/merge'
import { assertConvergentPairMerge } from './sync/pairingGuard'
import { runSync } from './sync/runSync'
import { syncWithStore } from './sync/sync'
import { appliedBaselineChanged, captureJournalSnapshot } from './journalSnapshot'
import { withJournalMutation } from './journalMutation'

export async function takePairSnapshot(assertBeansIdle: () => void): Promise<AppData> {
  return withJournalMutation(() => captureJournalSnapshot(assertBeansIdle).data)
}

export type PairExchangeResult = {
  apply: boolean
  failed: string[]
  merged: AppData | null
  snapshot: AppData
  message: string
}

function guardedStore(base: SyncStore, local: AppData): SyncStore {
  return {
    async read() {
      const remote = await base.read()
      if (remote) assertConvergentPairMerge(local, sanitizeData(remote.data))
      return remote
    },
    insert: row => base.insert(row),
    update: (row, expected) => base.update(row, expected),
  }
}

export async function exchangePairJournal({ role, id, key, assertBeansIdle, onMerged }: {
  role: 'host' | 'guest'
  id: string
  key: string
  assertBeansIdle: () => void
  onMerged: (d: AppData) => void
}): Promise<PairExchangeResult> {
  // Общая с #432 защита: свежий снимок и сырой baseline всех применяемых ключей.
  const snapshot = await withJournalMutation(() => captureJournalSnapshot(assertBeansIdle))
  const base = role === 'host' ? hostPairStore(id, key) : guestPairStore(id, key)
  const store = guardedStore(base, snapshot.data)
  let failed: string[] = []
  let mergedData: AppData | null = null
  const result = await runSync({
    fetchMerged: () => syncWithStore(id, snapshot.data, store),
    applyLocal: merged => withJournalMutation(() => {
      assertBeansIdle()
      if (appliedBaselineChanged(snapshot.baseline)) {
        throw new Error('Локальные данные изменились во время обмена. Ничего не перезаписано — повторите обмен.')
      }
      const failures = applyLocalData(merged)
      failed = failures
      if (!failures.length) {
        mergedData = merged
        onMerged(merged)
      }
      return failures
    }),
    // Настройки подключения сохраняются отдельно; здесь только подтверждение локальной записи.
    saveConfig: () => true,
    onMerged: () => undefined,
  })
  return {
    apply: result.apply,
    failed,
    merged: result.apply ? (mergedData ?? snapshot.data) : null,
    snapshot: snapshot.data,
    message: result.message,
  }
}
