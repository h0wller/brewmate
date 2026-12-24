import { useEffect, useId, useRef, useState } from 'react'
import { exchangePairJournal } from './pairingSession'
import type { AppData } from './sync/merge'
import { dataChangesSummary } from './sync/summary'
import {
  countData, issueQrPair, loadPairHost, newPairKey, pairInviteUrl, pairStatus, revokePair, savePairHost, validPairToken,
} from './sync/pairing'
import { SyncJournalUnavailableError } from './sync/sync'
import { PairRejectedError } from './sync/pairing'
import type { PairCounts, PairHost } from './sync/pairing'
import { PairCountsList, PairQr } from './PairingCounts'

const sessionExpiredText = 'Сессия обмена истекла (24 часа). Создайте новый QR.'

export function PairingSettings({ assertBeansIdle, onMerged }: {
  assertBeansIdle: () => void
  onMerged: (d: AppData) => void
}) {
  const id = useId()
  const [host, setHost] = useState<PairHost | null>(() => loadPairHost())
  const [admissionInput, setAdmissionInput] = useState('')
  const publishing = useRef(false)
  const [busy, setBusy] = useState<'' | 'publish' | 'finish' | 'cancel' | 'revoke'>('')
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [counts, setCounts] = useState<PairCounts | null>(null)
  const [remoteClaimed, setRemoteClaimed] = useState(false)
  const [confirmRevoke, setConfirmRevoke] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  const active = Boolean(host && !host.paired && !host.revoked)
  const qrActive = Boolean(active && host?.qrKey && host.qrExpiresAt && host.qrExpiresAt > now)
  const expiredQr = Boolean(active && host?.qrKey && host.qrExpiresAt && host.qrExpiresAt <= now)
  const pendingPublish = Boolean(active && host?.qrKey && !host.qrExpiresAt)
  const idle = Boolean(active && !host?.qrKey)

  const qrExpiresAt = host?.qrExpiresAt
  useEffect(() => {
    // Тикаем и после истечения, иначе экран навсегда останется в состоянии «QR активен» с 0:00.
    if (!qrExpiresAt) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [qrExpiresAt])

  useEffect(() => {
    if (!host || host.revoked) return
    let cancelled = false
    void pairStatus(host.id, host.hostKey)
      .then(state => {
        if (cancelled) return
        setCounts(state.counts)
        if (state.claimed && !state.guestDone) {
          setRemoteClaimed(true)
          setStatus('Новое устройство подключилось, но ещё сохраняет журнал. Дождитесь успеха на нём.')
        } else if (state.claimed && !host.paired) {
          setRemoteClaimed(true)
          setStatus('Новое устройство сохранило журнал. Нажмите «Завершить подключение», чтобы получить его записи.')
        } else if (state.guestRevoked && !state.claimed) {
          setRemoteClaimed(false)
          setStatus('Новое устройство отозвало доступ. Нажмите «Завершить подключение», чтобы забрать уже опубликованные записи.')
        }
      })
      .catch(() => { /* Офлайн: сохранённое состояние остаётся; действия покажут реальную ошибку. */ })
    return () => { cancelled = true }
  }, [host])

  const failMessage = (e: unknown): string => e instanceof Error ? e.message : String(e)

  const startPublish = async (forceNew = false) => {
    if (busy || publishing.current) return
    publishing.current = true
    setBusy('publish'); setError(''); setStatus(''); setConfirmRevoke(false)
    let attempted: PairHost | null = null
    try {
      const reusable = !forceNew && host && !host.paired && !host.revoked ? host : null
      const sessionId = reusable?.id ?? newPairKey()
      const hostKey = reusable?.hostKey ?? newPairKey()
      // Одноразовый серверный допуск получает только ведущий (хост).
      const admissionKey = admissionInput.trim()
      // A pending host may already have published despite a lost response.
      // Read that session first; a code is required only for a new insert.
      if ((!reusable || admissionKey) && !validPairToken(admissionKey)) throw new Error('Введите одноразовый код допуска (32 hex-символа).')
      setAdmissionInput('')
      // Тот же qrKey для незавершённой публикации — idempotent повтор issueQr.
      const qrKey = reusable?.qrKey && !reusable.qrExpiresAt ? reusable.qrKey : newPairKey()
      const initialPublish = !reusable || pendingPublish
      const pending: PairHost = { id: sessionId, hostKey, qrKey }
      attempted = pending
      // Keep known published credentials on renewal failure; do not make an
      // existing session look like a new initial publication after reload.
      if (initialPublish) {
        if (!savePairHost(pending)) throw new Error('Не удалось сохранить доступ на этом устройстве. QR не показан.')
        setHost(pending)
      }
      setCounts(null); setRemoteClaimed(false)
      const result = await exchangePairJournal({ role: 'host', id: sessionId, key: hostKey,
        admission: admissionKey || undefined, allowCreate: initialPublish && validPairToken(admissionKey), assertBeansIdle, onMerged })
      if (!result.apply) throw new Error(result.message || 'Снимок не подтверждён локальной записью. QR не показан.')
      if (!result.failed.length) {
        setCounts(countData(result.merged ?? result.snapshot))
      }
      const expiresAt = await issueQrPair(sessionId, hostKey, qrKey)
      const saved: PairHost = { id: sessionId, hostKey, qrKey, qrExpiresAt: expiresAt }
      if (!savePairHost(saved)) throw new Error('Доступ не сохранился на этом устройстве. Повторите публикацию — QR не показан.')
      setHost(saved)
      setNow(Date.now())
      setCounts(countData(result.merged ?? result.snapshot))
      setStatus('Снимок журнала сохранён на сервере. Покажите QR новому телефону и подтвердите обмен на нём.')
    } catch (e) {
      if (e instanceof SyncJournalUnavailableError && pendingPublish) {
        setError('Снимок не найден или недоступен. Введите новый одноразовый код допуска и явно повторите публикацию.')
      } else if (e instanceof SyncJournalUnavailableError || (e instanceof PairRejectedError && (e.code === 'pair-expired' || e.code === 'pair-not-found'))) {
        savePairHost(null); setHost(null); setCounts(null)
        setError(sessionExpiredText)
      } else if (e instanceof PairRejectedError && e.code === 'already-claimed' && attempted) {
        const savedHost: PairHost = { id: attempted.id, hostKey: attempted.hostKey }
        savePairHost(savedHost); setHost(savedHost); setRemoteClaimed(true)
        setStatus('Новое устройство уже подключилось. Нажмите «Завершить подключение», новый QR не нужен.')
      } else {
        setError(failMessage(e))
      }
    } finally {
      publishing.current = false
      setBusy('')
    }
  }

  const finishPairing = async () => {
    if (!host || busy || host.revoked) return
    setBusy('finish'); setError(''); setStatus(''); setConfirmRevoke(false)
    try {
      const state = await pairStatus(host.id, host.hostKey)
      setCounts(state.counts)
      if (state.claimed && !state.guestDone) {
        // Гость ещё пишет объединённый снимок: успех сейчас был бы ложным.
        setRemoteClaimed(true)
        setStatus('Новое устройство ещё сохраняет журнал. Дождитесь успеха на нём и нажмите «Завершить подключение» снова.')
        return
      }
      if (!state.claimed && !state.guestRevoked) {
        setRemoteClaimed(false)
        if (!state.hasQr) {
          const saved: PairHost = { id: host.id, hostKey: host.hostKey }
          const ok = savePairHost(saved)
          setHost(saved)
          if (!ok) { setError('QR больше не действует, но это не сохранилось на устройстве.'); return }
          setStatus('QR больше не действует. Создайте новый QR.')
          return
        }
        if (host.qrKey && state.qrExpiresAt !== null) {
          const saved: PairHost = { id: host.id, hostKey: host.hostKey, qrKey: host.qrKey, qrExpiresAt: state.qrExpiresAt }
          savePairHost(saved); setHost(saved); setNow(Date.now())
        }
        setStatus('Новое устройство ещё не подтвердило обмен. Покажите QR и подтвердите обмен на нём.')
        return
      }
      setRemoteClaimed(true)
      const result = await exchangePairJournal({ role: 'host', id: host.id, key: host.hostKey, assertBeansIdle, onMerged })
      if (!result.apply) throw new Error(result.message || 'Локальная запись не подтверждена. Данные не объединены.')
      const saved: PairHost = { id: host.id, hostKey: host.hostKey, paired: true, ...(state.guestRevoked ? { revokedGuest: true } : {}) }
      const ok = savePairHost(saved)
      setHost(saved)
      const merged = result.merged ?? result.snapshot
      setCounts(countData(merged))
      setStatus(state.guestRevoked
        ? `Доступ нового устройства отозван. Уже опубликованные записи объединены. ${dataChangesSummary(result.snapshot, merged)}`
        : `✅ Подключение завершено: журналы объединены и сохранены на этом устройстве. ${dataChangesSummary(result.snapshot, merged)}`)
      if (!ok) setError('Данные объединены, но состояние подключения не сохранилось на этом устройстве.')
    } catch (e) {
      if (e instanceof PairRejectedError && (e.code === 'pair-expired' || e.code === 'pair-not-found')) {
        savePairHost(null); setHost(null); setCounts(null)
        setError(sessionExpiredText)
      } else {
        setError(failMessage(e))
      }
    } finally {
      setBusy('')
    }
  }

  const cancelQr = async () => {
    if (!host || busy || !host.qrKey) return
    setBusy('cancel'); setError(''); setStatus('')
    try {
      await revokePair(host.id, host.hostKey, 'qr')
      const saved: PairHost = { id: host.id, hostKey: host.hostKey }
      const ok = savePairHost(saved)
      setHost(saved); setRemoteClaimed(false)
      if (!ok) { setError('QR отменён на сервере, но состояние не сохранилось на устройстве. Повторите отмену.'); return }
      setStatus('QR отменён и больше не действует.')
    } catch (e) {
      setError(failMessage(e))
    } finally {
      setBusy('')
    }
  }

  const revokeGuest = async () => {
    if (!host || busy) return
    setBusy('revoke'); setError(''); setStatus('')
    try {
      await revokePair(host.id, host.hostKey, 'guest')
      const saved: PairHost = { id: host.id, hostKey: host.hostKey, revoked: true }
      const ok = savePairHost(saved)
      setHost(saved); setConfirmRevoke(false); setRemoteClaimed(false)
      if (!ok) { setError('Доступ отозван на сервере, но состояние не сохранилось на устройстве.'); return }
      setStatus('Доступ отозван. Новое устройство больше не сможет получать изменения; уже полученные записи остались на нём.')
    } catch (e) {
      setError(failMessage(e))
    } finally {
      setBusy('')
    }
  }

  let inviteHref: string | null = null
  if (qrActive && host?.qrKey) {
    try { inviteHref = pairInviteUrl(window.location.origin, host.id, host.qrKey) }
    catch { inviteHref = null }
  }
  const secondsLeft = host?.qrExpiresAt ? Math.max(0, Math.ceil((host.qrExpiresAt - now) / 1000)) : 0
  const countdown = `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, '0')}`

  return (
    <section className="settings-section settings-pairing" aria-labelledby={id + '-pair'}>
      <p className="settings-kicker">Первый обмен по QR</p>
      <h2 id={id + '-pair'}>Подключить второй телефон по QR</h2>
      <p id={id + '-pair-help'}>
        Старый телефон публикует свежий снимок журнала с метками удалений и показывает одноразовый QR.
        Новый телефон подтверждает объединение и автоматически получает записи.
        Это отдельно от копии файлом и ручной синхронизации.
      </p>
      <p className="small pairing-warning">
        Сервер обмена временный: снимок доступен не более 24 часов, затем удаляется при очистке.
        Постоянного общего журнала нет — после обмена сохраните копию файлом.
      </p>
      <p className="small">
        В обмен входят рецепты, зерно, заваривания, каппинги, замеры помола, dial-in и фото-профили, метки удалений.
        Вода, концентраты, CVA и личные оценки в QR-обмен не входят.
      </p>

      {(!host || host.revoked || pendingPublish) && (
        <>
          <label className="field-label" htmlFor={id + '-admission'}>Одноразовый код допуска (выдаётся владельцем стенда)</label>
          <input id={id + '-admission'} className="file-input" type="password" inputMode="text"
            maxLength={32} autoComplete="off" disabled={busy !== ''} value={admissionInput}
            onChange={event => setAdmissionInput(event.target.value)}
            placeholder="32 hex-символа" />
        </>
      )}
      {!host && (
        <button type="button" className="btn" aria-describedby={id + '-pair-help'} disabled={busy !== ''}
          onClick={() => void startPublish(false)}>
          {busy === 'publish' ? 'Публикую снимок…' : 'Создать QR для подключения'}
        </button>
      )}

      {active && host && (
        <>
          {pendingPublish && (
            <>
              <p className="small">Снимок ещё не подтверждён сервером. QR не показан; данные ещё не переданы.</p>
              <div className="pairing-actions">
                <button type="button" className="btn" disabled={busy !== ''} onClick={() => void startPublish(false)}>
                  {busy === 'publish' ? 'Публикую снимок…' : 'Повторить публикацию'}
                </button>
              </div>
            </>
          )}
          {qrActive && inviteHref && (
            <>
              <div className="pairing-qr">
                <PairQr value={inviteHref} />
                <a className="pairing-link" href={inviteHref}>Ссылка для второго телефона</a>
                <p className="small">QR действует ещё {countdown}. QR одноразовый.</p>
              </div>
              <p className="small pairing-warning">
                Показывайте QR только своему второму телефону: кто отсканирует его первым, сможет подтвердить обмен.
              </p>
            </>
          )}
          {qrActive && !inviteHref && (
            <p className="small" role="alert">Не удалось построить ссылку для QR. Откройте BrewMate по https или на localhost и повторите.</p>
          )}
          {expiredQr && !remoteClaimed && (
            <>
              <p className="small">Срок действия QR истёк. Он больше не сработает — создайте новый QR.</p>
              <div className="pairing-actions">
                <button type="button" className="btn" disabled={busy !== ''} onClick={() => void startPublish(false)}>
                  {busy === 'publish' ? 'Публикую снимок…' : 'Создать новый QR'}
                </button>
              </div>
            </>
          )}
          {idle && !remoteClaimed && (
            <>
              <p className="small">QR сейчас не активен.</p>
              <div className="pairing-actions">
                <button type="button" className="btn" disabled={busy !== ''} onClick={() => void startPublish(false)}>
                  {busy === 'publish' ? 'Публикую снимок…' : 'Создать новый QR'}
                </button>
              </div>
            </>
          )}
          {counts && <PairCountsList counts={counts} title="Что попадёт в обмен" />}
          {remoteClaimed && (
            <p className="small">Новое устройство подтвердило обмен. Нажмите «Завершить подключение», чтобы получить его записи.</p>
          )}
          <div className="pairing-actions">
            <button type="button" className="btn" disabled={busy !== ''} onClick={() => void finishPairing()}>
              {busy === 'finish' ? 'Проверяю подключение…' : 'Завершить подключение'}
            </button>
            {qrActive && (
              <button type="button" className="btn secondary" disabled={busy !== ''} onClick={() => void cancelQr()}>
                {busy === 'cancel' ? 'Отменяю QR…' : 'Отменить QR'}
              </button>
            )}
            {!confirmRevoke ? (
              <button type="button" className="btn secondary" disabled={busy !== ''} onClick={() => setConfirmRevoke(true)}>
                Отозвать доступ
              </button>
            ) : (
              <div className="pairing-confirm" role="group" aria-label="Подтверждение отзыва доступа">
                <p className="small">Отозвать доступ нового устройства? Уже полученные им записи останутся на нём.</p>
                <button type="button" className="btn" disabled={busy !== ''} onClick={() => void revokeGuest()}>
                  {busy === 'revoke' ? 'Отзываю доступ…' : 'Да, отозвать'}
                </button>
                <button type="button" className="btn secondary" disabled={busy !== ''} onClick={() => setConfirmRevoke(false)}>
                  Не отзывать
                </button>
              </div>
            )}
          </div>
        </>
      )}

      {host?.paired && !host.revoked && (
        <>
          <p className="small">{host.revokedGuest
            ? 'Доступ нового устройства отозван. Уже опубликованные записи объединены и сохранены на этом устройстве.'
            : 'Новое устройство подключено. Данные сохранены на этом устройстве. Доступ можно отозвать в любой момент.'}</p>
          {counts && <PairCountsList counts={counts} title="Журнал после объединения" />}
          <div className="pairing-actions">
            <button type="button" className="btn" disabled={busy !== ''} onClick={() => void finishPairing()}>
              {busy === 'finish' ? 'Обновляю журнал…' : 'Завершить подключение'}
            </button>
            {!confirmRevoke ? (
              <button type="button" className="btn secondary" disabled={busy !== ''} onClick={() => setConfirmRevoke(true)}>
                Отозвать доступ
              </button>
            ) : (
              <div className="pairing-confirm" role="group" aria-label="Подтверждение отзыва доступа">
                <p className="small">Отозвать доступ нового устройства? Уже полученные им записи останутся на нём.</p>
                <button type="button" className="btn" disabled={busy !== ''} onClick={() => void revokeGuest()}>
                  {busy === 'revoke' ? 'Отзываю доступ…' : 'Да, отозвать'}
                </button>
                <button type="button" className="btn secondary" disabled={busy !== ''} onClick={() => setConfirmRevoke(false)}>
                  Не отзывать
                </button>
              </div>
            )}
          </div>
        </>
      )}

      {host?.revoked && (
        <>
          <p className="small">Доступ нового устройства отозван. Уже полученные им записи остались на нём.</p>
          <div className="pairing-actions">
            <button type="button" className="btn" disabled={busy !== ''} onClick={() => void startPublish(true)}>
              {busy === 'publish' ? 'Публикую снимок…' : 'Создать новый QR'}
            </button>
          </div>
        </>
      )}

      {error && <p className="settings-feedback small pairing-error" role="alert">{error}</p>}
      {status && <p className="settings-feedback" role="status">{status}</p>}
    </section>
  )
}
