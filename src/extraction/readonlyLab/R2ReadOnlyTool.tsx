import { useId, useState } from 'react'
import { r2BluetoothSupported } from '../../bt/difluidR2Connection'
import type { R2Sample } from '../../bt/difluidR2Session'
import { useR2LabCapture } from './useR2LabCapture'

const format = (n: number) => String(n).replace('.', ',')
const temperature = (sample: R2Sample) => sample.sampleTemperature.value.toFixed(1).replace('.', ',') + ' °' + sample.sampleTemperature.unit
const ri = (sample: R2Sample) => sample.refractiveIndex.toFixed(5).replace('.', ',')

const BLUEFY_LAB = 'https://brewmate-ashen.vercel.app/#/lab'

function BluefyHelp() {
  const title = useId()
  const [copyStatus, setCopyStatus] = useState('')
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(BLUEFY_LAB)
      setCopyStatus('Адрес скопирован.')
    } catch {
      setCopyStatus('Не удалось скопировать. Выделите адрес и скопируйте вручную.')
    }
  }

  return (
    <section aria-labelledby={title} style={{ overflowWrap: 'anywhere' }}>
      <p>Bluetooth недоступен в этом браузере.</p>
      <h3 id={title}>R2 на iPhone или iPad</h3>
      <p>Откройте Bluefy. Если его нет: <a href="https://apps.apple.com/app/bluefy-web-ble-browser/id1492822055">Bluefy в App Store</a>.</p>
      <p>Вставьте адрес ниже в Bluefy, откройте «DiFluid R2: живые показания» и нажмите «Подключить R2 через Bluefy».</p>
      <p><code>{BLUEFY_LAB}</code></p>
      <button type="button" className="btn secondary" style={{ minHeight: 44 }} onClick={() => void copyLink()}>Скопировать адрес BrewMate</button>
      <p className="small" role="status">{copyStatus}</p>
    </section>
  )
}

function LiveReadings() {
  const supported = r2BluetoothSupported()
  const capture = useR2LabCapture(supported)
  if (!supported) return <BluefyHelp />
  const state = capture.state
  const canConnect = state.kind === 'idle' || state.kind === 'failed' || state.kind === 'disconnected'
  const result = state.kind === 'complete' ? state.result : undefined
  return (
    <div>
      <p className="small">Экспериментальный просмотр. Показания не сохраняются и не привязываются к чашке.</p>
      {canConnect && <>
        <button type="button" className="btn secondary" onClick={() => void capture.connect()}>Подключить R2</button>
        <button type="button" className="btn secondary" onClick={() => void capture.connect('service-filter')}>Подключить R2 через Bluefy</button>
      </>}
      {capture.error && <p role="status">{capture.error}</p>}
      {state.kind === 'connecting' && <p role="status">Подключение к R2…</p>}
      {capture.identity && <p className="small">{capture.identity.model} · {capture.identity.firmware}</p>}
      {state.kind === 'ready' && (
        <button type="button" className="btn secondary" onClick={() => void capture.arm()}>Принять измерение с R2</button>
      )}
      {state.kind === 'arming' && <p role="status">Подготовка к измерению…</p>}
      {state.kind === 'waiting' && <p role="status">Нажмите кнопку измерения на R2.</p>}
      {state.kind === 'measuring' && <p role="status">Измерение…</p>}
      {state.kind === 'failed' && <p role="status">Измерение не завершилось. Подключите прибор заново.</p>}
      {state.kind === 'disconnected' && <p role="status">Соединение потеряно. Показания сброшены.</p>}
      {result && <div role="group" aria-label="Показания образца R2">
        {result.mode === 'single' && result.samples[0] ? <>
          <div>TDS напитка: {format(result.tdsPercent)}%</div>
          <div>Температура образца: {temperature(result.samples[0])}</div>
          <div>Показатель преломления (RI): {ri(result.samples[0])}</div>
        </> : <>
          <div>Среднее TDS прибора: {format(result.tdsPercent)}%</div>
          <div>Отдельные раунды (температура и RI не усредняются):</div>
          <ul>{result.samples.map((sample, index) => (
            <li key={index}>Раунд {index + 1}: {format(sample.tdsPercent)}% · {temperature(sample)} · RI {ri(sample)}</li>
          ))}</ul>
        </>}
      </div>}
      {!canConnect && <button type="button" className="btn secondary" onClick={capture.reset}>Отключить R2</button>}
    </div>
  )
}

export function R2ReadOnlyTool() {
  const [open, setOpen] = useState(false)
  return (
    <details className="card" style={{ display: 'block' }} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary style={{ minHeight: 44, paddingBlock: 10 }}>DiFluid R2: живые показания</summary>
      {open && <LiveReadings />}
    </details>
  )
}
