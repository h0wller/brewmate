import { useEffect, useId, useRef, useState } from 'react'
import type { BrewLog } from '../types'
import { uid } from '../storage'
import { canUseJournalMutation, withJournalMutation } from '../journalMutation'
import { r2BluetoothSupported } from '../bt/difluidR2Connection'
import { appendBleMeasurement, appendManualMeasurement } from './appendManualMeasurement'
import { measurementFromR2 } from './bleMeasurement'
import { readExtractionHistory } from './history'
import { measurementFromDraft, emptyManualDraft } from './manualDraft'
import type { Instrument } from './manualDraft'
import { calculateCupExtraction, readExtractionMeasurement } from './measurement'
import type { ExtractionRecord } from './records'
import { useR2LabCapture } from './readonlyLab/useR2LabCapture'

const fields = [
  ['tds', 'TDS напитка, %'],
  ['dryDose', 'Фактическая доза, г (необязательно)'],
  ['beverageMass', 'Масса напитка без тары, г (необязательно)'],
] as const
const empty = { tds: '', dryDose: '', beverageMass: '' }
const format = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 })

export function ManualCupMeasurement({ cup, pendingDeletion }: { cup: BrewLog; pendingDeletion: boolean }) {
  const title = useId()
  const safeSaveAvailable = canUseJournalMutation()
  const [values, setValues] = useState(empty)
  const [instrument, setInstrument] = useState<Instrument>('other-refractometer')
  const [history, setHistory] = useState(() => readExtractionHistory(cup))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const attempt = useRef<ExtractionRecord | null>(null)
  const r2Attempt = useRef<ExtractionRecord | null>(null)
  const inflight = useRef<AbortController | null>(null)
  const r2Supported = r2BluetoothSupported()
  const r2 = useR2LabCapture(r2Supported)
  const r2State = r2.state
  const r2Result = r2State.kind === 'complete' ? r2State.result : undefined
  const canConnectR2 = r2State.kind === 'idle' || r2State.kind === 'failed' || r2State.kind === 'disconnected'
  const { id, createdAt, startedAt } = cup
  useEffect(() => {
    const refresh = () => setHistory(readExtractionHistory({ id, createdAt, startedAt }))
    window.addEventListener('storage', refresh)
    return () => {
      window.removeEventListener('storage', refresh)
      inflight.current?.abort()
    }
  }, [id, createdAt, startedAt])
  const change = () => { attempt.current = null; r2Attempt.current = null; setError(''); setNotice('') }
  const connectR2 = () => { r2Attempt.current = null; setError(''); setNotice(''); void r2.connect() }
  const armR2 = () => { r2Attempt.current = null; setError(''); setNotice(''); void r2.arm() }
  const resetR2 = () => { r2Attempt.current = null; setError(''); setNotice(''); r2.reset() }
  const save = async () => {
    if (!safeSaveAvailable || pendingDeletion || inflight.current) return
    const measurement = measurementFromDraft({
      ...emptyManualDraft(), instrument, readings: [{ tds: values.tds, temperature: '' }],
      dryDose: values.dryDose, beverageMass: values.beverageMass,
    }, Date.now())
    if (!measurement) {
      setError('Проверьте TDS и фактические массы. Можно использовать точку или запятую.')
      return
    }
    const record = attempt.current ?? {
      version: 1, id: uid(), logId: id, cupAnchor: { createdAt, startedAt }, measurement,
    }
    attempt.current = record
    const controller = new AbortController()
    inflight.current = controller
    setBusy(true); setError(''); setNotice('')
    try {
      await withJournalMutation(() => appendManualMeasurement(record), controller.signal)
      if (controller.signal.aborted) return
      attempt.current = null
      setHistory(readExtractionHistory(cup)); setValues(empty)
      setNotice('Замер сохранён на устройстве.')
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Замер не сохранён.')
    } finally {
      if (!controller.signal.aborted) setBusy(false)
      if (inflight.current === controller) inflight.current = null
    }
  }
  const attachR2 = async () => {
    if (!safeSaveAvailable || pendingDeletion || inflight.current || !r2Result || !r2.identity) return
    const measurement = measurementFromR2(r2Result, r2.identity, Date.now(), {
      dryDose: values.dryDose, beverageMass: values.beverageMass,
    })
    if (!measurement) {
      setError('Проверьте фактические массы: с ними расчёт EY невозможен. Можно использовать точку или запятую.')
      return
    }
    // A retry after a failed write reuses this record ID, so the same live
    // reading cannot be attached twice.
    const record = r2Attempt.current ?? {
      version: 1, id: uid(), logId: id, cupAnchor: { createdAt, startedAt }, measurement,
    }
    r2Attempt.current = record
    const controller = new AbortController()
    inflight.current = controller
    setBusy(true); setError(''); setNotice('')
    try {
      await withJournalMutation(() => appendBleMeasurement(record), controller.signal)
      if (controller.signal.aborted) return
      r2Attempt.current = null
      setHistory(readExtractionHistory(cup))
      setNotice('Замер с R2 сохранён на устройстве.')
      r2.reset()
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Замер не сохранён.')
    } finally {
      if (!controller.signal.aborted) setBusy(false)
      if (inflight.current === controller) inflight.current = null
    }
  }
  return <section aria-labelledby={title} className="card" style={{ display: 'block', marginBlock: 12 }}>
    <h2 id={title}>Экстракция</h2>
    <p id={title + '-help'} className="small">TDS вводится вручную или берётся с DiFluid R2 по Bluetooth. EY рассчитывается только по фактической дозе и массе напитка. Замер хранится на этом устройстве.</p>
    {!safeSaveAvailable && <p role="status">Этот браузер не поддерживает безопасное сохранение замеров. Уже сохранённые замеры можно посмотреть.</p>}
    {history.warning && <p role="status">{history.warning}</p>}
    <form aria-labelledby={title} aria-describedby={title + '-help'} onSubmit={event => { event.preventDefault(); void save() }}>
      <fieldset disabled={!safeSaveAvailable || busy || pendingDeletion || Boolean(history.warning)} style={{ border: 0, padding: 0, margin: 0, minInlineSize: 0 }}>
        <legend>Ручной замер</legend>
        <label style={{ display: 'block' }}>Рефрактометр
          <select className="select" name="instrument" style={{ display: 'block', width: '100%', minHeight: 44 }}
            value={instrument} onChange={event => { change(); setInstrument(event.currentTarget.value === 'difluid-r2' ? 'difluid-r2' : 'other-refractometer') }}>
            <option value="other-refractometer">Другой рефрактометр</option><option value="difluid-r2">DiFluid R2</option>
          </select>
        </label>
        {fields.map(([name, label]) => <label key={name} style={{ display: 'block' }}>{label}
          <input className="select" name={name} type="text" inputMode="decimal" required={name === 'tds'} maxLength={24}
            style={{ display: 'block', width: '100%', minHeight: 44, fontSize: '1rem' }} value={values[name]}
            onChange={event => { change(); const value = event.currentTarget.value; setValues(v => ({ ...v, [name]: value })) }} />
        </label>)}
        <button type="submit" className="btn secondary" style={{ minHeight: 44 }}>{busy ? 'Сохранение…' : 'Сохранить замер'}</button>
        <fieldset style={{ border: 0, padding: 0, margin: '12px 0 0', minInlineSize: 0 }}>
          <legend style={{ padding: 0, fontWeight: 600 }}>DiFluid R2 по Bluetooth</legend>
          {!r2Supported ? <p className="small">Bluetooth недоступен в этом браузере. Введите показание прибора вручную.</p> : <>
            <p className="small">Доза и масса напитка из полей выше прикрепляются к замеру, если заполнены. Показание прибора сохраняется только кнопкой «Прикрепить замер к этой чашке».</p>
            {canConnectR2 && <button type="button" className="btn secondary" style={{ minHeight: 44 }} onClick={connectR2}>Подключить R2</button>}
            {r2.error && <p role="status">{r2.error}</p>}
            {r2State.kind === 'connecting' && <p role="status">Подключение к R2…</p>}
            {r2.identity && <p className="small">Источник: DiFluid R2 · {r2.identity.model} · {r2.identity.firmware}</p>}
            {r2State.kind === 'ready' && <button type="button" className="btn secondary" style={{ minHeight: 44 }} onClick={armR2}>Принять измерение с R2</button>}
            {r2State.kind === 'arming' && <p role="status">Подготовка к измерению…</p>}
            {r2State.kind === 'waiting' && <p role="status">Нажмите кнопку измерения на R2.</p>}
            {r2State.kind === 'measuring' && <p role="status">Измерение…</p>}
            {r2State.kind === 'failed' && <p role="status">Измерение не завершилось. Подключите прибор заново.</p>}
            {r2State.kind === 'disconnected' && <p role="status">Соединение потеряно. Показания сброшены.</p>}
            {r2Result && <>
              <p role="status">TDS напитка: {format.format(r2Result.tdsPercent)}%{r2Result.mode === 'average' ? ' (среднее прибора)' : ''}</p>
              <button type="button" className="btn secondary" style={{ minHeight: 44 }} onClick={() => void attachR2()}>Прикрепить замер к этой чашке</button>
              <button type="button" className="btn secondary" style={{ minHeight: 44 }} onClick={resetR2}>Отключить R2</button>
            </>}
          </>}
        </fieldset>
      </fieldset>
    </form>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {history.records.length > 0 && <ul aria-label="Сохранённые замеры">
      {history.records.map((r, i) => {
        const measurement = readExtractionMeasurement(r.measurement)
        if (!measurement) return <li key={r.id}>Замер {i + 1}: формат не поддерживается, запись сохранена.</li>
        const reading = measurement.readings[measurement.selectedReadingIndex]
        const yieldPercent = calculateCupExtraction(measurement)?.yieldPercent
        const source = reading.source === 'ble' ? 'DiFluid R2, Bluetooth' : 'вручную'
        return <li key={r.id}>Замер {i + 1}: TDS {format.format(reading.tdsPercent)}% ({source}); {yieldPercent === undefined ? 'EY не рассчитано' : 'расчётный EY ' + format.format(yieldPercent) + '%'}</li>
      })}
    </ul>}
  </section>
}
