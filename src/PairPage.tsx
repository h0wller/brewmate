import { useEffect, useRef, useState } from 'react'
import './settings.css'
import { navigate } from './useRoute'
import { pairingEnabled } from './pairingFlag'
import { exchangePairJournal } from './pairingSession'
import type { PairExchangeResult } from './pairingSession'
import { PairCountsList } from './PairingCounts'
import {
  claimPair, countData, loadPairGuestKey, newPairKey, PairRejectedError, pairDone,
  previewPair, revokePair, savePairGuestKey, validPairToken,
} from './sync/pairing'
import type { PairCounts } from './sync/pairing'
import { dataChangesSummary } from './sync/summary'
import type { AppData } from './sync/merge'

/* Одноразовый QR-обмен: экран нового устройства.
   Токен QR живёт только в hash и никогда не уходит в URL запросов. Адрес не подменяется
   из кода: сообщение об успехе или ошибке должно оставаться на экране, пока пользователь
   сам не перейдёт дальше. Одноразовый токен после использования бесполезен. */

type Stage =
  | { kind: 'loading' }
  | { kind: 'preview'; counts: PairCounts }
  | { kind: 'success'; snapshot: AppData; merged: AppData; counts: PairCounts }
  | { kind: 'terminal'; text: string }
  | { kind: 'retry'; text: string }

const TERMINAL_CODES = new Set([
  'pair-not-found', 'pair-expired', 'qr-expired', 'qr-used', 'qr-rejected', 'key-rejected',
  'already-claimed', 'access-revoked', 'invalid-claim', 'invalid-snapshot', 'session-exists',
  'snapshot-too-large', 'qr-required', 'key-required', 'host-required', 'origin-rejected', 'invalid-target',
])

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function isRetryable(e: unknown): boolean {
  if (e instanceof PairRejectedError) {
    if (e.status === 413 || (e.code && TERMINAL_CODES.has(e.code))) return false
    // pair-busy, invalid-json и неизвестные 5xx — можно повторить тем же ключом
    return e.status >= 500 || e.code === 'pair-busy' || e.code === 'invalid-json' || e.status === 409
  }
  // Локальные сбои (блокировка журнала, конфликт равных updatedAt, сбой записи) исправимы повтором.
  return true
}

export function PairPage({ id, token, assertBeansIdle, onMerged }: {
  id: string
  token: string
  assertBeansIdle: () => void
  onMerged: (d: AppData) => void
}) {
  const [stage, setStage] = useState<Stage>({ kind: 'loading' })
  const [busy, setBusy] = useState(false)
  const [guestKey, setGuestKey] = useState<string | null>(() => loadPairGuestKey(id))
  const [confirmRevoke, setConfirmRevoke] = useState(false)
  const [ownRevoked, setOwnRevoked] = useState(false)
  const [revokeNote, setRevokeNote] = useState('')
  const [revokeError, setRevokeError] = useState('')
  const [doneNote, setDoneNote] = useState('')
  const busyRef = useRef(false)

  const callExchange = (key: string) =>
    exchangePairJournal({ role: 'guest', id, key, assertBeansIdle, onMerged })

  /* Хост не объявляет подключение завершённым, пока не увидит этот маркер.
     Сбой уведомления не отменяет уже сохранённые данные, но и не скрывается. */
  const notifyDone = async (key: string) => {
    try {
      await pairDone(id, key)
      setDoneNote('')
    } catch {
      setDoneNote('Данные сохранены здесь, но старое устройство не узнало о завершении. Нажмите «Сообщить старому устройству ещё раз» или на нём «Завершить подключение» после сохранения.')
    }
  }

  const succeed = (key: string, result: PairExchangeResult) => {
    const merged = result.merged ?? result.snapshot
    /* Токен уже израсходован, а ключ устройства сохранён: оставляем адрес до перехода,
       иначе App перерисуется на «Сегодня» и итог обмена исчезнет. */
    setGuestKey(key)
    setStage({ kind: 'success', snapshot: result.snapshot, merged, counts: countData(merged) })
    void notifyDone(key)
  }

  const handleExchangeResult = (key: string, result: PairExchangeResult) => {
    if (result.apply) {
      /* exchangePairJournal уже вызвал onMerged после подтверждённой локальной записи */
      succeed(key, result)
      return
    }
    const text = result.failed.length
      ? `Не удалось сохранить локально: ${result.failed.join(', ')}. Данные могли сохраниться частично — повторите получение, журнал не потерян.`
      : result.message || 'Локальная запись не подтверждена. Повторите получение.'
    setStage({ kind: 'retry', text })
  }

  const handleFailure = (e: unknown) => {
    if (isRetryable(e)) {
      setStage({ kind: 'retry', text: errorText(e) })
      return
    }
    setStage({ kind: 'terminal', text: errorText(e) })
  }

  const resume = async () => {
    if (busyRef.current) return
    busyRef.current = true; setBusy(true); setStage({ kind: 'loading' })
    try {
      const saved = loadPairGuestKey(id)
      if (!saved) {
        const counts = await previewPair(id, token)
        setStage({ kind: 'preview', counts })
        return
      }
      try {
        const result = await callExchange(saved)
        handleExchangeResult(saved, result)
        return
      } catch (e) {
        if (!(e instanceof PairRejectedError && e.code === 'key-rejected')) {
          handleFailure(e)
          return
        }
        /* claim мог не дойти до сервера при потере ответа — повтор идемпотентен с тем же ключом */
        try {
          await claimPair(id, token, saved)
        } catch (claimError) {
          handleFailure(claimError)
          return
        }
      }
      try {
        const result = await callExchange(saved)
        handleExchangeResult(saved, result)
      } catch (e) { handleFailure(e) }
    } catch (e) {
      handleFailure(e)
    } finally {
      busyRef.current = false; setBusy(false)
    }
  }

  const confirm = async () => {
    if (busyRef.current) return
    busyRef.current = true; setBusy(true)
    try {
      const key = guestKey ?? loadPairGuestKey(id) ?? newPairKey()
      /* Ключ гостя сохраняем до claim: после потери ответа повтор безопасен. */
      if (!savePairGuestKey(id, key)) {
        setStage({ kind: 'retry', text: 'Не удалось сохранить ключ доступа на этом устройстве. Журнал ещё не запрошен.' })
        return
      }
      setGuestKey(key)
      await claimPair(id, token, key)
      const result = await callExchange(key)
      handleExchangeResult(key, result)
    } catch (e) {
      handleFailure(e)
    } finally {
      busyRef.current = false; setBusy(false)
    }
  }

  useEffect(() => {
    if (!pairingEnabled()) {
      setStage({ kind: 'terminal', text: 'Обмен по QR не настроен в этой сборке. Он не делает сетевых запросов и не меняет журнал.' })
      return
    }
    if (!validPairToken(id) || !validPairToken(token)) {
      setStage({ kind: 'terminal', text: 'Ссылка QR-обмена повреждена. Покажите новый QR на старом устройстве.' })
      return
    }
    void resume()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, token])

  const revokeOwn = async () => {
    if (busyRef.current || !guestKey) return
    busyRef.current = true; setBusy(true); setRevokeError('')
    try {
      await revokePair(id, guestKey, 'guest')
      const cleared = savePairGuestKey(id, null)
      setOwnRevoked(true); setConfirmRevoke(false)
      setRevokeNote(cleared
        ? 'Доступ этого устройства отозван, ключ обмена удалён с устройства. Уже полученные записи остались здесь.'
        : 'Доступ отозван на сервере, но ключ не удалось удалить с устройства.')
    } catch (e) {
      if (e instanceof PairRejectedError && (e.code === 'pair-not-found' || e.code === 'pair-expired')) {
        const cleared = savePairGuestKey(id, null)
        setOwnRevoked(true); setConfirmRevoke(false)
        setRevokeNote(cleared ? 'Сессия уже не действует, ключ обмена удалён с устройства.' : 'Сессия уже не действует, но ключ не удалось удалить.')
      } else {
        setRevokeError(errorText(e))
      }
    } finally {
      busyRef.current = false; setBusy(false)
    }
  }

  const titleId = 'pair-page-title'
  return (
    <div className="settings-page pairing-page">
      <section className="settings-section settings-pairing" aria-labelledby={titleId}>
        <p className="settings-kicker">Один журнал на двух устройствах</p>
        <h1 id={titleId}>Подключение второго устройства</h1>
        <p className="small pairing-warning" role="note">
          Сервер обмена временный: снимок доступен не более 24 часов, затем удаляется при очистке.
          Постоянного общего журнала нет — после обмена сохраните копию файлом в настройках.
        </p>

        {stage.kind === 'loading' && (
          <p className="small" role="status">{busy ? 'Проверяю доступ и готовлю обмен…' : 'Загружаю данные обмена…'}</p>
        )}

        {stage.kind === 'preview' && (
          <>
            <h2>Подтвердить объединение журналов?</h2>
            <p className="small">
              Записи этого устройства объединятся с журналом старого устройства.
              Старое устройство получит ваши записи, когда на нём нажмут «Завершить подключение».
            </p>
            <PairCountsList counts={stage.counts} title="Состав журнала старого устройства" />
            {stage.counts.deleted > 0 && (
              <p className="small pairing-warning" role="note">
                В старом журнале есть метки удалений ({stage.counts.deleted}): удалённые записи будут удалены и на этом устройстве.
              </p>
            )}
            <div className="pairing-actions">
              <button type="button" className="btn" disabled={busy} onClick={() => void confirm()}>
                {busy ? 'Объединяю журналы…' : 'Подтвердить и получить журнал'}
              </button>
            </div>
          </>
        )}

        {stage.kind === 'retry' && (
          <>
            <p className="settings-feedback small pairing-error" role="alert">{stage.text}</p>
            <div className="pairing-actions">
              <button type="button" className="btn" disabled={busy} onClick={() => void resume()}>
                {busy ? 'Повторяю…' : 'Повторить'}
              </button>
            </div>
          </>
        )}

        {stage.kind === 'terminal' && (
          <>
            <p className="settings-feedback small pairing-error" role="alert">{stage.text}</p>
            <div className="pairing-actions">
              <button type="button" className="btn" onClick={() => navigate({ name: 'settings' })}>
                Открыть настройки
              </button>
            </div>
          </>
        )}

        {stage.kind === 'success' && (
          <>
            <p className="settings-feedback" role="status">
              ✅ Журналы объединены и сохранены на этом устройстве. {dataChangesSummary(stage.snapshot, stage.merged)}
            </p>
            <PairCountsList counts={stage.counts} title="Журнал на этом устройстве после обмена" />
            <p className="small pairing-warning">
              Напоминание: сервер обмена временный (до 24 часов). Сохранённые на устройстве записи останутся, но общего журнала на сервере нет — сделайте копию файлом.
            </p>
            <div className="pairing-actions">
              <button type="button" className="btn" onClick={() => navigate({ name: 'journal' })}>
                Открыть журнал
              </button>
              {guestKey && !ownRevoked && !confirmRevoke && (
                <button type="button" className="btn secondary" disabled={busy} onClick={() => setConfirmRevoke(true)}>
                  Отозвать доступ этого устройства
                </button>
              )}
            </div>
            {confirmRevoke && !ownRevoked && (
              <div className="pairing-confirm" role="group" aria-label="Подтверждение отзыва доступа">
                <p className="small">
                  Отозвать доступ этого устройства к сессии обмена? Полученные записи останутся на устройстве, но повторно подключиться по этому QR будет нельзя.
                </p>
                <button type="button" className="btn" disabled={busy} onClick={() => void revokeOwn()}>
                  {busy ? 'Отзываю доступ…' : 'Да, отозвать доступ'}
                </button>
                <button type="button" className="btn secondary" disabled={busy} onClick={() => setConfirmRevoke(false)}>
                  Не отзывать
                </button>
              </div>
            )}
            {doneNote && (
              <>
                <p className="small pairing-warning" role="status">{doneNote}</p>
                <button type="button" className="btn secondary" disabled={busy}
                  onClick={() => { if (guestKey) void notifyDone(guestKey) }}>
                  Сообщить старому устройству ещё раз
                </button>
              </>
            )}
            {ownRevoked && <p className="small" role="status">{revokeNote}</p>}
            {revokeError && <p className="settings-feedback small pairing-error" role="alert">{revokeError}</p>}
          </>
        )}
      </section>
    </div>
  )
}
