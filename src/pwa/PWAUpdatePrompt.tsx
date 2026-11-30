import { useEffect, useState, useSyncExternalStore } from 'react'
import { useRegisterSW } from 'virtual:pwa-register/react'
import { createDeferredReloadController } from './deferredReload'
import { isBrewTimerActive, subscribeBrewTimerActivity } from './timerActivity'
import './updatePrompt.css'

export function PWAUpdatePrompt() {
  const timerActive = useSyncExternalStore(
    subscribeBrewTimerActivity,
    isBrewTimerActive,
    isBrewTimerActive,
  )
  const [reloadController] = useState(() => createDeferredReloadController(
    isBrewTimerActive,
    () => window.location.reload(),
  ))
  const reloadPending = useSyncExternalStore(
    reloadController.subscribe,
    reloadController.isPending,
    reloadController.isPending,
  )
  const [offlineReady, setOfflineReady] = useState(false)

  /* Keep the current autoUpdate activation policy for installed clients. Only defer
     the final page reload; this avoids a registerType migration for existing SWs. */
  useRegisterSW({
    onNeedReload() {
      reloadController.onNeedReload()
    },
    onOfflineReady() {
      setOfflineReady(true)
    },
  })

  useEffect(() => {
    reloadController.onTimerActivityChanged()
  }, [timerActive, reloadController])

  if (!reloadPending && !offlineReady) return null

  return (
    <section className="pwa-update" role="status" aria-live="polite" aria-atomic="true">
      {reloadPending ? (
        <>
          <strong>Обновление ожидает завершения заваривания</strong>
          <p>Текущая чашка останется доступной для записи. Обновление применится после сброса таймера или выхода с экрана заваривания.</p>
        </>
      ) : (
        <>
          <strong>BrewMate готов работать офлайн</strong>
          <div className="pwa-update-actions">
            <button className="pwa-update-primary" onClick={() => setOfflineReady(false)}>Понятно</button>
          </div>
        </>
      )}
    </section>
  )
}
