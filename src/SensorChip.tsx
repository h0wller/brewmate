import { useEffect, useRef, useState } from 'react'
import { connectScale, type ScaleHandle } from './bt/bt'
import { sensors } from './bt/sensors'

export function SensorChip() {
  const [index, setIndex] = useState(0)
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState('')
  const [message, setMessage] = useState('')
  const [value, setValue] = useState<number | null>(null)
  const handle = useRef<ScaleHandle | null>(null)
  const session = useRef(0)
  const sensor = sensors[index]

  useEffect(() => () => {
    session.current++
    handle.current?.disconnect()
  }, [])

  async function toggle() {
    const id = ++session.current
    setMessage('')
    setValue(null)
    if (handle.current) {
      handle.current.disconnect()
      handle.current = null
      setName('')
      return
    }
    setBusy(true)
    try {
      const connection = await connectScale(
        (_, b) => {
          setValue(sensor.decode(new DataView(b.buffer, b.byteOffset, b.byteLength)))
          setMessage('')
        },
        line => {
          if (!line.startsWith('device:')) setMessage(line)
          setValue(null)
        },
        () => setMessage(''),
        () => setValue(null),
        () => [sensor.profile],
      )
      if (session.current !== id) return connection.disconnect()
      handle.current = connection
      setName(connection.name)
    } catch (error) {
      setValue(null)
      if ((error as Error).name !== 'NotFoundError') setMessage((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return <details className="brew-sensor">
    <summary>Датчик давления или температуры
      {name && <strong> · {value === null ? '…' : value.toFixed(2) + ' ' + sensor.unit}</strong>}
    </summary>
    <div className="scaleRow">
      <select className="chip" aria-label="Тип датчика" disabled={busy || !!name}
        value={index} onChange={e => { setIndex(Number(e.target.value)); setMessage('') }}>
        {sensors.map((s, i) => <option key={s.label} value={i}>{s.label}</option>)}
      </select>
      <button className="chip" disabled={busy} onClick={toggle}>
        {busy ? 'Подключение…' : name ? 'Отключить ' + name : 'Подключить датчик'}
      </button>
    </div>
    <div className="small" role="status">
      {message || (name && value === null ? 'Ожидаем данные…' : 'Показания видны только в таймере.')}
    </div>
  </details>
}
