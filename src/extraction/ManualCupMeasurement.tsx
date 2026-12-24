import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { BrewLog } from '../types'
import { uid } from '../storage'
import { canUseJournalMutation, withJournalMutation } from '../journalMutation'
import { r2BluetoothSupported } from '../bt/difluidR2Connection'
import { appendBleMeasurement, appendManualMeasurement } from './appendManualMeasurement'
import { measurementFromR2 } from './bleMeasurement'
import { notifyExtractionHistoryChanged, readExtractionHistory } from './history'
import { measurementFromDraft, emptyManualDraft } from './manualDraft'
import type { Instrument } from './manualDraft'
import { calculateCupExtraction, readExtractionMeasurement } from './measurement'
import type { ExtractionRecord } from './records'
import { setMeasurementDraftActive } from './measurementDraftActivity'
import { useR2LabCapture } from './readonlyLab/useR2LabCapture'
import { formatMeasurementNumber } from './measurementFormat'

const fields = [
  ['dryDose', 'Фактическая доза, г (необязательно)'],
  ['beverageMass', 'Масса напитка без тары, г (необязательно)'],
] as const
const empty = { tds: '', beverageMass: '' }

export function ManualCupMeasurement({ cup, pendingDeletion, onSaved }: {
  cup: BrewLog; pendingDeletion: boolean; onSaved?: () => void
}) {
  const title = useId()
  const safeSaveAvailable = canUseJournalMutation()
  const suggestedDose = Number.isFinite(cup.doseG) && cup.doseG > 0 ? String(cup.doseG) : ''
  const [values, setValues] = useState(empty)
  // null means the visible value still comes from the saved brew plan.
  const [doseOverride, setDoseOverride] = useState<string | null>(null)
  const [doseConfirmedFor, setDoseConfirmedFor] = useState('')
  const visibleDose = doseOverride ?? suggestedDose
  const doseConfirmed = suggestedDose !== '' && doseConfirmedFor === suggestedDose
  const dryDose = doseOverride ?? (doseConfirmed ? suggestedDose : '')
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
  const draftOwner = useRef({})
  const draftActive = busy || Boolean(values.tds || values.beverageMass || doseOverride !== null)
  useLayoutEffect(() => {
    const owner = draftOwner.current
    setMeasurementDraftActive(owner, draftActive)
    return () => setMeasurementDraftActive(owner, false)
  }, [draftActive])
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
  const connectR2 = (discovery: Parameters<typeof r2.connect>[0]) => {
    r2Attempt.current = null
    setError('')
    setNotice('')
    void r2.connect(discovery)
  }
  const armR2 = () => { r2Attempt.current = null; setError(''); setNotice(''); void r2.arm() }
  const resetR2 = () => { r2Attempt.current = null; setError(''); setNotice(''); r2.reset() }
  const save = async () => {
    if (!safeSaveAvailable || pendingDeletion || inflight.current) return
    const measurement = measurementFromDraft({
      ...emptyManualDraft(), instrument, readings: [{ tds: values.tds, temperature: '' }],
      dryDose, beverageMass: values.beverageMass,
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
      setHistory(readExtractionHistory(cup)); setValues(empty); setDoseOverride(null); setDoseConfirmedFor('')
      notifyExtractionHistoryChanged()
      setNotice('Замер сохранён на устройстве.')
      onSaved?.()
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
      dryDose, beverageMass: values.beverageMass,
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
      setHistory(readExtractionHistory(cup)); setValues(empty); setDoseOverride(null); setDoseConfirmedFor('')
      notifyExtractionHistoryChanged()
      setNotice('Замер с R2 сохранён на устройстве.')
      onSaved?.()
      r2.reset()
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Замер не сохранён.')
    } finally {
      if (!controller.signal.aborted) setBusy(false)
      if (inflight.current === controller) inflight.current = null
    }
  }
  return <section aria-labelledby={title} className="extraction-entry log-view-section">
    <h2 id={title}>Экстракция</h2>
    <p id={title + '-help'} className="small">Сохраните TDS или добавьте фактическую дозу и массу напитка для расчёта EY собранного напитка.</p>
    {!safeSaveAvailable && <p role="status">Этот браузер не поддерживает безопасное сохранение замеров. Уже сохранённые замеры можно посмотреть.</p>}
    {history.warning && <p role="status">{history.warning}</p>}
    <form aria-labelledby={title} aria-describedby={title + '-help'} onSubmit={event => { event.preventDefault(); void save() }}>
      <fieldset disabled={!safeSaveAvailable || busy || pendingDeletion || Boolean(history.warning)} style={{ border: 0, padding: 0, margin: 0, minInlineSize: 0 }}>
        <legend className="extraction-legend">Ручной замер</legend>
        <div className="extraction-fields">
          <label>TDS напитка, %
            <input className="select" name="tds" type="text" inputMode="decimal" required maxLength={24}
              value={values.tds} onChange={event => {
                change()
                const tds = event.currentTarget.value
                setValues(v => ({ ...v, tds }))
              }} />
          </label>
          <label>Рефрактометр
            <select className="select" name="instrument"
              value={instrument} onChange={event => { change(); setInstrument(event.currentTarget.value === 'difluid-r2' ? 'difluid-r2' : 'other-refractometer') }}>
              <option value="other-refractometer">Другой</option><option value="difluid-r2">DiFluid R2</option>
            </select>
          </label>
        </div>
        <details className="extraction-masses">
          <summary>Рассчитать EY{visibleDose && Number.isFinite(Number(visibleDose.replace(',', '.'))) && ` · ${doseOverride === null && !doseConfirmed ? 'доза по плану' : 'фактическая доза'} ${visibleDose.replace('.', ',')} г`}</summary>
          <div className="extraction-fields">
            {fields.map(([name, label]) => <div key={name}>
              <label>{label}
                <input className="select" name={name} type="text" inputMode="decimal" maxLength={24}
                  aria-describedby={name === 'dryDose' && suggestedDose && doseOverride === null ? title + '-dose' : undefined}
                  value={name === 'dryDose' ? visibleDose : values[name]}
                  onChange={event => {
                    change()
                    const value = event.currentTarget.value
                    if (name === 'dryDose') { setDoseOverride(value); setDoseConfirmedFor('') }
                    else setValues(v => ({ ...v, [name]: value }))
                  }} />
              </label>
              {name === 'dryDose' && suggestedDose && doseOverride === null &&
                <p className="small" id={title + '-dose'}>Доза по плану, не измеренная. Исправьте или подтвердите фактическую дозу.</p>}
            </div>)}
          </div>
          {suggestedDose && doseOverride === null && values.beverageMass.trim() && <label
            style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 44 }}>
            <input type="checkbox" checked={doseConfirmed} onChange={event => {
              change()
              setDoseConfirmedFor(event.currentTarget.checked ? suggestedDose : '')
            }} />
            Я использовал {suggestedDose.replace('.', ',')} г кофе
          </label>}
        </details>
        <button type="submit" className="btn secondary" style={{ minHeight: 44 }}>{busy ? 'Сохранение…' : 'Сохранить замер'}</button>
        <details className="extraction-r2">
          <summary>DiFluid R2 по Bluetooth</summary>
          <fieldset style={{ border: 0, padding: 0, margin: 0, minInlineSize: 0 }} aria-label="Замер с DiFluid R2">
            {!r2Supported ? <p className="small">Здесь Bluetooth недоступен. Введите TDS вручную. На iPhone для подключения можно открыть BrewMate в Bluefy.</p> : <>
              <p className="small">Используются те же поля дозы и веса напитка.</p>
              {canConnectR2 && <>
                <button type="button" className="btn secondary" style={{ minHeight: 44 }}
                  onClick={() => connectR2('standard')}>Подключить R2</button>
                <button type="button" className="btn secondary" style={{ minHeight: 44 }}
                  onClick={() => connectR2('service-filter')}>Подключить R2 через Bluefy</button>
              </>}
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
                <p role="status">TDS напитка: {formatMeasurementNumber(r2Result.tdsPercent)}%{r2Result.mode === 'average' ? ' (среднее прибора)' : ''}</p>
                <button type="button" className="btn secondary" style={{ minHeight: 44 }} onClick={() => void attachR2()}>Прикрепить замер к этой чашке</button>
                <button type="button" className="btn secondary" style={{ minHeight: 44 }} onClick={resetR2}>Отключить R2</button>
              </>}
            </>}
          </fieldset>
        </details>
      </fieldset>
    </form>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {history.records.length > 0 && <ul className="extraction-history" aria-label="Сохранённые замеры">
      {history.records.map((r, i) => {
        const measurement = readExtractionMeasurement(r.measurement)
        if (!measurement) return <li key={r.id}>Замер {i + 1}: формат не поддерживается, запись сохранена.</li>
        const reading = measurement.readings[measurement.selectedReadingIndex]
        const yieldPercent = calculateCupExtraction(measurement)?.yieldPercent
        const source = reading.source === 'ble' ? 'DiFluid R2, Bluetooth' : 'вручную'
        return <li key={r.id}>Замер {i + 1}: TDS {formatMeasurementNumber(reading.tdsPercent)}% ({source}); {yieldPercent === undefined ? 'EY не рассчитано' : 'расчётный EY ' + formatMeasurementNumber(yieldPercent) + '%'}</li>
      })}
    </ul>}
  </section>
}
