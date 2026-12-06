import { syncCompletion } from './uiMessages'

export async function runSync<T>({ fetchMerged, applyLocal, saveConfig, onMerged }: {
  fetchMerged: () => Promise<T>
  applyLocal: (merged: T) => string[]
  saveConfig: () => boolean
  onMerged: (merged: T) => void
}): Promise<{ apply: boolean; message: string }> {
  const merged = await fetchMerged()
  const failed = applyLocal(merged)
  if (failed.length) return syncCompletion(failed, false)
  onMerged(merged)
  return syncCompletion(failed, saveConfig())
}
