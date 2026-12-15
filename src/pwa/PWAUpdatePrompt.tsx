import { useEffect, useState, useSyncExternalStore } from 'react'
import { useRegisterSW } from 'virtual:pwa-register/react'
import { createDeferredReloadController } from './deferredReload'
import { isBrewTimerActive, subscribeBrewTimerActivity } from './timerActivity'
import './updatePrompt.css'

import type { createBeanEditQueue } from '../beans/editQueue'

export function CheckForUpdate() {
  const [status, setStatus] = useState('')
  if (!('serviceWorker' in navigator)) return null

  async function check() {
    setStatus('Проверяем…')
    try {
      const registration = await navigator.serviceWorker.getRegistration()
      if (!registration) throw new Error()
      // Activation uses the same guarded onNeedReload as automatic updates.
      await registration.update()
      setStatus(registration.installing || registration.waiting ? 'Загружаем обновление…' : 'Проверка завершена')
    } catch {
      setStatus('Не удалось проверить обновления. Попробуй позже.')
    }
  }

  return (
    <div>
      <button type="button" className="btn secondary" onClick={check}>Проверить обновления</button>
      <span role="status">{status}</span>
    </div>
  )
}

export function PWAUpdatePrompt({ beanQueue, beanBusy }: {
  beanQueue: ReturnType<typeof createBeanEditQueue>
  beanBusy: boolean
}) {
  const timerActive = useSyncExternalStore(
    subscribeBrewTimerActivity,
    isBrewTimerActive,
    isBrewTimerActive,
  )
  const [reloadController] = useState(() => createDeferredReloadController(
    () => {
      // Read the live queue even before React has rendered the edit.
      const { pending, saving } = beanQueue.state()
      return pending > 0 || saving || isBrewTimerActive()
    },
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
    reloadController.onActivityChanged()
  }, [timerActive, beanBusy, reloadPending, reloadController])

  if (!reloadPending && !offlineReady) return null

  return (
    <section className="pwa-update" role="status" aria-live="polite" aria-atomic="true">
      {reloadPending && beanBusy ? (
        <>
          <strong>Обновление отложено</strong>
          <p>Сохрани или отмени правку в разделе «Зерно». Черновик пока только в этой вкладке.</p>
        </>
      ) : reloadPending ? (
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
