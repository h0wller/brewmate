import { useEffect, useRef, useState } from 'react'
import { btSupported, connectScale, hex } from './bt/bt'
import type { ScaleHandle } from './bt/bt'
import { DRIVERS, pickDriver } from './bt/drivers'
import { normalizeScaleReading, toWeightSampleReading } from './bt/driver'
import type { ScaleDriver, ScaleReading } from './bt/driver'
import type { WeightSampleReading } from './types'
import { downloadText } from './download'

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
  const handle = useRef<ScaleHandle | null>(null)
  const handshakeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [selection, select] = useState('auto')
  const [busy, setBusy] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const gramsConfirmed = useRef(false)
  const session = useRef(0)
  const setupId = useRef(0)
  const stopSetup = () => {
    setupId.current++
    if (handshakeTimer.current) clearTimeout(handshakeTimer.current)
  }
  const cbRef = useRef(onWeight)
  useEffect(() => { cbRef.current = onWeight }, [onWeight])

  /* уходим с экрана таймера — отпускаем весы и гасим отложенный handshake */
  useEffect(() => () => {
    session.current++
    stopSetup()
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
      setError(`Ошибка команды ${label}. Проверьте подключение.`)
      push(`✖ ${label}: ${(e as Error).message}`)
    }
  }

  const handshake = (d: ScaleDriver) => {
    stopSetup()
    const id = setupId.current
    const commands = [d.handshake?.(), d.configure]
    const next = async () => {
      const bytes = commands.shift()
      if (bytes) await send(bytes, 'handshake')
      if (id !== setupId.current) return
      if (commands.length) handshakeTimer.current = setTimeout(next, 400)
      else if (d.heartbeat) {
        commands.push(d.heartbeat)
        handshakeTimer.current = setTimeout(next, 2000)
      }
    }
    if (d.handshake) handshakeTimer.current = setTimeout(next, 600)
  }

  const connect = async () => {
    setError(null)
    unitRef.current = 'г'
    offsetRef.current = 0
    latestReading.current = null
    setOffset(0)
    if (!btSupported()) {
      setError('Web Bluetooth недоступен в этом браузере/окружении.')
      return
    }
    setBusy(true)
    const id = ++session.current
    const resolve = (name: string) => selection === 'auto' ? pickDriver(name)
      : DRIVERS.find(d => d.id === selection) ?? DRIVERS[0]
    let drv = DRIVERS[0]
    try {
      const h = await connectScale(
        (uuid, bytes) => {
          if (session.current !== id) return
          const short = uuid.length === 4 ? uuid : uuid.replace(/-/g, '').slice(4, 8)
          const p = drv.parse(short, bytes)
          if (p && (!drv.confirmGrams || gramsConfirmed.current)) {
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
        line => {
          push(line)
          if (line.startsWith('✖') || line.startsWith('⚠')) setError(line)
        },
        deviceName => {
          if (session.current !== id) return
          drv = resolve(deviceName)
          setDriver(drv)
          setError(null)
          handshake(drv)
        },
        () => {
          if (session.current !== id) return
          stopSetup()
          gramsConfirmed.current = false
          setConfirmed(false)
          latestReading.current = null
          setRawG(null)
          setStable(false)
          cbRef.current?.(null)
        },
        deviceName => {
          drv = resolve(deviceName)
          return drv.profiles
        },
      )
      if (id !== session.current) return h.disconnect()
      handle.current = h
      setName(h.name)
      setOn(true)
    } catch (e) {
      if (id !== session.current) return
      latestReading.current = null
      setRawG(null)
      cbRef.current?.(null)
      if ((e as Error).name !== 'NotFoundError') setError((e as Error).message)
    } finally {
      if (id === session.current) setBusy(false)
    }
  }

  const disconnect = () => {
    setError(null)
    session.current++
    stopSetup()
    handle.current?.disconnect(); handle.current = null
    gramsConfirmed.current = false
    setConfirmed(false)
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

  const tare = driver.tare
  const setUnitCmd = driver.setUnit

  return (
    <div className="scaleBox">
      <div className="scaleRow">
        {!on && <select className="chip" aria-label="Профиль весов" disabled={busy}
          value={selection} onChange={e => { select(e.target.value); setError(null) }}>
          {DRIVERS.map(d => <option key={d.id} value={d.id}>{d.label}</option>)}
        </select>}
        <button disabled={busy} className={'chip' + (on ? ' on' : '')}
          onClick={() => (on ? disconnect() : connect())}>
          {on ? `⚖️ ${name}` : busy ? 'Подключение…' : '⚖️ Подключить весы'}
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
      {on && !error && driver.confirmGrams && !confirmed && <div className="small">
        Переключите весы на граммы и оставьте этот режим до отключения.
        <button className="chip" onClick={() => { gramsConfirmed.current = true; setConfirmed(true) }}>
          На весах выбраны граммы
        </button>
      </div>}
      {on && !error && (!driver.confirmGrams || confirmed) && raw === null &&
        <div className="small" role="status">{driver.label} · Ожидаем показания весов…</div>}
      {error && <div role="alert" className="small"  style={{ color: '#ff6961', margin: '4px 0' }}>{error}</div>}
      {on && net !== null && (
        <div className="scaleWeight">
          <span className="val">{net.toFixed(1)}</span>
          <span className="unit"> {unit}</span>
          <span className={'stab' + (stable ? ' ok' : '')}>{driver.reportsStability ? stable ? 'стабильно' : '…' : driver.label}</span>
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
