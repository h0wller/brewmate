import { syncCompletion } from './uiMessages'

export async function runSync<T>({ fetchMerged, withLocalMutation, applyLocal, saveConfig, onMerged }: {
  fetchMerged: () => Promise<T>
  withLocalMutation: <R>(operation: () => R) => Promise<R>
  applyLocal: (merged: T) => string[]
  saveConfig: () => boolean
  onMerged: (merged: T) => void
}): Promise<{ apply: boolean; message: string }> {
  // Do not hold the local mutation lock across network I/O.
  const merged = await fetchMerged()
  // The server has confirmed the commit. Later errors must not be reported
  // as a failed cloud operation or trigger another synchronization.
  try {
    return await withLocalMutation(() => {
      const failed = applyLocal(merged)
      if (failed.length) return syncCompletion(failed, false)
      onMerged(merged)

      // Data and its UI projection have already been applied.
      // Even a thrown config write/read error must retain that success outcome.
      let configSaved = false
      try {
        configSaved = saveConfig()
      } catch {
        // The existing config warning below reports the failed persistence.
      }
      return syncCompletion([], configSaved)
    })
  } catch (error) {
    return {
      apply: false,
      message: '⚠️ Серверная синхронизация завершена, но локальное применение остановлено: ' +
        (error instanceof Error ? error.message : String(error)),
    }
  }
}
