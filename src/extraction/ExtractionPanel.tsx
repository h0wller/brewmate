import { useEffect, useId, useRef, useState } from 'react'
import type { BrewLog } from '../types'
import { appendExtractionRecord, EXTRACTION_RECORDS_KEY, readStoredDeleted, readStoredExtractionSnapshot, readStoredLogs, uid } from '../storage'
import { calculateCupExtraction, readExtractionMeasurement } from './measurement'
import { matchesExtractionCup } from './records'
import type { ExtractionRecord } from './records'
import { emptyManualDraft, measurementFromDraft } from './manualDraft'
import type { Instrument, ReadingDraft } from './manualDraft'

type Cup = Pick<BrewLog, 'id' | 'createdAt' | 'startedAt'>
type History = { records: ExtractionRecord[]; warning?: string }
const forCup = (records: ExtractionRecord[], cup: Cup) => records.filter(record => record.logId === cup.id)
const numberText = (value: number) => String(value).replace('.', ',')
const percent = (value: number) => numberText(value) + '%'
const yieldText = (value: number) => value < 0.005 ? '<0,01%' : value.toFixed(2).replace('.', ',') + '%'
const instrumentName = (instrument: Instrument) => instrument === 'difluid-r2' ? 'DiFluid R2' : 'Другой рефрактометр'

/** Strict read: an incompatible collection is not an empty history.
 * A stale displayed cup cannot borrow readings from a different stored cup.
 * Staged recovery-only records stay hidden until the parent is witnessed.
 */
function readHistory(cup: Cup): History {
  try {
    const matches = readStoredLogs().filter(log => log.id === cup.id)
    const current = matches[0]
    const deleted = readStoredDeleted()
    if (matches.length !== 1 || !Number.isFinite(current.createdAt) ||
        !Number.isFinite(current.startedAt) || !matchesExtractionCup(cup, current) ||
        (current.updatedAt !== undefined && !Number.isFinite(current.updatedAt)) ||
        (Object.hasOwn(deleted, current.id) && deleted[current.id] >= (current.updatedAt ?? 0))) {
      return { records: [], warning: 'Сохранённая чашка изменилась или удалена. Обновите журнал.' }
    }
    const snapshot = readStoredExtractionSnapshot()
    return { records: forCup(snapshot.records ?? [], cup).filter(record =>
      !snapshot.staged.has(record.id) || matchesExtractionCup(snapshot.staged.get(record.id), current)) }
  } catch {
    return { records: [], warning: 'Не удалось прочитать сохранённые измерения. Проверьте хранилище и скачайте копию данных в настройках.' }
  }
}

function Results({ measurement }: { measurement: ReturnType<typeof readExtractionMeasurement> }) {
  if (!measurement) return null
  const result = calculateCupExtraction(measurement)
  return <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12, marginTop: 12 }}>
    <div><div className="small" style={{ margin: 0 }}>TDS · показание</div><strong style={{ fontSize: 22 }}>{percent(measurement.readings[measurement.selectedReadingIndex].tdsPercent)}</strong></div>
    <div><div className="small" style={{ margin: 0 }}>EY · расчёт</div><strong style={{ fontSize: 22 }}>{result ? yieldText(result.yieldPercent) : '—'}</strong></div>
  </div>
}

export function ExtractionPanel({ cup, pendingDeletion = false }: { cup: Cup; pendingDeletion?: boolean }) {
  const titleId = useId()
  const radioName = useId()
  const [draft, setDraft] = useState(emptyManualDraft)
  const [history, setHistory] = useState<History>(() => readHistory(cup))
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [pending, setPending] = useState<ExtractionRecord | null>(null)
  const attempt = useRef<ExtractionRecord | null>(null)
  const cupId = cup.id, createdAt = cup.createdAt, startedAt = cup.startedAt

  useEffect(() => {
    const refresh = () => setHistory(readHistory({ id: cupId, createdAt, startedAt }))
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || [EXTRACTION_RECORDS_KEY, 'brewmate.logs.v1', 'brewmate.deleted.v1'].includes(event.key)) refresh()
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [cupId, createdAt, startedAt])

  const blocked = pendingDeletion || !!history.warning
  const candidate = measurementFromDraft(draft, 0)
  const changeReading = (index: number, patch: Partial<ReadingDraft>) => {
    setDraft(old => ({ ...old, readings: old.readings.map((row, i) => i === index ? { ...row, ...patch } : row) }))
  }
  const save = () => {
    if (blocked) return
    let record = attempt.current
    if (!record) {
      const measurement = measurementFromDraft(draft, Date.now())
      if (!measurement) return
      record = { version: 1, id: uid(), logId: cup.id, measurement }
      attempt.current = record
      setPending(record)
    }
    setError('')
    setNotice('')
    const result = appendExtractionRecord(cup, record)
    if ('error' in result) {
      setError(result.error)
      return
    }
    // Only the persistence boundary may acknowledge the same immutable observation.
    if (!result.records.some(item => item.id === record.id && item.logId === cup.id)) {
      setError('Не удалось подтвердить сохранение измерения. Повторите попытку.')
      return
    }
    setHistory({ records: forCup(result.records, cup) })
    attempt.current = null
    setPending(null)
    setDraft(emptyManualDraft())
    setNotice('Измерение сохранено на устройстве.')
  }
  const visible = pendingDeletion ? [] : history.records.filter(record => record.id !== pending?.id)
  const entered = draft.readings.some(row => row.tds.trim() || row.temperature.trim()) || draft.dryDose.trim() || draft.beverageMass.trim()

  return <section className="card" aria-labelledby={titleId} style={{ display: 'block', cursor: 'default', marginTop: 12 }}>
    <h2 id={titleId} style={{ fontSize: 18, margin: '0 0 6px' }}>Экстракция</h2>
    <div className="small" style={{ marginTop: 0 }}>Ручной перенос показаний рефрактометра. Работает без сети.</div>
    {pendingDeletion && <div role="note" className="small">Запись ожидает удаления. Добавление измерений недоступно.</div>}
    {history.warning && <div role="note" className="small">{history.warning}
      <button type="button" className="btn secondary" onClick={() => setHistory(readHistory(cup))}>Обновить список измерений</button>
    </div>}
    <form onSubmit={event => { event.preventDefault(); save() }}>
      <fieldset disabled={blocked || !!pending} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        <label className="small" style={{ display: 'block' }}>Рефрактометр
          <select className="select" value={draft.instrument} onChange={event => setDraft(old => ({ ...old, instrument: event.target.value as Instrument }))}>
            <option value="difluid-r2">DiFluid R2</option><option value="other-refractometer">Другой рефрактометр</option>
          </select>
        </label>
        {draft.readings.map((row, index) => <div key={index} style={{ borderTop: '1px solid #3a3a40', paddingTop: 8, marginTop: 8 }}>
          <div className="numGrid" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
            <label>TDS {index + 1}, %<input type="text" inputMode="decimal" value={row.tds} placeholder="1,38" onChange={event => changeReading(index, { tds: event.target.value })}/></label>
            <label>Температура образца {index + 1}, °C<input type="text" inputMode="decimal" value={row.temperature} placeholder="Необязательно" onChange={event => changeReading(index, { temperature: event.target.value })}/></label>
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 44 }}>
            <input type="radio" name={radioName} checked={draft.selectedReadingIndex === index} onChange={() => setDraft(old => ({ ...old, selectedReadingIndex: index }))} style={{ width: 'auto' }}/>
            Выбрать показание {index + 1}
          </label>
        </div>)}
        <button type="button" className="btn secondary" onClick={() => setDraft(old => ({ ...old, readings: [...old.readings, { tds: '', temperature: '' }] }))}>Добавить показание</button>
        {draft.readings.length > 1 && <button type="button" className="btn secondary" onClick={() => setDraft(old => ({
          ...old, readings: old.readings.slice(0, -1), selectedReadingIndex: Math.min(old.selectedReadingIndex, old.readings.length - 2),
        }))}>Убрать последнее показание</button>}
        <div className="numGrid" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', marginTop: 12 }}>
          <label>Фактическая доза, г<input type="text" inputMode="decimal" value={draft.dryDose} placeholder="Необязательно" onChange={event => setDraft(old => ({ ...old, dryDose: event.target.value }))}/></label>
          <label>Масса напитка, г<input type="text" inputMode="decimal" value={draft.beverageMass} placeholder="Необязательно" onChange={event => setDraft(old => ({ ...old, beverageMass: event.target.value }))}/></label>
        </div>
        <div className="small">Укажите измеренные массы, не план рецепта и не последнюю точку весовой кривой.</div>
      </fieldset>
      <Results measurement={candidate}/>
      <div className="small">EY — расчёт выхода растворённых веществ в чашку. Для погружения это не полная экстракция из кофе.</div>
      {entered && !candidate && !pending && <div role="note" className="small">Проверьте все показания, выбранный результат и фактические массы. TDS должен быть положительным; для R2 — не более 30%.</div>}
      {error && <div role="alert" className="small">{error} Черновик остался на этом экране; повторите сохранение перед выходом.</div>}
      {notice && <div role="status" className="small">{notice}</div>}
      {pending
        ? <button type="button" className="btn" disabled={blocked} onClick={save}>Повторить сохранение измерения</button>
        : <button type="submit" className="btn" disabled={blocked || !candidate}>Сохранить измерение</button>}
    </form>
    <h3 style={{ fontSize: 15, marginBottom: 8 }}>История чашки</h3>
    <ul aria-label="Сохранённые измерения" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
      {visible.map(record => {
        const measurement = readExtractionMeasurement(record.measurement)
        if (!measurement) return <li key={record.id} className="small">Неподдерживаемый формат измерения. Исходные данные сохранены.</li>
        const reading = measurement.readings[measurement.selectedReadingIndex]
        return <li key={record.id} style={{ borderTop: '1px solid #3a3a40', padding: '10px 0' }}>
          <div className="small" style={{ margin: 0 }}>{instrumentName(reading.instrument)} · ручной ввод · {new Date(reading.recordedAtMs).toLocaleString('ru-RU')}</div>
          <Results measurement={measurement}/>
          <div className="small">Показания: {measurement.readings.map((row, i) => percent(row.tdsPercent) + (i === measurement.selectedReadingIndex ? ' (выбрано)' : '') + (row.sampleTemperature ? ' · ' + numberText(row.sampleTemperature.value) + ' °' + row.sampleTemperature.unit : '')).join('; ')}</div>
          <div className="small" style={{ marginTop: 0 }}>Фактическая доза: {measurement.actualDryDose ? numberText(measurement.actualDryDose.grams) + ' г' : '—'} · масса напитка: {measurement.beverageMass ? numberText(measurement.beverageMass.grams) + ' г' : '—'}</div>
        </li>
      })}
    </ul>
    {!visible.length && !history.warning && !pendingDeletion && <div className="small">Нет сохранённых измерений.</div>}
  </section>
}
