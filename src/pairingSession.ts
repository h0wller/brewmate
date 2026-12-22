import { applyLocalData } from './sync/applyLocal'
import { guestPairStore, hostPairStore } from './sync/pairing'
import type { SyncStore } from './sync/sync'
import { sanitizeData, stableJson } from './sync/merge'
import type { AppData } from './sync/merge'
import { assertConvergentPairMerge } from './sync/pairingGuard'
import { runSync } from './sync/runSync'
import { syncWithStore } from './sync/sync'
import {
  assertLocalJournalWritable, loadChecks, loadRecipeListSnapshot, loadSessions,
  readJournalForBackup, readStoredBeans, readStoredDeleted,
} from './storage'
import { loadDialInProfiles } from './beans/dialInProfile'
import { loadPhotoProfiles } from './grind/store'
import { withJournalMutation } from './journalMutation'

/* Свежий полный снимок всех разделов обмена из storage, а не из React-проекции. */
export function freshPairSnapshot(assertBeansIdle: () => void): AppData {
  assertBeansIdle()
  assertLocalJournalWritable()
  const journal = readJournalForBackup()
  if (journal.entries === null) throw new Error('Исходный журнал несовместим. Обмен остановлен, данные не перезаписаны.')
  const recipeList = loadRecipeListSnapshot()
  if (recipeList.raw === undefined) throw new Error('Не удалось прочитать рецепты. Обмен остановлен, данные не перезаписаны.')
  return {
    recipes: recipeList.recipes,
    sessions: loadSessions(),
    beans: readStoredBeans(),
    logs: journal.entries,
    grindChecks: loadChecks(),
    dialInProfiles: loadDialInProfiles(),
    photoProfiles: loadPhotoProfiles(),
    deleted: readStoredDeleted(),
  }
}

export async function takePairSnapshot(assertBeansIdle: () => void): Promise<AppData> {
  return withJournalMutation(() => freshPairSnapshot(assertBeansIdle))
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
  const snapshot = await takePairSnapshot(assertBeansIdle)
  const base = role === 'host' ? hostPairStore(id, key) : guestPairStore(id, key)
  const store = guardedStore(base, snapshot)
  let failed: string[] = []
  let mergedData: AppData | null = null
  const result = await runSync({
    fetchMerged: () => syncWithStore(id, snapshot, store),
    applyLocal: merged => withJournalMutation(() => {
      const current = freshPairSnapshot(assertBeansIdle)
      if (stableJson(current) !== stableJson(snapshot)) {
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
    merged: result.apply ? (mergedData ?? snapshot) : null,
    snapshot,
    message: result.message,
  }
}
