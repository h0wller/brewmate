import { useEffect, useRef, useState } from 'react'
import { btSupported, connectScale, hex, ScaleNotSelected } from './bt/bt'
import type { ScaleHandle } from './bt/bt'
import { DRIVERS, pickDriver } from './bt/drivers'
import { normalizeScaleReading, toWeightSampleReading } from './bt/driver'
import type { ScaleDriver, ScaleReading } from './bt/driver'
import type { WeightSampleReading } from './types'
import { downloadText } from './download'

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
export function ScaleChip({ onWeight }: { onWeight?: (reading: WeightSampleReading | null) => void }) {
  const [on, setOn] = useState(false)
  const [name, setName] = useState('')
  const [driver, setDriver] = useState<ScaleDriver>(DRIVERS[0])
  const [raw, setRawG] = useState<number | null>(null)
  const [unit, setUnit] = useState('г')
  const [stable, setStable] = useState(false)
  const [offset, setOffset] = useState(0)
  const offsetRef = useRef(0)
  const unitRef = useRef('г')
  const latestReading = useRef<{
    reading: ScaleReading
    driver: ScaleDriver
    receivedAtMs: number
  } | null>(null)
  const [debug, setDebug] = useState(false)
  const [log, setLog] = useState<string[]>([])
  const [cmdHex, setCmdHex] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [selectionStatus, setSelectionStatus] = useState('')
  const handle = useRef<ScaleHandle | null>(null)
  const handshakeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cbRef = useRef(onWeight)
  useEffect(() => { cbRef.current = onWeight }, [onWeight])

  /* уходим с экрана таймера — отпускаем весы и гасим отложенный handshake */
  useEffect(() => () => {
    if (handshakeTimer.current) clearTimeout(handshakeTimer.current)
    handle.current?.disconnect()
    handle.current = null
  }, [])

  const push = (line: string) => setLog(r => [...r.slice(-400), `${new Date().toISOString().slice(11, 23)} ${line}`])

  const send = async (bytes: number[], label: string) => {
    if (!handle.current?.write) return
    try {
      await handle.current.write(new Uint8Array(bytes))
      push(`→ ${label}: ${bytes.map(x => x.toString(16).padStart(2, '0')).join(' ')}`)
    } catch (e) {
      push(`✖ ${label}: ${(e as Error).message}`)
    }
  }

  const handshake = (d: ScaleDriver) => {
    const bytes = d.handshake?.()
    if (!bytes) return
    if (handshakeTimer.current) clearTimeout(handshakeTimer.current)
    handshakeTimer.current = setTimeout(() => send(bytes, 'handshake'), 600)
  }

  const connect = async () => {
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
    let drv: ScaleDriver = DRIVERS[0]
    try {
      const h = await connectScale(
        (uuid, bytes) => {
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
            // Evidence is created only for an accepted, explicitly gram-based reading.
            cbRef.current?.(
              toWeightSampleReading(p, drv, normalized.siteTareOffset, receivedAtMs),
            )
          }
          push(`${short} | ${hex(bytes)}`)
        },
        line => push(line),
        deviceName => { drv = pickDriver(deviceName); setDriver(drv); handshake(drv) },
        () => {
          latestReading.current = null
          setRawG(null)
          setStable(false)
          cbRef.current?.(null)
        },
      )
      handle.current = h
      setName(h.name)
      setOn(true)
    } catch (e) {
      if (e instanceof ScaleNotSelected) {
        setSelectionStatus('Весы не выбраны. Повторите подключение или продолжайте без весов.')
      } else {
        setError(e instanceof Error && e.message ? e.message : 'Не удалось подключить весы.')
      }
    }
  }

  const disconnect = () => {
    setError(null)
    if (handshakeTimer.current) clearTimeout(handshakeTimer.current)
    handle.current?.disconnect(); handle.current = null
    setOn(false); setRawG(null); offsetRef.current = 0; unitRef.current = 'г'
    latestReading.current = null
    setOffset(0); setLog([])
    cbRef.current?.(null)
  }

  const net = raw === null ? null : raw - offset

  const setSiteTare = (value: number) => {
    offsetRef.current = value
    setOffset(value)
    const latest = latestReading.current
    if (latest) {
      cbRef.current?.(
        toWeightSampleReading(latest.reading, latest.driver, value, latest.receivedAtMs),
      )
    }
  }

  const sendManual = () => {
    const bytes = cmdHex.trim().split(/[\s,]+/).filter(Boolean)
      .map(s => parseInt(s, 16)).filter(n => !isNaN(n) && n <= 255)
    if (bytes.length) send(bytes, 'manual')
  }

  if (!on && !btSupported()) return (
    <div className="scaleBox">
      <p className="small">Bluetooth-весы недоступны в этом браузере. Таймер можно использовать без них.</p>
      {appleMobile() && <ScaleBluetoothHelp />}
    </div>
  )

  const tare = driver.tare
  const setUnitCmd = driver.setUnit

  return (
    <div className="scaleBox">
      <div className="scaleRow">
        <button className={'chip' + (on ? ' on' : '')}
          onClick={() => (on ? disconnect() : connect())}>
          {on ? `⚖️ ${name}` : '⚖️ Подключить весы'}
        </button>
        {on && (
          <>
            {tare && <button className="chip" onClick={() => send(tare(), 'tare (весы)')}>Tare (весы)</button>}
            <button className="chip" onClick={() => setSiteTare(raw ?? 0)}>Tare (сайт)</button>
            {setUnitCmd && (
              <>
                <button className="chip" onClick={() => send(setUnitCmd('g'), 'unit')}>г</button>
                <button className="chip" onClick={() => send(setUnitCmd('ml'), 'unit')}>мл</button>
              </>
            )}
            <button className="chip" onClick={() => setDebug(d => !d)}>
              {debug ? 'скрыть лог' : 'лог'}
            </button>
          </>
        )}
      </div>
      <div className="small" role="status">{selectionStatus}</div>
      {error && <div className="small" style={{ color: '#ff6961', margin: '4px 0' }}>{error}</div>}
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
          <div className="scaleRow" style={{ marginTop: 8 }}>
            <input value={cmdHex} onChange={e => setCmdHex(e.target.value)}
              placeholder="hex" style={{ flex: 1 }} />
            <button className="chip" onClick={sendManual}>Отпр.</button>
          </div>
          <div className="scaleRow" style={{ margin: '8px 0' }}>
            <button className="chip" onClick={() => downloadText(
              `scale-log-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.txt`,
              [`device: ${name}`, `driver: ${driver.label}`, ...log].join('\n'), 'text/plain')}>
              ⬇️ Скачать лог
            </button>
          </div>
          <div className="rawLog">
            <div>драйвер: {driver.label} · raw: {raw?.toFixed(1) ?? '—'} {unit} · net: {net?.toFixed(1) ?? '—'} {unit} · offset: {offset.toFixed(1)}</div>
            {log.length === 0 && '—'}
            {log.map((l, i) => <div key={i}>{l}</div>)}
          </div>
        </>
      )}
    </div>
  )
}
