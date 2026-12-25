import { useSyncExternalStore } from 'react'
import type { SettingsOperationOwner } from './settingsOperation'

export function SettingsOperationStatus({ owner, inSettings }: { owner: SettingsOperationOwner; inSettings: boolean }) {
  const { active, result, protectResultForReload } = useSyncExternalStore(owner.subscribe, owner.getSnapshot, owner.getSnapshot)
  const current = active ?? (result?.acknowledged ? null : result)
  if (!current) return null
  const groupLabel = current.group === 'backup' ? 'Копия файлом'
    : current.group === 'sync' ? 'Ручная синхронизация' : 'Только рецепты (CoffeeJSON)'
  // A protected settled result must be readable before the acknowledgement
  // triggers a reload, even when its detailed Settings section is collapsed.
  const compact = inSettings && (Boolean(active) || !protectResultForReload)
  return <section className="card settings-operation-status" aria-label="Операции с данными">
    <p className="settings-feedback small" role="status" aria-atomic="true">{compact ? (active ? 'Операция выполняется' : 'Операция завершилась') + '. Подробности в разделе «' + groupLabel + '».' : current.message}</p>
    {active
      ? <p className="small">Операция продолжается даже при переходе на другой экран.</p>
      : <button type="button" className="btn secondary" aria-label="Понятно, результат операции" onClick={() => owner.acknowledge(current.id)}>Понятно</button>}
  </section>
}
