import { useEffect, useId, useRef, useState } from 'react'
import { withJournalMutation } from '../journalMutation'
import type { BrewLog } from '../types'
import { appendExtractionRecord, EXTRACTION_RECORDS_KEY, readStoredDeleted, readStoredExtractionSnapshot, readStoredLogs, uid } from '../storage'
import { calculateCupExtraction, readExtractionMeasurement } from './measurement'
import { assertExtractionRecordParents, matchesExtractionCup, matchesExtractionRecordCup } from './records'
import type { ExtractionRecord } from './records'
import { emptyManualDraft, measurementFromDraft } from './manualDraft'
import type { Instrument, ReadingDraft } from './manualDraft'
import { r2BluetoothSupported } from '../bt/difluidR2Connection'
import type { R2Result } from '../bt/difluidR2Session'
import { measurementFromR2 } from './bleMeasurement'
import { useR2Capture } from './useR2Capture'

type Cup = Pick<BrewLog, 'id' | 'createdAt' | 'startedAt'>
type History = { records: ExtractionRecord[]; warning?: string; unanchored?: boolean }
const forCup = (records: ExtractionRecord[], cup: Cup) => records.filter(record => matchesExtractionRecordCup(record, cup))
const numberText = (value: number) => String(value).replace('.', ',')
const percent = (value: number) => numberText(value) + '%'
const nativeTemperature = (sample: R2Result['samples'][number]) => sample.sampleTemperature.value.toFixed(1).replace('.', ',') + ' °' + sample.sampleTemperature.unit
const nativeRi = (sample: R2Result['samples'][number]) => sample.refractiveIndex.toFixed(5).replace('.', ',')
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
    const related = (snapshot.records ?? []).filter(record => record.logId === cup.id)
    assertExtractionRecordParents(related, [current])
    return { records: forCup(related, cup).filter(record =>
      !snapshot.staged.has(record.id) || matchesExtractionCup(snapshot.staged.get(record.id), current)),
      unanchored: related.some(record => !Object.hasOwn(record, 'cupAnchor')) }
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
  const [mode, setMode] = useState<'manual' | 'ble'>('manual')
  const [confirmed, setConfirmed] = useState<R2Result | null>(null)
  const [history, setHistory] = useState<History>(() => readHistory(cup))
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [pending, setPending] = useState<ExtractionRecord | null>(null)
  const attempt = useRef<ExtractionRecord | null>(null)
  const saving = useRef(false)
  const [isSaving, setIsSaving] = useState(false)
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
  const capture = useR2Capture(mode === 'ble' && !blocked && !pending)
  const liveResult = capture.state.kind === 'complete' ? capture.state.result : null
  const candidate = pending ? readExtractionMeasurement(pending.measurement) :
    mode === 'manual' ? measurementFromDraft(draft, 0) :
    liveResult && capture.identity ? measurementFromR2(liveResult, capture.identity, liveResult.receivedAtMs, draft) : null
  const canSave = !!candidate && (mode === 'manual' || (!!liveResult && confirmed === liveResult))
  const switchMode = (next: 'manual' | 'ble') => {
    if (pending || mode === next) return
    capture.reset()
    setConfirmed(null)
    setMode(next)
    setError('')
    setNotice('')
  }
  const changeReading = (index: number, patch: Partial<ReadingDraft>) => {
    setDraft(old => ({ ...old, readings: old.readings.map((row, i) => i === index ? { ...row, ...patch } : row) }))
  }
  const save = async () => {
    if (blocked || saving.current) return
    let record = attempt.current
    if (!record) {
      let measurement: ReturnType<typeof readExtractionMeasurement>
      if (mode === 'ble') {
        // Read the live handle synchronously, not only the last React render.
        // Confirmation is bound to the exact candidate object.
        const live = capture.currentResult()
        if (!live || live.result !== confirmed || live.result !== liveResult) return
        measurement = measurementFromR2(live.result, live.identity, Date.now(), draft)
      } else {
        measurement = measurementFromDraft(draft, Date.now())
      }
      if (!measurement) return
      record = { version: 1, id: uid(), logId: cup.id, cupAnchor: { createdAt: cup.createdAt, startedAt: cup.startedAt }, measurement }
      attempt.current = record
      setPending(record)
      // Explicitly confirmed immutable payload is now the retry unit.
      // No device connection is required to retry a lost write acknowledgement.
      capture.reset()
      setConfirmed(null)
    }
    setError('')
    setNotice('')
    saving.current = true
    setIsSaving(true)
    const observation = record
    try {
      await withJournalMutation(() => {
        const result = appendExtractionRecord(cup, observation)
        if ('error' in result) { setError(result.error); return }
        // Acknowledge only this immutable observation while the parent and
        // collection are still protected by the same mutation gate.
        if (!result.records.some(item => item.id === observation.id && matchesExtractionRecordCup(item, cup))) {
          setError('Не удалось подтвердить сохранение измерения. Повторите попытку.')
          return
        }
        setHistory({ records: forCup(result.records, cup), unanchored: result.records.some(item => item.logId === cup.id && !Object.hasOwn(item, 'cupAnchor')) })
        attempt.current = null
        setPending(null)
        setDraft(emptyManualDraft())
        setConfirmed(null)
        capture.reset()
        setNotice('Измерение сохранено на устройстве.')
      })
    } catch (failure) {
      setError('Не удалось сохранить измерение. ' + (failure instanceof Error ? failure.message : String(failure)))
    } finally { saving.current = false; setIsSaving(false) }
  }
  const visible = pendingDeletion ? [] : history.records.filter(record => record.id !== pending?.id)
  const entered = draft.readings.some(row => row.tds.trim() || row.temperature.trim()) || draft.dryDose.trim() || draft.beverageMass.trim()

  return <section className="card" aria-labelledby={titleId} style={{ display: 'block', cursor: 'default', marginTop: 12 }}>
    <h2 id={titleId} style={{ fontSize: 18, margin: '0 0 6px' }}>Экстракция</h2>
    <div className="small" style={{ marginTop: 0 }}>Показания рефрактометра и расчёт экстракции. Работает без сети.</div>
    {pendingDeletion && <div role="note" className="small">Запись ожидает удаления. Добавление измерений недоступно.</div>}
    {history.unanchored && <div role="note" className="small">Есть измерения без подтверждённой связи с чашкой. Исходные данные сохранены. Скачайте резервную копию.</div>}
    {history.warning && <div role="note" className="small">{history.warning}
      <button type="button" className="btn secondary" onClick={() => setHistory(readHistory(cup))}>Обновить список измерений</button>
    </div>}
    <div role="group" aria-label="Способ ввода измерения" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
      <button type="button" className={mode === 'manual' ? 'btn' : 'btn secondary'} aria-pressed={mode === 'manual'} disabled={!!pending} onClick={() => switchMode('manual')}>Ручной ввод</button>
      <button type="button" className={mode === 'ble' ? 'btn' : 'btn secondary'} aria-pressed={mode === 'ble'} disabled={!!pending || blocked || !r2BluetoothSupported()} onClick={() => switchMode('ble')}>Bluetooth R2</button>
    </div>
    {!r2BluetoothSupported() && <div className="small">Bluetooth недоступен в этом браузере. Введите показание вручную.</div>}
    {mode === 'ble' && !pending && <div style={{ marginBottom: 12 }}>
      <div className="small">Экспериментальная поддержка DFT-R102 / V230. Сверяйте результат с экраном прибора.</div>
      {(capture.state.kind === 'idle' || capture.state.kind === 'disconnected' || capture.state.kind === 'failed') &&
        <>
          <button type="button" className="btn secondary" disabled={blocked} onClick={() => void capture.connect()}>Подключить R2</button>
          <button type="button" className="btn secondary" disabled={blocked} onClick={() => void capture.connect('service-filter')}>Подключить R2 через Bluefy</button>
          <div className="small">Альтернативный поиск по имени и сервису. Совместимость с Bluefy пока проверяется.</div>
        </>}
      {capture.state.kind === 'connecting' && <div role="status">Подключение к R2…</div>}
      {capture.identity && <div className="small">{capture.identity.model} · {capture.identity.firmware}</div>}
      {capture.state.kind === 'ready' && <button type="button" className="btn secondary" disabled={blocked} onClick={() => void capture.arm()}>Принять измерение с R2</button>}
      {capture.state.kind === 'arming' && <div role="status">Подготовка к измерению…</div>}
      {capture.state.kind === 'waiting' && <div role="status">Нажмите кнопку измерения на R2.</div>}
      {capture.state.kind === 'measuring' && <div role="status">Измерение…{capture.state.totalRounds ? ' ' + capture.state.roundsCompleted + '/' + capture.state.totalRounds : ''}</div>}
      {capture.state.kind === 'disconnected' && <div className="small">Соединение потеряно. Неподтверждённый результат сброшен.</div>}
      {capture.state.kind === 'failed' && <div className="small" role="note">Измерение не завершено ({capture.state.reason}). Подключитесь заново или введите показание вручную.</div>}
      {capture.error && <div role="note" className="small">{capture.error}</div>}
      {liveResult && <div>
        <div className="small">{liveResult.mode === 'single' ? 'Одиночное измерение' : 'Среднее прибора · ' + liveResult.samples.length + ' раундов'}</div>
        <div className="small">Получено с R2: {percent(liveResult.tdsPercent)}. До подтверждения не сохраняется.</div>
        <div role="group" aria-label="Показания образца R2" className="small" style={{ marginTop: 8 }}>
          {liveResult.mode === 'single' && liveResult.samples[0] ? <>
            <div>Температура образца: {nativeTemperature(liveResult.samples[0])}</div>
            <div>Показатель преломления (RI): {nativeRi(liveResult.samples[0])}</div>
          </> : <>
            <div>Отдельные раунды (температура и RI не усредняются):</div>
            <ul style={{ margin: '4px 0', paddingInlineStart: 20 }}>
              {liveResult.samples.map((sample, index) => <li key={index}>Раунд {index + 1}: {percent(sample.tdsPercent)} · {nativeTemperature(sample)} · RI {nativeRi(sample)}</li>)}
            </ul>
          </>}
        </div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 44 }}>
          <input type="checkbox" checked={confirmed === liveResult} disabled={blocked} onChange={event => setConfirmed(event.target.checked ? liveResult : null)} style={{ width: 'auto' }}/>
          Показание совпадает с экраном R2
        </label>
      </div>}
      {capture.state.kind !== 'idle' && capture.state.kind !== 'disconnected' &&
        <button type="button" className="btn secondary" onClick={() => { capture.reset(); setConfirmed(null) }}>Отключить R2</button>}
    </div>}
    <form onSubmit={event => { event.preventDefault(); void save() }}>
      <fieldset disabled={blocked || !!pending} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        {mode === 'manual' && <>
        <div className="small">Новое измерение вручную. Сохранённые показания находятся в истории чашки.</div>
        <label className="small" style={{ display: 'block' }}>Рефрактометр
          <select className="select" value={draft.instrument} onChange={event => setDraft(old => ({ ...old, instrument: event.target.value as Instrument }))}>
            <option value="difluid-r2">DiFluid R2</option><option value="other-refractometer">Другой рефрактометр</option>
          </select>
        </label>
        {draft.readings.map((row, index) => <div key={index} style={{ borderTop: '1px solid #3a3a40', paddingTop: 8, marginTop: 8 }}>
          <div className="numGrid" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
            <label>TDS {index + 1}, %<input type="text" inputMode="decimal" value={row.tds} placeholder="Введите TDS" onChange={event => changeReading(index, { tds: event.target.value })}/></label>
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
        </>}
        <div className="numGrid" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', marginTop: 12 }}>
          <label>Фактическая доза, г<input type="text" inputMode="decimal" value={draft.dryDose} placeholder="Необязательно" onChange={event => setDraft(old => ({ ...old, dryDose: event.target.value }))}/></label>
          <label>Масса напитка, г<input type="text" inputMode="decimal" value={draft.beverageMass} placeholder="Необязательно" onChange={event => setDraft(old => ({ ...old, beverageMass: event.target.value }))}/></label>
        </div>
        <div className="small">Укажите измеренные массы, не план рецепта и не последнюю точку весовой кривой.</div>
      </fieldset>
      <Results measurement={candidate}/>
      <div className="small">EY — расчёт выхода растворённых веществ в чашку. Для погружения это не полная экстракция из кофе.</div>
      {(mode === 'manual' ? entered : !!liveResult) && !candidate && !pending && <div role="note" className="small">Проверьте все показания, выбранный результат и фактические массы. TDS должен быть положительным; для R2 — не более 30%.</div>}
      {error && <div role="alert" className="small">{error} Черновик остался на этом экране; повторите сохранение перед выходом.</div>}
      {notice && <div role="status" className="small">{notice}</div>}
      {pending
        ? <button type="button" className="btn" disabled={blocked || isSaving} onClick={() => void save()}>{isSaving ? 'Сохранение…' : 'Повторить сохранение измерения'}</button>
        : <button type="submit" className="btn" disabled={blocked || isSaving || !canSave}>Сохранить измерение</button>}
    </form>
    <h3 style={{ fontSize: 15, marginBottom: 8 }}>История чашки</h3>
    <ul aria-label="Сохранённые измерения" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
      {visible.map(record => {
        const measurement = readExtractionMeasurement(record.measurement)
        if (!measurement) return <li key={record.id} className="small">Неподдерживаемый формат измерения. Исходные данные сохранены.</li>
        const reading = measurement.readings[measurement.selectedReadingIndex]
        return <li key={record.id} style={{ borderTop: '1px solid #3a3a40', padding: '10px 0' }}>
          <div className="small" style={{ margin: 0 }}>{instrumentName(reading.instrument)} · {reading.source === 'ble' ? 'Bluetooth · ' + reading.evidence.model + ' / ' + reading.evidence.firmware : 'ручной ввод'} · {new Date(reading.recordedAtMs).toLocaleString('ru-RU')}</div>
          <Results measurement={measurement}/>
          <div className="small">Показания: {measurement.readings.map((row, i) => percent(row.tdsPercent) + (i === measurement.selectedReadingIndex ? ' (выбрано)' : '') + (row.sampleTemperature ? ' · ' + numberText(row.sampleTemperature.value) + ' °' + row.sampleTemperature.unit : '')).join('; ')}</div>
          {reading.source === 'ble' && <div className="small" style={{ marginTop: 0 }}>
            {reading.evidence.mode === 'average' ? 'Среднее прибора' : 'Одиночное измерение'} · {reading.evidence.samples.length} раунд(ов).
            {' '}Раунды: {reading.evidence.samples.map(sample => percent(sample.tdsPercent) + ' · ' + numberText(sample.sampleTemperature.value) + ' °' + sample.sampleTemperature.unit + ' · RI ' + numberText(sample.refractiveIndex)).join('; ')}.
          </div>}
          <div className="small" style={{ marginTop: 0 }}>Фактическая доза: {measurement.actualDryDose ? numberText(measurement.actualDryDose.grams) + ' г' : '—'} · масса напитка: {measurement.beverageMass ? numberText(measurement.beverageMass.grams) + ' г' : '—'}</div>
        </li>
      })}
    </ul>
    {!visible.length && !history.warning && !pendingDeletion && <div className="small">Нет сохранённых измерений.</div>}
  </section>
}
