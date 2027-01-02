import { useEffect, useRef, useState } from 'react'
import { btSupported, connectScale, hex, ScaleNotSelected } from './bt/bt'
import type { ScaleHandle } from './bt/bt'
import { normalizeScaleReading, toWeightSampleReading } from './bt/driver'
import type { ScaleDriver, ScaleReading } from './bt/driver'
import type { WeightSampleReading } from './types'
import { LIVE_MAX_GAP_MS } from './brewlog/liveTrace'
import { downloadText } from './download'
import './scaleInline.css'

const BLUEFY_APP_STORE = 'https://apps.apple.com/app/bluefy-web-ble-browser/id1492822055'

function appleMobile() {
  const { userAgent, platform, maxTouchPoints } = navigator
  return /iPhone|iPad|iPod/i.test(userAgent) || (platform === 'MacIntel' && maxTouchPoints > 1)
}

function ScaleBluetoothHelp({ compact = false }: { compact?: boolean }) {
  const [copyStatus, setCopyStatus] = useState('')
  // Recipe URLs refer to local records and will not open from another browser's storage.
  const link = window.location.origin + '/#/'
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link)
      setCopyStatus('Адрес скопирован.')
    } catch { setCopyStatus('Скопируйте адрес вручную.') }
  }

  const content = <>
    <p>Откройте BrewMate в <a href={BLUEFY_APP_STORE}>Bluefy</a>. В Safari и установленной веб-версии подключение весов недоступно.</p>
    <p>Вставьте адрес BrewMate в Bluefy, откройте нужный рецепт и нажмите «Подключить весы». Подключаются только совместимые модели.</p>
    <p><code style={{ overflowWrap: 'anywhere' }}>{link}</code></p>
    <button type="button" className={compact ? 'scale-inline-button' : 'chip'} style={{ minHeight: 44 }} onClick={() => void copy()}>Скопировать адрес BrewMate</button>
    <p className="small" role="status">{copyStatus}</p>
    <p className="small">Рецепты из Safari не появятся в Bluefy автоматически. Без весов таймер работает как обычно.</p>
  </>
  return compact ? content : <details>
    <summary style={{ minHeight: 44, alignContent: 'center' }}>Весы на iPhone и iPad: через Bluefy</summary>
    {content}
  </details>
}

/* onWeight получает структурированное граммовое чтение или null, если оно непригодно. */
export function ScaleChip({ onWeight, receiptTrace = false, inline }: {
  onWeight?: (reading: WeightSampleReading | null) => void
  /** V60/Switch live trace needs interpretation boundaries, not replayed readings. */
  receiptTrace?: boolean
  /** Guided timer owns the actual gram reading; inline controls never duplicate it. */
  inline?: { massInAction: boolean; liveMass: number | null }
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
    setOffset(0); setLog([])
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

  // Named actions share one capability-selected zero command. A future command
  // adapter must use these same guards; it cannot synthesize a BLE user gesture.
  const disconnectInline = () => { disconnect(); setDebug(false) }
  const connectOrRetry = () => {
    if (connecting || reconnecting || connected) return
    if (on) disconnectInline()
    return connect()
  }
  const cancelConnection = () => {
    if (!connecting) return
    disconnectInline()
    setSelectionStatus('Подключение отменено. Можно продолжать без весов.')
  }
  const zeroScale = () => {
    if (!connected || !driver) return
    // A failed hardware command must never silently become a local tare.
    if (driver.tare) return send(driver.tare(), 'tare (весы)')
    if (raw !== null) setSiteTare(raw)
  }
  const hardwareTare = !!driver?.tare
  const tareLabel = hardwareTare ? 'Обнулить' : 'Обнулить показание'
  const tareDisabled = !connected || !driver || (!hardwareTare && raw === null)
  const changeUnit = (next: 'g' | 'ml') => {
    if (connected && driver?.setUnit) return send(driver.setUnit(next), 'unit')
  }
  const exportDiagnostics = () => downloadText(
    `scale-log-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.txt`,
    [`device: ${name}`, `driver: ${driver?.label ?? 'не выбран'}`, ...log].join('\n'), 'text/plain')

  if (inline) {
    if (!on && !btSupported()) return appleMobile()
      ? <details className="scaleBox scale-inline">
          <summary><span>Весы</span><small>через Bluefy</small></summary>
          <div className="scale-inline-options"><ScaleBluetoothHelp compact /></div>
        </details>
      : <div className="scaleBox scale-inline scale-inline-unavailable">Весы <small>недоступны</small></div>

    if (!on) return <div className="scaleBox scale-inline" data-scale-message={error || selectionStatus ? '' : undefined}>
      <button type="button" className="scale-inline-button scale-inline-access"
        onClick={connecting ? cancelConnection : connectOrRetry}>
        {connecting ? 'Отменить подключение' : 'Подключить весы'}
      </button>
      {selectionStatus && <p className="scale-inline-message" role="status">{selectionStatus}</p>}
      {error && <p className="scale-inline-error" role="alert">{error}</p>}
    </div>

    const statusText = !connected ? (reconnecting ? 'поиск связи' : 'не подключены')
      : raw !== null && unit !== 'г' && net !== null ? `${net.toFixed(1)} ${unit}`
      : inline.liveMass === null ? 'нет данных'
      : inline.massInAction ? 'на связи' : `${inline.liveMass.toFixed(1)} г`

    return <details className="scaleBox scale-inline">
      <summary><span>Весы</span><small>{statusText}</small></summary>
      <div className="scale-inline-options">
        <p className="scale-device">{name}</p>
        {selectionStatus && <p className="scale-inline-message" role="status">{selectionStatus}</p>}
        {error && <p className="scale-inline-error" role="alert">{error}</p>}
        {on && raw !== null && unit !== 'г' && <p className="scale-inline-message" role="status">
          Показания в {unit} не записываются как граммы. Для кривой выбери граммы.
        </p>}
        {!connected && !reconnecting && <button type="button" className="scale-inline-button" onClick={connectOrRetry}>Подключить заново</button>}
        {driver && <button type="button" className="scale-inline-button scale-option-zero" disabled={tareDisabled} onClick={zeroScale}>{tareLabel}</button>}
        {driver && !hardwareTare && <p className="scale-inline-message">Только в BrewMate, не на весах.{offset !== 0 && ` Тара: ${offset.toFixed(1)} ${unit}.`}</p>}
        {driver?.setUnit && <div className="scale-inline-units" role="group" aria-label="Единицы весов">
          <button type="button" className="scale-inline-button" aria-pressed={raw !== null && unit === 'г'} disabled={!connected} onClick={() => changeUnit('g')}>Граммы</button>
          <button type="button" className="scale-inline-button" aria-pressed={raw !== null && unit === 'мл'} disabled={!connected} onClick={() => changeUnit('ml')}>Миллилитры</button>
        </div>}
        <button type="button" className="scale-inline-button scale-option-diagnostics" aria-expanded={debug} onClick={() => setDebug(d => !d)}>
          {debug ? 'Скрыть диагностику' : 'Диагностика весов'}
        </button>
        {debug && <>
          <button type="button" className="scale-inline-button" onClick={exportDiagnostics}>Скачать лог</button>
          <div className="rawLog">
            <div>драйвер: {driver?.label ?? 'не выбран'} · raw: {raw?.toFixed(1) ?? '—'} {unit} · net: {net?.toFixed(1) ?? '—'} {unit} · offset: {offset.toFixed(1)}</div>
            {log.length === 0 && '—'}
            {log.map((l, i) => <div key={i}>{l}</div>)}
          </div>
        </>}
        <button type="button" className="scale-inline-button scale-option-disconnect" onClick={disconnectInline}>Отключить весы</button>
      </div>
    </details>
  }

  if (!on && !btSupported()) return (
    <div className="scaleBox">
      <p className="small">Bluetooth-весы недоступны в этом браузере. Таймер можно использовать без них.</p>
      {appleMobile() && <ScaleBluetoothHelp />}
    </div>
  )

  const setUnitCmd = driver?.setUnit

  return (
    <div className="scaleBox">
      <div className="scaleRow">
        <button className={'chip' + (on ? ' on' : '')}
          disabled={connecting || reconnecting}
          onClick={() => {
            if (connecting || reconnecting) return
            if (on && connected) return disconnect()
            if (on) disconnect()
            return connect()
          }}>
          {connecting ? 'Подключение…' : reconnecting ? `⚖️ ${name} · переподключение…`
            : on && !connected ? 'Подключить заново' : on ? `⚖️ ${name}` : '⚖️ Подключить весы'}
        </button>
        {on && !connected && <button type="button" className="chip" onClick={disconnect}>Отключить весы</button>}
        {on && (
          <>
            {driver && <button className="chip" disabled={tareDisabled} onClick={zeroScale}>{tareLabel}</button>}
            {setUnitCmd && (
              <>
                <button className="chip" disabled={!connected} onClick={() => send(setUnitCmd('g'), 'unit')}>г</button>
                <button className="chip" disabled={!connected} onClick={() => send(setUnitCmd('ml'), 'unit')}>мл</button>
              </>
            )}
            <button className="chip" onClick={() => setDebug(d => !d)}>
              {debug ? 'скрыть лог' : 'лог'}
            </button>
          </>
        )}
      </div>
      {on && driver && !hardwareTare && <p className="small">Только в BrewMate, не на весах.</p>}
      <div className="small" role="status">{selectionStatus}</div>
      {error && <div role="alert" className="small" style={{ color: '#ff6961', margin: '4px 0' }}>{error}</div>}
      {on && net !== null && (
        <div className="scaleWeight">
          <span className="val">{net.toFixed(1)}</span>
          <span className="unit"> {unit}</span>
          <span className={'stab' + (stable ? ' ok' : '')}>{stable ? 'стабильно' : '…'}</span>
          {offset !== 0 && <div className="small">тар: {offset.toFixed(1)} {unit}</div>}
        </div>
      )}
      {on && raw !== null && unit !== 'г' && (
        <div className="small" role="status" aria-live="polite">
          Весы передают {unit}. Для записи фактической массы и кривой переключите единицы на граммы (г).
          Показания в других единицах не записываются как граммы.
        </div>
      )}
      {on && debug && (
        <>
          <div className="scaleRow" style={{ margin: '8px 0' }}>
            <button className="chip" onClick={() => downloadText(
              `scale-log-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.txt`,
              [`device: ${name}`, `driver: ${driver?.label ?? 'не выбран'}`, ...log].join('\n'), 'text/plain')}>
              ⬇️ Скачать лог
            </button>
          </div>
          <div className="rawLog">
            <div>драйвер: {driver?.label ?? 'не выбран'} · raw: {raw?.toFixed(1) ?? '—'} {unit} · net: {net?.toFixed(1) ?? '—'} {unit} · offset: {offset.toFixed(1)}</div>
            {log.length === 0 && '—'}
            {log.map((l, i) => <div key={i}>{l}</div>)}
          </div>
        </>
      )}
    </div>
  )
}
