import { syncCompletion } from './uiMessages'

export async function runSync<T>({ fetchMerged, applyLocal, saveConfig, onMerged }: {
  fetchMerged: () => Promise<T>
  applyLocal: (merged: T) => string[] | Promise<string[]>
  saveConfig: () => boolean
  onMerged: (merged: T) => void
}): Promise<{ apply: boolean; message: string }> {
  const merged = await fetchMerged()
  // The server has confirmed the commit. Later errors must not be reported
  // as a failed cloud operation or trigger another synchronization.
  try {
    const write = applyLocal(merged)
    const failed = Array.isArray(write) ? write : await write
    if (failed.length) return syncCompletion(failed, false)
    onMerged(merged)
  } catch (error) {
    return {
      apply: false,
      message: '⚠️ Серверная синхронизация завершена, но локальное применение остановлено: ' +
        (error instanceof Error ? error.message : String(error)),
    }
  }

  // At this point the data and its UI projection have already been applied.
  // Even a thrown config write/read error must retain that success outcome.
  let configSaved = false
  try {
    configSaved = saveConfig()
  } catch {
    // The existing config warning below reports the failed persistence.
  }
  return syncCompletion([], configSaved)
}
