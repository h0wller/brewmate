import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useRegisterSW } from 'virtual:pwa-register/react'
import { createDeferredReloadController } from './deferredReload'
import { getJournalCupActivity, subscribeJournalCupActivity } from './journalCupActivity'
import { hasPendingCvaDraft, subscribeCvaEditor } from '../cupping/CvaForms'
import { hasRoomActivity, subscribeRoomActivity } from '../cupping/roomActivity'
import { isBrewTimerActive, subscribeBrewTimerActivity } from './timerActivity'
import { hasMeasurementDraft, subscribeMeasurementDraft } from '../extraction/measurementDraftActivity'
import { hasFirstBagDraft, subscribeFirstBagActivity } from './firstBagActivity'
import './updatePrompt.css'

import type { SettingsOperationOwner } from '../settingsOperation'
import type { createBeanEditQueue } from '../beans/editQueue'

const UPDATE_RELOADED = 'brewmate.pwa-reloaded.v1'
const CHECK_LIMIT_MS = 10_000

function waitForInstall(worker: ServiceWorker, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const finish = (error?: Error) => {
      worker.removeEventListener('statechange', onState)
      signal.removeEventListener('abort', onAbort)
      if (error) reject(error)
      else resolve()
    }
    const onAbort = () => finish(new Error('Update check ended'))
    const onState = () => {
      if (worker.state === 'redundant') finish(new Error('Update failed to install'))
      else if (worker.state !== 'parsed' && worker.state !== 'installing') finish()
    }
    signal.addEventListener('abort', onAbort, { once: true })
    worker.addEventListener('statechange', onState)
    if (signal.aborted) onAbort()
    else onState()
  })
}

export function CheckForUpdate() {
  const [status, setStatus] = useState(() => {
    try { return sessionStorage.getItem(UPDATE_RELOADED) ? 'BrewMate обновлён.' : '' }
    catch { return '' }
  })
  const checkRef = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    try { sessionStorage.removeItem(UPDATE_RELOADED) } catch { /* Optional status across reload. */ }
    return () => {
      const current = checkRef.current
      checkRef.current = null
      current?.abort()
    }
  }, [])

  async function check() {
    if (checkRef.current) return
    try { sessionStorage.removeItem(UPDATE_RELOADED) } catch { /* Optional status across reload. */ }
    if (!navigator.onLine) { setStatus('Нет интернета. Подключись к сети и попробуй снова.'); return }
    if (!('serviceWorker' in navigator)) {
      setStatus('В этом браузере проверка обновлений недоступна.')
      return
    }

    const controller = new AbortController()
    checkRef.current = controller
    setBusy(true)
    setStatus('Проверяем, есть ли новая версия…')
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const result = await Promise.race([
        (async () => {
          const registration = await navigator.serviceWorker.getRegistration()
          if (controller.signal.aborted) return ''
          if (!registration?.active) return 'BrewMate ещё готовится к работе офлайн. Попробуй чуть позже.'
          const active = registration.active
          await registration.update()
          if (controller.signal.aborted) return ''
          if (registration.installing) {
            setStatus('Загружаем новую версию…')
            await waitForInstall(registration.installing, controller.signal)
            return 'Новая версия загружена. BrewMate применит её автоматически.'
          }
          if (registration.waiting || registration.active !== active) {
            return 'Новая версия загружена. BrewMate применит её автоматически.'
          }
          return 'Новой версии нет. У тебя уже актуальный BrewMate.'
        })(),
        new Promise<string>(resolve => {
          timer = setTimeout(() => {
            resolve('Нет ответа от сервера обновлений. Попробуй снова.')
            controller.abort()
          }, CHECK_LIMIT_MS)
          controller.signal.addEventListener('abort', () => resolve(''), { once: true })
        }),
      ])
      if (checkRef.current === controller) setStatus(result)
    } catch {
      if (checkRef.current === controller) {
        setStatus(navigator.onLine ? 'Проверка обновлений не удалась. Попробуй снова.' : 'Нет интернета. Подключись к сети и попробуй снова.')
      }
    } finally {
      clearTimeout(timer)
      if (checkRef.current === controller) {
        checkRef.current = null
        setBusy(false)
      }
    }
  }

  return (
    <section className="card pwa-update-check" aria-label="Обновление приложения">
      <strong>Обновление BrewMate</strong>
      <p className="small">Проверяет версию приложения. Записи в журнале не обновляет.</p>
      <button type="button" className="btn secondary" aria-disabled={busy} onClick={check}>Проверить обновления</button>
      <p className="small" role="status" aria-atomic="true">{status}</p>
    </section>
  )
}

export function PWAUpdatePrompt({ settingsOperation, beanQueue, beanBusy, showOfflineReady = true }: {
  settingsOperation: SettingsOperationOwner
  beanQueue: ReturnType<typeof createBeanEditQueue>
  beanBusy: boolean
  showOfflineReady?: boolean
}) {
  const settingsState = useSyncExternalStore(settingsOperation.subscribe, settingsOperation.getSnapshot, settingsOperation.getSnapshot)
  const settingsBusy = settingsOperation.blocksReload()
  const timerActive = useSyncExternalStore(
    subscribeBrewTimerActivity,
    isBrewTimerActive,
    isBrewTimerActive,
  )
  const cvaBusy = useSyncExternalStore(subscribeCvaEditor, hasPendingCvaDraft, hasPendingCvaDraft)
  const roomBusy = useSyncExternalStore(subscribeRoomActivity, hasRoomActivity, hasRoomActivity)
  const firstBagBusy = useSyncExternalStore(subscribeFirstBagActivity, hasFirstBagDraft, hasFirstBagDraft)
  const measurementBusy = useSyncExternalStore(subscribeMeasurementDraft, hasMeasurementDraft, hasMeasurementDraft)
  const journalCupActivity = useSyncExternalStore(subscribeJournalCupActivity, getJournalCupActivity, getJournalCupActivity)
  const [reloadController] = useState(() => createDeferredReloadController(
    () => {
      // Read the live queue even before React has rendered the edit.
      const { pending, saving } = beanQueue.state()
      return settingsOperation.blocksReload() || pending > 0 || saving || hasFirstBagDraft() || hasPendingCvaDraft() || hasRoomActivity() || getJournalCupActivity() !== null || hasMeasurementDraft() || isBrewTimerActive()
    },
    () => {
      try { sessionStorage.setItem(UPDATE_RELOADED, '1') } catch { /* Reload still works without storage. */ }
      settingsOperation.onReloadCommitted()
      window.location.reload()
    },
  ))
  const reloadPending = useSyncExternalStore(
    reloadController.subscribe,
    reloadController.isPending,
    reloadController.isPending,
  )
  const [offlineReady, setOfflineReady] = useState(false)
  const readyPreviousFocus = useRef<HTMLElement | null>(null)

  /* Keep the current autoUpdate activation policy for installed clients. Only defer
     the final page reload; this avoids a registerType migration for existing SWs. */
  useRegisterSW({
    onNeedReload() {
      settingsOperation.onReloadRequested()
      reloadController.onNeedReload()
    },
    onOfflineReady() {
      setOfflineReady(true)
    },
  })

  useEffect(() => {
    reloadController.onActivityChanged()
  }, [settingsBusy, timerActive, beanBusy, firstBagBusy, cvaBusy, roomBusy, journalCupActivity, measurementBusy, reloadPending, reloadController])

  const readyVisible = offlineReady && showOfflineReady && !reloadPending

  // Offline readiness is informational, not an interruption. Keep its live
  // region mounted and put its visible controls after the page, in document
  // flow. A late install must not replace the target of an in-progress click.
  return <>
    <div className={readyVisible ? 'pwa-update pwa-update-ready' : undefined}>
      <div className="pwa-ready-announcement" role={readyVisible ? 'status' : undefined} aria-live="polite" aria-atomic="true">
        {readyVisible && <strong>BrewMate готов работать офлайн</strong>}
      </div>
      {readyVisible && <div className="pwa-update-actions">
        <button type="button" className="pwa-update-primary" onFocus={event => {
          readyPreviousFocus.current = event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null
        }} onClick={event => {
          if (document.activeElement === event.currentTarget) {
            const previous = readyPreviousFocus.current
            if (previous?.isConnected && previous.getClientRects().length) previous.focus()
            if (document.activeElement === event.currentTarget) {
              document.querySelector<HTMLElement>('.bmux-live-tabs button[aria-current="page"]')?.focus()
            }
          }
          setOfflineReady(false)
        }}>Понятно</button>
      </div>}
    </div>
    {reloadPending && <section className="pwa-update" role="status" aria-live="polite" aria-atomic="true">
      {settingsBusy ? (
        <>
          <strong>Обновление отложено</strong>
          <p>{settingsState.active ? 'Дождитесь завершения операции с данными.' : 'Проверьте итог операции с данными и нажмите «Понятно». После этого BrewMate обновится сам.'}</p>
        </>
      ) : beanBusy ? (
        <>
          <strong>Обновление отложено</strong>
          <p>Сохрани или отмени правку в разделе «Зерно». Черновик пока только в этой вкладке.</p>
        </>
      ) : firstBagBusy ? (
        <>
          <strong>Обновление ожидает подтверждения зерна</strong>
          <p>Сохрани или отмени новую пачку. Фото и черновик пока только в этой вкладке.</p>
        </>
      ) : cvaBusy ? (
        <>
          <strong>Обновление ожидает сохранения пробы</strong>
          <p>Открой «Каппинг» и сохрани пробу CVA. После этого BrewMate обновится сам.</p>
        </>
      ) : roomBusy ? (
        <>
          <strong>Обновление ожидает завершения каппинга</strong>
          <p>Сохраните оценки и выйдите из комнаты. BrewMate обновится после этого.</p>
        </>
      ) : journalCupActivity === 'deletion' ? (
        <>
          <strong>Обновление ожидает удаления чашки</strong>
          <p>Дождитесь завершения удаления записи. После этого BrewMate обновится сам.</p>
        </>
      ) : journalCupActivity === 'note' ? (
        <>
          <strong>Обновление ожидает сохранения заметки</strong>
          <p>Сохраните или сбросьте черновик заметки на экране чашки. После этого BrewMate обновится сам.</p>
        </>
      ) : measurementBusy ? (
        <>
          <strong>Обновление ожидает сохранения замера</strong>
          <p>Сохрани замер на экране чашки. После этого BrewMate обновится сам.</p>
        </>
      ) : (
        <>
          <strong>Обновление ожидает завершения заваривания</strong>
          <p>Текущая чашка останется доступной для записи. Обновление применится после сброса таймера или выхода с экрана заваривания.</p>
        </>
      )}
    </section>}
  </>
}
