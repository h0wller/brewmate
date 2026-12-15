import { useEffect, useId, useRef, useState } from 'react'
import type { BrewLog } from '../types'
import { uid } from '../storage'
import { canUseJournalMutation, withJournalMutation } from '../journalMutation'
import { appendManualMeasurement } from './appendManualMeasurement'
import { readExtractionHistory } from './history'
import { measurementFromDraft, emptyManualDraft } from './manualDraft'
import type { Instrument } from './manualDraft'
import { calculateCupExtraction, readExtractionMeasurement } from './measurement'
import type { ExtractionRecord } from './records'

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
  const inflight = useRef<AbortController | null>(null)
  const { id, createdAt, startedAt } = cup
  useEffect(() => {
    const refresh = () => setHistory(readExtractionHistory({ id, createdAt, startedAt }))
    window.addEventListener('storage', refresh)
    return () => {
      window.removeEventListener('storage', refresh)
      inflight.current?.abort()
    }
  }, [id, createdAt, startedAt])
  const change = () => { attempt.current = null; setError(''); setNotice('') }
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
  return <section aria-labelledby={title} className="card" style={{ display: 'block', marginBlock: 12 }}>
    <h2 id={title}>Экстракция</h2>
    <p id={title + '-help'} className="small">TDS переписывается с прибора. EY рассчитывается только по фактической дозе и массе напитка. Замер хранится на этом устройстве.</p>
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
      </fieldset>
    </form>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {history.records.length > 0 && <ul aria-label="Сохранённые замеры">
      {history.records.map((r, i) => {
        const measurement = readExtractionMeasurement(r.measurement)
        if (!measurement) return <li key={r.id}>Замер {i + 1}: формат не поддерживается, запись сохранена.</li>
        const tds = measurement.readings[measurement.selectedReadingIndex].tdsPercent
        const yieldPercent = calculateCupExtraction(measurement)?.yieldPercent
        return <li key={r.id}>Замер {i + 1}: TDS {format.format(tds)}%; {yieldPercent === undefined ? 'EY нет данных' : 'расчётный EY ' + format.format(yieldPercent) + '%'}</li>
      })}
    </ul>}
  </section>
}
