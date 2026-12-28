import { useEffect, useRef, useState } from 'react'
import { btSupported, connectScale, hex, ScaleNotSelected } from './bt/bt'
import type { ScaleHandle } from './bt/bt'
import { normalizeScaleReading, toWeightSampleReading } from './bt/driver'
import type { ScaleDriver, ScaleReading } from './bt/driver'
import type { WeightSampleReading } from './types'
import { LIVE_MAX_GAP_MS } from './brewlog/liveTrace'
import { downloadText } from './download'
import './scaleInstrument.css'

const BLUEFY_APP_STORE = 'https://apps.apple.com/app/bluefy-web-ble-browser/id1492822055'

function appleMobile() {
  const { userAgent, platform, maxTouchPoints } = navigator
  return /iPhone|iPad|iPod/i.test(userAgent) || (platform === 'MacIntel' && maxTouchPoints > 1)
}

function ScaleBluetoothHelp() {
  const [copyStatus, setCopyStatus] = useState('')
  // Recipe URLs refer to local records and will not open from another browser's storage.
  const link = window.location.origin + '/#/'
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link)
      setCopyStatus('Адрес скопирован.')
    } catch { setCopyStatus('Скопируйте адрес вручную.') }
  }

  return <details>
    <summary style={{ minHeight: 44, alignContent: 'center' }}>Весы на iPhone и iPad: через Bluefy</summary>
    <p>Откройте BrewMate в <a href={BLUEFY_APP_STORE}>Bluefy</a>. В Safari и установленной веб-версии подключение весов недоступно.</p>
    <p>Вставьте адрес BrewMate в Bluefy, откройте нужный рецепт и нажмите «Подключить весы». Подключаются только совместимые модели.</p>
    <p><code style={{ overflowWrap: 'anywhere' }}>{link}</code></p>
    <button type="button" className="chip" style={{ minHeight: 44 }} onClick={() => void copy()}>Скопировать адрес BrewMate</button>
    <p className="small" role="status">{copyStatus}</p>
    <p className="small">Рецепты из Safari не появятся в Bluefy автоматически. Без весов таймер работает как обычно.</p>
  </details>
}

/* onWeight получает структурированное граммовое чтение или null, если оно непригодно. */
export function ScaleChip({ onWeight, receiptTrace = false }: {
  onWeight?: (reading: WeightSampleReading | null) => void
  /** V60/Switch live trace needs interpretation boundaries, not replayed readings. */
  receiptTrace?: boolean
}) {
  const [on, setOn] = useState(false)
  const [name, setName] = useState('')
  const [driver, setDriver] = useState<ScaleDriver | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [reconnecting, setReconnecting] = useState(false)
  const [connected, setConnected] = useState(false)
  const [raw, setRawG] = useState<number | null>(null)
  const [unit, setUnit] = useState('г')
  const [stable, setStable] = useState(false)
  const [offset, setOffset] = useState(0)
  const offsetRef = useRef(0)
  const unitRef = useRef('г')
  const latestReading = useRef<{ reading: ScaleReading; driver: ScaleDriver; receivedAtMs: number } | null>(null)
  const [debug, setDebug] = useState(false)
  const [log, setLog] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [selectionStatus, setSelectionStatus] = useState('')
  const handle = useRef<ScaleHandle | null>(null)
  const session = useRef<AbortController | null>(null)
  const changingReading = useRef<{ owner: ScaleHandle; pending: number } | null>(null)
  const readingTimeout = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cbRef = useRef(onWeight)
  useEffect(() => { cbRef.current = onWeight }, [onWeight])

  /* Уход с экрана отменяет даже ещё открытый chooser и позднее подключение. */
  useEffect(() => () => {
    if (readingTimeout.current) clearTimeout(readingTimeout.current)
    session.current?.abort()
    session.current = null
    handle.current?.disconnect()
    handle.current = null
  }, [])

  const push = (line: string) => setLog(r => [...r.slice(-400), `${new Date().toISOString().slice(11, 23)} ${line}`])

  const send = async (bytes: number[], label: string) => {
    const active = handle.current
    if (!active) return
    const change = receiptTrace
      ? changingReading.current?.owner === active ? changingReading.current : { owner: active, pending: 0 }
      : null
    if (change) {
      changingReading.current = change
      change.pending++
      cbRef.current?.(null)
    }
    try {
      await active.write(new Uint8Array(bytes))
      if (handle.current !== active) return
      push(`→ ${label}: ${bytes.map(x => x.toString(16).padStart(2, '0')).join(' ')}`)
    } catch (e) {
      if (handle.current !== active) return
      push(`✖ ${label}: ${(e as Error).message}`)
      setSelectionStatus('Команда не подтверждена весами.')
    } finally {
      // Do not join packets buffered during a tare/unit change to old readings.
      if (change) {
        change.pending--
        if (changingReading.current === change && change.pending === 0) changingReading.current = null
        if (handle.current === active) cbRef.current?.(null)
      }
    }
  }

  const connect = async () => {
    if (session.current) return
    setError(null)
    setSelectionStatus('')
    unitRef.current = 'г'
    offsetRef.current = 0
    latestReading.current = null
    setOffset(0)
    if (!btSupported()) {
      setError('Web Bluetooth недоступен в этом браузере/окружении.')
      return
    }
    const attempt = new AbortController()
    session.current = attempt
    const current = () => session.current === attempt && !attempt.signal.aborted
    setConnecting(true)
    let drv: ScaleDriver | null = null
    try {
      const h = await connectScale(
        (uuid, bytes) => {
          if (!current() || !drv) return
          const short = uuid.replace(/-/g, '').slice(4, 8)
          const p = drv.parse(short, bytes)
          if (p) {
            const receivedAtMs = Date.now()
            const normalized = normalizeScaleReading(p, unitRef.current, offsetRef.current)
            unitRef.current = normalized.unit
            offsetRef.current = normalized.siteTareOffset
            latestReading.current = { reading: p, driver: drv, receivedAtMs }
            setOffset(normalized.siteTareOffset)
            setRawG(p.rawG)
            setStable(p.stable)
            setUnit(p.unit)
            if (receiptTrace) {
              if (readingTimeout.current) clearTimeout(readingTimeout.current)
              readingTimeout.current = setTimeout(() => {
                if (!current()) return
                latestReading.current = null
                setRawG(null)
                setStable(false)
                cbRef.current?.(null)
              }, LIVE_MAX_GAP_MS + 1)
            }
            // Evidence is created only for an accepted, explicitly gram-based reading.
            cbRef.current?.(changingReading.current?.owner === handle.current ? null :
              toWeightSampleReading(p, drv, normalized.siteTareOffset, receivedAtMs))
          } else if (receiptTrace) cbRef.current?.(null)
          push(`${short} | ${hex(bytes)}`)
        },
        line => { if (current()) {
          push(line)
          if (line === '✖ переподключение не удалось') {
            setReconnecting(false)
            setSelectionStatus('Переподключение не удалось. Подключите заново или продолжайте без весов.')
          } else if (line.startsWith('✖')) setSelectionStatus('Ошибка связи с весами. Отключите и выберите весы снова.')
        } },
        (_deviceName, confirmedDriver) => {
          if (!current()) return
          drv = confirmedDriver
          setDriver(drv)
          setConnected(true)
          setReconnecting(false)
          setSelectionStatus('')
        },
        () => {
          if (!current()) return
          drv = null
          setConnected(false)
          setReconnecting(true)
          setSelectionStatus('Связь с весами потеряна. Переподключение…')
          latestReading.current = null
          changingReading.current = null
          if (receiptTrace) {
            if (readingTimeout.current) clearTimeout(readingTimeout.current)
            offsetRef.current = 0
            unitRef.current = 'г'
            setOffset(0)
          }
          setRawG(null)
          setStable(false)
          cbRef.current?.(null)
        },
        attempt.signal,
      )
      if (!current()) { h.disconnect(); return }
      handle.current = h
      setName(h.name)
      setOn(true)
      setConnecting(false)
    } catch (e) {
      if (!current()) return
      session.current = null
      setConnecting(false)
      setReconnecting(false)
      setConnected(false)
      setDriver(null)
      if (e instanceof ScaleNotSelected) {
        setSelectionStatus('Весы не выбраны. Повторите подключение или продолжайте без весов.')
      } else {
        setError(e instanceof Error && e.message ? e.message : 'Не удалось подключить весы.')
      }
    }
  }

  const disconnect = () => {
    setError(null)
    session.current?.abort(); session.current = null
    handle.current?.disconnect(); handle.current = null
    changingReading.current = null
    if (readingTimeout.current) clearTimeout(readingTimeout.current)
    setConnecting(false); setReconnecting(false); setConnected(false); setDriver(null); setSelectionStatus('')
    setOn(false); setRawG(null); offsetRef.current = 0; unitRef.current = 'г'
    latestReading.current = null
    setOffset(0); setLog([]); setDebug(false)
    cbRef.current?.(null)
  }

  const net = raw === null ? null : raw - offset

  const setSiteTare = (value: number) => {
    if (!connected || raw === null) return
    offsetRef.current = value
    setOffset(value)
    if (receiptTrace) {
      // Changing the site offset is not a new BLE notification.
      cbRef.current?.(null)
    } else {
      const latest = latestReading.current
      if (latest) cbRef.current?.(toWeightSampleReading(latest.reading, latest.driver, value, latest.receivedAtMs))
    }
  }

  // Named actions keep device vs local tare separate. A future command adapter
  // must use these same guards; it cannot synthesize a user gesture for BLE selection.
  const connectOrRetry = () => {
    if (connecting || reconnecting || connected) return
    if (on) disconnect()
    return connect()
  }
  const cancelConnection = () => {
    if (!connecting) return
    disconnect()
    setSelectionStatus('Подключение отменено. Можно продолжать без весов.')
  }
  const tareDevice = () => {
    if (connected && driver?.tare) return send(driver.tare(), 'tare (весы)')
  }
  const tareDisplay = () => {
    if (connected && raw !== null) setSiteTare(raw)
  }
  const changeUnit = (next: 'g' | 'ml') => {
    if (connected && driver?.setUnit) return send(driver.setUnit(next), 'unit')
  }
  const exportDiagnostics = () => downloadText(
    `scale-log-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.txt`,
    [`device: ${name}`, `driver: ${driver?.label ?? 'не выбран'}`, ...log].join('\n'), 'text/plain')

  if (!on && !btSupported()) return (
    <div className="scaleBox scale-instrument" role="group" aria-label="Весы">
      <div className="scale-heading">Весы <span className="scale-state">Не подключены</span></div>
      <p className="scale-message">Bluetooth-весы недоступны в этом браузере. Таймер можно использовать без них.</p>
      {appleMobile() && <ScaleBluetoothHelp />}
    </div>
  )

  const connectionState = connecting ? 'Подключение…'
    : reconnecting ? 'Переподключение…'
    : on && connected ? 'Подключены'
    : on ? 'Связь потеряна' : 'Не подключены'

  return (
    <div className="scaleBox scale-instrument" role="group" aria-label="Весы">
      <div className="scale-heading">
        <span>Весы</span>
        <span className="scale-state" role="status">{connectionState}</span>
      </div>
      {on && <div className="scale-device">{name}</div>}
      {on && net !== null && (
        <div className="scaleWeight">
          <div className="scale-measurement">
            <span className="val">{net.toFixed(1)}</span>
            <span className="unit"> {unit}</span>
          </div>
          <div className={'scale-stability' + (stable ? ' ok' : '')}>{stable ? 'Стабильно' : 'Вес меняется'}</div>
          {offset !== 0 && <div className="scale-message">Тара приложения: {offset.toFixed(1)} {unit}</div>}
        </div>
      )}
      {on && net === null && <p className="scale-message scale-reading-empty">Нет свежего показания</p>}
      {on && raw !== null && unit !== 'г' && (
        <p className="scale-message" role="status">
          Весы передают {unit}. Для записи фактической массы и кривой переключите единицы на граммы (г).
          Показания в других единицах не записываются как граммы.
        </p>
      )}
      {!on && !connecting && <p className="scale-message">Таймер работает и без весов.</p>}
      <div className="scale-status-message" role="status">{selectionStatus}</div>
      {error && <div role="alert" className="scale-error">{error}</div>}
      {!on && !connecting && <button type="button" className="scale-control" onClick={connectOrRetry}>Подключить весы</button>}
      {connecting && <button type="button" className="scale-control" onClick={cancelConnection}>Отменить подключение</button>}
      {on && !connected && (
        <div className="scale-actions">
          {!reconnecting && <button type="button" className="scale-control" onClick={connectOrRetry}>Подключить заново</button>}
          <button type="button" className="scale-control" onClick={disconnect}>Отключить весы</button>
        </div>
      )}
      {on && connected && (driver?.tare
        ? <button type="button" className="scale-control scale-primary" onClick={tareDevice}>Обнулить весы</button>
        : <>
          <button type="button" className="scale-control" disabled={raw === null} onClick={tareDisplay}>Обнулить в приложении</button>
          <p className="scale-message">Меняет показание только в BrewMate, не на самих весах.</p>
        </>)}
      {on && <details className="scale-options">
        <summary>Настройки весов</summary>
        <div className="scale-options-body">
          {(!connected || driver?.tare) && <>
            <button type="button" className="scale-control" disabled={!connected || raw === null} onClick={tareDisplay}>Обнулить в приложении</button>
            <p className="scale-message">Меняет показание только в BrewMate, не на самих весах.</p>
          </>}
          {driver?.setUnit && (
            <div className="scale-units" role="group" aria-label="Единицы весов">
              <button type="button" className="scale-control" aria-pressed={raw !== null && unit === 'г'} disabled={!connected} onClick={() => changeUnit('g')}>Граммы</button>
              <button type="button" className="scale-control" aria-pressed={raw !== null && unit === 'мл'} disabled={!connected} onClick={() => changeUnit('ml')}>Миллилитры</button>
            </div>
          )}
          <button type="button" className="scale-control" aria-expanded={debug} onClick={() => setDebug(d => !d)}>
            {debug ? 'Скрыть диагностику' : 'Диагностика весов'}
          </button>
          {debug && <>
            <button type="button" className="scale-control" onClick={exportDiagnostics}>Скачать лог</button>
            <div className="rawLog">
              <div>драйвер: {driver?.label ?? 'не выбран'} · raw: {raw?.toFixed(1) ?? '—'} {unit} · net: {net?.toFixed(1) ?? '—'} {unit} · offset: {offset.toFixed(1)}</div>
              {log.length === 0 && '—'}
              {log.map((l, i) => <div key={i}>{l}</div>)}
            </div>
          </>}
          {connected && <button type="button" className="scale-control" onClick={disconnect}>Отключить весы</button>}
        </div>
      </details>}
    </div>
  )
}
