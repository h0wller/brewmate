import { useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react'
import type { BrewLog } from '../types'
import { uid } from '../storage'
import { canUseJournalMutation, withJournalMutation } from '../journalMutation'
import { r2BluetoothSupported } from '../bt/difluidR2Connection'
import { appendBleMeasurement, appendManualMeasurement, appendMassObservation, MeasurementWriteFailed } from './appendManualMeasurement'
import { measurementFromR2 } from './bleMeasurement'
import { notifyExtractionHistoryChanged, readExtractionHistory } from './history'
import { manualObservationFromDraft, emptyManualDraft, parseDecimal } from './manualDraft'
import type { Instrument } from './manualDraft'
import { calculateCupExtraction, readExtractionMeasurement, readMassObservation } from './measurement'
import type { ExtractionRecord } from './records'
import { setMeasurementDraftActive } from './measurementDraftActivity'
import { useR2LabCapture } from './readonlyLab/useR2LabCapture'
import { formatMeasurementNumber, formatMeasurementSource } from './measurementFormat'

const fields = [
  ['dryDose', 'Фактическая доза, г (необязательно)'],
  ['beverageMass', 'Масса напитка без тары, г (необязательно)'],
] as const
const empty = { tds: '', beverageMass: '' }
const appendManualCupObservation = (record: ExtractionRecord) => readMassObservation(record.measurement)
  ? appendMassObservation(record) : appendManualMeasurement(record)
function revealError(alert: HTMLParagraphElement | null) {
  alert?.focus({ preventScroll: true })
  alert?.scrollIntoView({ block: 'center', inline: 'nearest' })
}

function R2MeasurementCheck() {
  return <details className="compact-explainer">
    <summary>Перепроверить замер DiFluid R2</summary>
    <p className="small">Очистите измерительную площадку и вытрите её насухо. Для обнуления добавьте чистую воду комнатной температуры, подождите около 5 секунд и обнулите прибор. Вытрите площадку насухо. Остудите кофе до комнатной температуры. Между повторными измерениями выдерживайте не менее 3 секунд.</p>
    <p className="small">±0,03 п. п. TDS — заявленная точность R2, не полная погрешность EY. Сравнивайте замеры при сопоставимых условиях; для других приборов следуйте их руководствам.</p>
    <p className="small"><a href="https://digitizefluid.com/blogs/difluid-resources/r2-extract-user-manual" target="_blank" rel="noopener noreferrer">Руководство DiFluid R2</a></p>
  </details>
}

export type MeasurementStatus = 'clean' | 'dirty' | 'uncertain' | 'busy'

export function ManualCupMeasurement({ cup, pendingDeletion, isDeleting, statusRef, onDraftChange, onSaved, studySurface = false }: {
  onDraftChange: () => void
  isDeleting: () => boolean
  statusRef: Ref<() => MeasurementStatus>
  cup: BrewLog; pendingDeletion: boolean; onSaved?: () => void; studySurface?: boolean
}) {
  const title = useId()
  const [adding, setAdding] = useState(false)
  const formVisible = !studySurface || adding
  const addButton = useRef<HTMLButtonElement>(null)
  const tdsInput = useRef<HTMLInputElement>(null)
  const focusAdd = useRef(false)
  useLayoutEffect(() => {
    if (!formVisible && focusAdd.current) {
      focusAdd.current = false
      addButton.current?.focus({ preventScroll: true })
      addButton.current?.scrollIntoView({ block: 'center', inline: 'nearest' })
    }
  }, [formVisible])
  const collapse = () => {
    if (!studySurface) return
    focusAdd.current = true
    setAdding(false)
  }
  const safeSaveAvailable = canUseJournalMutation()
  const suggestedDose = Number.isFinite(cup.doseG) && cup.doseG > 0 ? String(cup.doseG) : ''
  const [values, setValues] = useState(empty)
  // null means no actual dose has been entered; the plan is only a suggestion until confirmed.
  const [doseOverride, setDoseOverride] = useState<string | null>(null)
  const [doseConfirmedFor, setDoseConfirmedFor] = useState('')
  const doseConfirmed = suggestedDose !== '' && doseConfirmedFor === suggestedDose
  const dryDose = doseOverride ?? (doseConfirmed ? suggestedDose : '')
  const planUnconfirmed = !!suggestedDose && doseOverride === null && !doseConfirmed
  const validDryDose = (parseDecimal(dryDose) ?? 0) > 0
  const massesDetails = useRef<HTMLDetailsElement>(null)
  const doseInput = useRef<HTMLInputElement>(null)
  const massInput = useRef<HTMLInputElement>(null)
  const showMasses = () => {
    if (!massesDetails.current) return
    massesDetails.current.open = true
    const input = validDryDose ? massInput.current : doseInput.current
    input?.focus({ preventScroll: true })
    input?.scrollIntoView({ block: 'center' })
  }
  const [instrument, setInstrument] = useState<Instrument>('other-refractometer')
  const [history, setHistory] = useState(() => readExtractionHistory(cup))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const errorAlert = useRef<HTMLParagraphElement>(null)
  const measurementForm = useRef<HTMLFormElement>(null)
  useLayoutEffect(() => { if (error) revealError(errorAlert.current) }, [error])
  useEffect(() => {
    // The soft keyboard can resize the viewport after the input already has focus.
    let frame = 0
    const keepFocusedInputVisible = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const input = document.activeElement
        if (!(input instanceof HTMLInputElement) || !measurementForm.current?.contains(input) || input.type !== 'text') return
        const rect = input.getBoundingClientRect()
        const viewport = window.visualViewport
        const top = viewport?.offsetTop ?? 0
        const bottom = Math.min(top + (viewport?.height ?? window.innerHeight), document.querySelector('.tabs')?.getBoundingClientRect().top ?? Infinity)
        if (rect.top < top || rect.bottom > bottom) input.scrollIntoView({ block: 'center', inline: 'nearest' })
      })
    }
    window.addEventListener('resize', keepFocusedInputVisible)
    window.visualViewport?.addEventListener('resize', keepFocusedInputVisible)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', keepFocusedInputVisible)
      window.visualViewport?.removeEventListener('resize', keepFocusedInputVisible)
    }
  }, [])
  const [notice, setNotice] = useState('')
  const attempt = useRef<ExtractionRecord | null>(null)
  const manualEdited = useRef(false)
  const [manualRetryEdited, setManualRetryEdited] = useState(false)
  const [manualUnconfirmed, setManualUnconfirmed] = useState(false)
  const markManualEdited = (edited:boolean) => { manualEdited.current = edited; setManualRetryEdited(edited) }
  const r2Attempt = useRef<ExtractionRecord | null>(null)
  const [r2Unconfirmed, setR2Unconfirmed] = useState(false)
  const r2Edited = useRef(false)
  const [r2RetryEdited,setR2RetryEdited] = useState(false)
  const markR2Edited = (edited:boolean) => { r2Edited.current = edited; setR2RetryEdited(edited) }
  const inflight = useRef<AbortController | null>(null)
  const r2Supported = r2BluetoothSupported()
  const r2 = useR2LabCapture(r2Supported)
  const r2State = r2.state
  const r2Result = r2State.kind === 'complete' ? r2State.result : undefined
  // The warning must describe the same validated partial observation that
  // attachR2 would write, not just whether a text field is nonempty.
  const r2Preview = r2Result && r2.identity ? measurementFromR2(r2Result, r2.identity, r2Result.receivedAtMs, {
    dryDose, beverageMass: values.beverageMass,
  }) : null
  const r2SaveHint = !r2Result ? '' : !r2Preview
    ? 'Проверьте фактические массы и показание R2. Некорректный замер не будет записан.'
    : !r2Preview.actualDryDose && !r2Preview.beverageMass
    ? 'Сохранится только TDS, без EY. Для EY нужны фактическая сухая доза и масса напитка без тары. Добавить их к этому замеру позже нельзя.'
    : !r2Preview.actualDryDose
    ? 'Сохранятся TDS и масса напитка, без EY. Для EY нужна фактическая сухая доза. Добавить её к этому замеру позже нельзя.'
    : !r2Preview.beverageMass
    ? 'Сохранятся TDS и фактическая доза, без EY. Для EY нужна масса напитка без тары. Добавить её к этому замеру позже нельзя.'
    : ''
  const r2Warning = r2Preview && r2RetryEdited
    ? 'Если замер уже сохранён, изменения масс не применятся.' + (r2SaveHint ? ' Иначе: ' + r2SaveHint : '')
    : r2SaveHint
  const canConnectR2 = r2State.kind === 'idle' || r2State.kind === 'failed' || r2State.kind === 'disconnected'
  const draftOwner = useRef({})
  // An armed physical measurement is an active draft even before the device
  // returns a value. Do not lose it to a service-worker controller change.
  const capturingR2 = r2State.kind === 'arming' || r2State.kind === 'waiting' || r2State.kind === 'measuring'
  const draftActive = busy || capturingR2 || manualUnconfirmed || r2Unconfirmed ||
    Boolean(r2Result || values.tds || values.beverageMass || doseOverride !== null || doseConfirmedFor)
  useLayoutEffect(onDraftChange, [onDraftChange, draftActive, busy])
  useImperativeHandle(statusRef, () => (): MeasurementStatus => {
    // A synchronous command may run before React has committed setBusy(true).
    if (inflight.current || busy) return 'busy'
    if (attempt.current || r2Attempt.current || manualUnconfirmed || r2Unconfirmed) return 'uncertain'
    return draftActive ? 'dirty' : 'clean'
  })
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
  const change = (massesChanged = false) => {
    if (attempt.current) markManualEdited(true)
    if (massesChanged && r2Attempt.current) markR2Edited(true)
    setError(''); setNotice('')
  }
  const connectR2 = (discovery: Parameters<typeof r2.connect>[0]) => {
    r2Attempt.current = null
    markR2Edited(false)
    setError('')
    setNotice('')
    void r2.connect(discovery)
  }
  const armR2 = () => { if (isDeleting()) return; r2Attempt.current = null; markR2Edited(false); setError(''); setNotice(''); void r2.arm() }
  const resetR2 = () => { r2Attempt.current = null; markR2Edited(false); setError(''); setNotice(''); r2.reset() }
  const discard = () => {
    if (inflight.current || isDeleting()) return
    const uncertain = attempt.current || r2Attempt.current || manualUnconfirmed || r2Unconfirmed
    attempt.current = null
    markManualEdited(false)
    setManualUnconfirmed(false)
    setR2Unconfirmed(false)
    if (capturingR2 || r2Result || r2Attempt.current) resetR2()
    setValues(empty)
    setDoseOverride(null)
    setDoseConfirmedFor('')
    setInstrument('other-refractometer')
    setError('')
    if (uncertain) setHistory(readExtractionHistory(cup))
    setNotice(uncertain ? 'Черновик сброшен. Сохранение не подтверждено. Проверьте историю чашки перед повторным вводом.' : 'Черновик замера сброшен.')
  }
  const manualDraft = {
    ...emptyManualDraft(), instrument, readings: [{ tds: values.tds, temperature: '' }],
    dryDose, beverageMass: values.beverageMass,
  }
  // Use the same validation as the save boundary. An unconfirmed plan is
  // not a measured dose, and malformed or impossible inputs cannot be saved.
  const manualPreview = manualObservationFromDraft(manualDraft, 0)
  const manualSaveHint = !values.tds.trim() && !dryDose.trim() && !values.beverageMass.trim() ? '' : !manualPreview
    ? 'Проверьте TDS и фактические массы. Некорректный замер не будет записан.'
    : manualPreview.version === 2
    ? 'Сохранится фактическая доза' + (manualPreview.beverageMass ? ' и масса напитка' : '') + ', без TDS и EY. Для расчёта EY запишите отдельный замер с TDS и обеими массами.'
    : !manualPreview.actualDryDose && !manualPreview.beverageMass
    ? 'Сохранится только TDS, без EY. Для EY нужны фактическая сухая доза и масса напитка без тары. Добавить их к этому замеру позже нельзя.'
    : !manualPreview.actualDryDose
    ? 'Сохранятся TDS и масса напитка, без EY. Для EY нужна фактическая сухая доза. Добавить её к этому замеру позже нельзя.'
    : !manualPreview.beverageMass
    ? 'Сохранятся TDS и фактическая доза, без EY. Для EY нужна масса напитка без тары. Добавить её к этому замеру позже нельзя.'
    : ''
  const manualWarning = manualPreview && manualRetryEdited
    ? 'Если замер уже сохранён, изменения не применятся.' + (manualSaveHint ? ' Иначе: ' + manualSaveHint : '')
    : manualSaveHint
  const save = async () => {
    if (!safeSaveAvailable || pendingDeletion || isDeleting() || inflight.current) return
    const measurement = manualObservationFromDraft(manualDraft, Date.now())
    if (!measurement) {
      if (error) revealError(errorAlert.current)
      setError('Проверьте TDS и фактические массы. Можно использовать точку или запятую.')
      return
    }
    const previous = attempt.current
    const edited = manualEdited.current
    const record: ExtractionRecord = previous && !edited ? previous : {
      version: 1, id: previous?.id ?? uid(), logId: id, cupAnchor: { createdAt, startedAt }, measurement,
    }
    const controller = new AbortController()
    inflight.current = controller
    setBusy(true); setError(''); setNotice('')
    try {
      let previouslySaved = false
      await withJournalMutation(() => {
        if (previous && edited) {
          const latest = readExtractionHistory(cup)
          if (latest.warning) throw new Error(latest.warning)
          if (latest.records.some(item => item.id === previous.id)) {
            // Confirm the immutable observation from the uncertain attempt.
            // Never replace it or allocate a duplicate ID after an edit.
            appendManualCupObservation(previous)
            previouslySaved = true
            return
          }
        }
        attempt.current = record
        markManualEdited(false)
        appendManualCupObservation(record)
      }, controller.signal)
      if (controller.signal.aborted) return
      attempt.current = null
      markManualEdited(false)
      setManualUnconfirmed(false)
      if (r2Attempt.current) markR2Edited(true)
      setHistory(readExtractionHistory(cup)); setValues(empty); setDoseOverride(null); setDoseConfirmedFor('')
      notifyExtractionHistoryChanged()
      setNotice(previouslySaved ? 'Замер уже сохранён на устройстве. Изменения не применены.' : 'Замер сохранён на устройстве.')
      collapse()
      onSaved?.()
    } catch (reason) {
      if (controller.signal.aborted) return
      // A missing acknowledgement alone does not prove that the write failed.
      if (attempt.current) setManualUnconfirmed(true)
      if (studySurface && attempt.current === record && reason instanceof MeasurementWriteFailed) {
        setError('Не удалось подтвердить сохранение. Данные остались в форме.')
      } else {
        setError(reason instanceof Error ? reason.message : 'Замер не сохранён.')
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false)
      if (inflight.current === controller) inflight.current = null
    }
  }
  const attachR2 = async () => {
    if (!safeSaveAvailable || pendingDeletion || isDeleting() || inflight.current || !r2Result || !r2.identity) return
    const measurement = measurementFromR2(r2Result, r2.identity, Date.now(), {
      dryDose, beverageMass: values.beverageMass,
    })
    if (!measurement) {
      setError('Проверьте фактические массы в разделе «Рассчитать EY» выше. Можно использовать точку или запятую либо оставить массы пустыми для записи только TDS.')
      return
    }
    // A failed acknowledgement may mean the observation is already stored.
    // Keep its ID even if the user edits masses before retrying.
    const previous = r2Attempt.current
    const edited = r2Edited.current
    const record: ExtractionRecord = previous && !edited ? previous : {
      version: 1, id: previous?.id ?? uid(), logId: id, cupAnchor: { createdAt, startedAt }, measurement,
    }
    const controller = new AbortController()
    inflight.current = controller
    setBusy(true); setError(''); setNotice('')
    try {
      let previouslySaved = false
      await withJournalMutation(() => {
        if (previous && edited) {
          const latest = readExtractionHistory(cup)
          if (latest.warning) throw new Error(latest.warning)
          if (latest.records.some(item => item.id === previous.id)) {
            // Validate/confirm the immutable prior observation, not an edited
            // duplicate or silent replacement. A new measurement needs a new capture.
            appendBleMeasurement(previous)
            previouslySaved = true
            return
          }
        }
        r2Attempt.current = record
        markR2Edited(false)
        appendBleMeasurement(record)
      }, controller.signal)
      if (controller.signal.aborted) return
      r2Attempt.current = null
      setR2Unconfirmed(false)
      markR2Edited(false)
      if (attempt.current) markManualEdited(true)
      setHistory(readExtractionHistory(cup)); setValues(empty); setDoseOverride(null); setDoseConfirmedFor('')
      notifyExtractionHistoryChanged()
      setNotice(previouslySaved ? 'Замер с R2 уже сохранён на устройстве. Изменения масс не применены.' : 'Замер с R2 сохранён на устройстве.')
      collapse()
      onSaved?.()
      r2.reset()
    } catch (reason) {
      if (!controller.signal.aborted) {
        if (r2Attempt.current) setR2Unconfirmed(true)
        setError(reason instanceof Error ? reason.message : 'Замер не сохранён.')
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false)
      if (inflight.current === controller) inflight.current = null
    }
  }
  const savedMeasurements = history.records.length > 0 && <ul className="extraction-history" aria-label="Сохранённые замеры" role={studySurface ? 'list' : undefined}>
      {history.records.map((r, i) => {
        const measurement = readExtractionMeasurement(r.measurement)
        const masses = readMassObservation(r.measurement)
        if (masses) return <li key={r.id}>Замер {i + 1}: фактическая доза <strong>{formatMeasurementNumber(masses.actualDryDose.grams)} г</strong>{masses.beverageMass && <> · напиток {formatMeasurementNumber(masses.beverageMass.grams)} г</>}; со слов пользователя. TDS не записан, EY не рассчитано.</li>
        if (!measurement) return <li key={r.id}>Замер {i + 1}: формат не поддерживается, запись сохранена.</li>
        const reading = measurement.readings[measurement.selectedReadingIndex]
        const yieldPercent = calculateCupExtraction(measurement)?.yieldPercent
        const source = formatMeasurementSource(reading)
        const missingMasses = !measurement.actualDryDose || !measurement.beverageMass
        const missingInput = !measurement.actualDryDose && !measurement.beverageMass
          ? 'фактическую дозу и массу напитка' : !measurement.actualDryDose ? 'фактическую дозу' : 'массу напитка'
        return <li key={r.id}>{studySurface ? <>
          <span className="extraction-reading-value">Замер {i + 1}: TDS <strong>{formatMeasurementNumber(reading.tdsPercent)}%</strong></span>{' '}
          <span className="extraction-reading-source">({source});</span>{' '}
          <span className="extraction-reading-yield">{yieldPercent === undefined ? 'EY не рассчитано' : <>расчётный EY <strong>{formatMeasurementNumber(yieldPercent)}%</strong></>}</span>
          </> : <>Замер {i + 1}: TDS {formatMeasurementNumber(reading.tdsPercent)}% ({source}); {yieldPercent === undefined ? 'EY не рассчитано' : 'расчётный EY ' + formatMeasurementNumber(yieldPercent) + '%'}</>}
          {studySurface && yieldPercent === undefined &&
            <span className="small extraction-ey-hint">Для EY {missingMasses
              ? (!measurement.actualDryDose && !measurement.beverageMass
                ? 'нужны фактическая сухая доза и масса напитка без тары'
                : !measurement.actualDryDose ? 'нужна фактическая сухая доза' : 'нужна масса напитка без тары')
              : 'проверьте фактические массы'}.</span>}
          {!studySurface && yieldPercent === undefined && <span className="small extraction-ey-hint">{missingMasses
            ? `Для нового замера с EY укажите ${missingInput}.`
            : 'Для нового замера с EY проверьте фактические массы.'}</span>}
        </li>
      })}
    </ul>
  const hasR2Reading = !history.warning && history.records.some(record => {
    const measurement = readExtractionMeasurement(record.measurement)
    return measurement?.readings[measurement.selectedReadingIndex]?.instrument === 'difluid-r2'
  })
  return <section aria-labelledby={title} className={'extraction-entry log-view-section' + (studySurface ? ' extraction-study' : '')}>
    <h2 id={title}>{studySurface ? 'Замер TDS и EY' : 'Экстракция'}</h2>
    <p id={title + '-help'} className="small" hidden={!formVisible}>TDS — крепость напитка, %. EY — расчётная доля исходной сухой дозы, перешедшая в собранный напиток. Можно сохранить только TDS или фактическую дозу без TDS. Для EY нужны TDS, фактическая доза и масса напитка.</p>
    {!safeSaveAvailable && <p role="status">Этот браузер не поддерживает безопасное сохранение замеров. Уже сохранённые замеры можно посмотреть.</p>}
    {history.warning && <p role="status">{history.warning}</p>}
    {manualUnconfirmed && <p className="small" role="status">Последний ручной замер не подтверждён. Перед повторным вводом после выхода проверьте историю чашки.</p>}
    {studySurface && !history.warning && <>
      {history.records.length > 0
        ? <div className="extraction-state">{savedMeasurements}</div>
        : <p className="small extraction-empty">{manualUnconfirmed ? 'Наличие нового замера пока не подтверждено.' : history.unanchored
          ? 'Сохранённые замеры без подтверждённой привязки к этой чашке не показаны.'
          : 'Замеры TDS и EY не сохранены.'}</p>}
      {history.unanchored && history.records.length > 0 &&
        <p className="small">Есть старые замеры без подтверждённой привязки к этой чашке; они не показаны.</p>}
    </>}
    {!formVisible && hasR2Reading && <R2MeasurementCheck />}
    {studySurface && !formVisible && <>
      {draftActive && <p className="small">{r2Result ? 'Замер с R2 готов, не сохранён.' : 'Черновик не сохранён.'}</p>}
      <button ref={addButton} type="button" className="btn secondary" style={{ minHeight: 44 }}
        aria-expanded={false} aria-controls={title + '-form'}
        disabled={!safeSaveAvailable || busy || pendingDeletion || Boolean(history.warning)}
        onClick={() => {
          setAdding(true)
          requestAnimationFrame(() => {
            if (error) revealError(errorAlert.current)
            else {
              tdsInput.current?.focus({ preventScroll: true })
              tdsInput.current?.scrollIntoView({ block: 'center', inline: 'nearest' })
            }
          })
        }}>Добавить замер</button>
    </>}
    <form onChangeCapture={event => { if (isDeleting()) event.stopPropagation() }}
      id={title + '-form'} hidden={!formVisible} ref={measurementForm} aria-labelledby={title} aria-describedby={title + '-help'} onSubmit={event => { event.preventDefault(); void save() }}>
      <fieldset disabled={!safeSaveAvailable || busy || pendingDeletion || Boolean(history.warning)} style={{ border: 0, padding: 0, margin: 0, minInlineSize: 0 }}>
        <legend className="extraction-legend">Ручной замер</legend>
        <div className="extraction-fields">
          <label>TDS напитка, %
            <input ref={tdsInput} className="select" name="tds" type="text" inputMode="decimal" required={!dryDose.trim()} maxLength={24}
              value={values.tds} onChange={event => {
                change()
                const tds = event.currentTarget.value
                setValues(v => ({ ...v, tds }))
              }} />
          </label>
          <label>Рефрактометр
            <select className="select" name="instrument" aria-label="Рефрактометр"
              value={instrument} onChange={event => { change(); setInstrument(event.currentTarget.value === 'difluid-r2' ? 'difluid-r2' : 'other-refractometer') }}>
              <option value="other-refractometer">Другой</option><option value="difluid-r2">DiFluid R2</option>
            </select>
          </label>
        </div>
        {formVisible && (instrument === 'difluid-r2' || hasR2Reading) && <R2MeasurementCheck />}
        <details ref={massesDetails} className="extraction-masses">
          <summary>Рассчитать EY или записать массы{planUnconfirmed
            ? ` · доза по плану ${suggestedDose.replace('.', ',')} г, не подтверждена`
            : validDryDose ? ` · фактическая доза ${dryDose.replace('.', ',')} г` : ' · указать массы'}</summary>
          <div className="extraction-fields">
            {fields.map(([name, label]) => <div key={name}>
              <label>{label}
                <input className="select" name={name} type="text" inputMode="decimal" maxLength={24}
                  ref={name === 'dryDose' ? doseInput : massInput}
                  aria-describedby={name === 'dryDose' ? title + '-dose-meaning' + (suggestedDose && doseOverride === null ? ' ' + title + '-dose' : '') : undefined}
                  placeholder={name === 'dryDose' && planUnconfirmed ? `По плану: ${suggestedDose.replace('.', ',')} г` : undefined}
                  value={name === 'dryDose' ? dryDose : values[name]}
                  onChange={event => {
                    change(true)
                    const value = event.currentTarget.value
                    if (name === 'dryDose') { setDoseOverride(value); setDoseConfirmedFor('') }
                    else setValues(v => ({ ...v, [name]: value }))
                  }} />
              </label>
            </div>)}
          </div>
          <p className="small extraction-dose-note" id={title + '-dose-meaning'}>Это масса сухого молотого кофе после подготовки, попавшего в заварочное устройство, а не расход из пачки.</p>
          {suggestedDose && doseOverride === null &&
            <p className="small extraction-dose-note" id={title + '-dose'}>{planUnconfirmed
              ? 'Доза по плану, не измеренная. Введите фактическую дозу или подтвердите плановую после ввода массы.'
              : 'Доза подтверждена вами.'}</p>}
          {suggestedDose && doseOverride === null && values.beverageMass.trim() && <label
            className="extraction-dose-confirm">
            <input type="checkbox" checked={doseConfirmed} onChange={event => {
              change(true)
              setDoseConfirmedFor(event.currentTarget.checked ? suggestedDose : '')
            }} />
            Я использовал {suggestedDose.replace('.', ',')} г кофе
          </label>}
        </details>
        {manualWarning && <p className="small" data-testid="manual-without-ey" id={title + '-manual-without-ey'}>{manualWarning}</p>}
        <button type="submit" className={studySurface ? 'btn' : 'btn secondary'} style={studySurface ? undefined : { minHeight: 44 }}
          aria-describedby={manualWarning ? title + '-manual-without-ey' : undefined}>{busy ? 'Сохранение…' : 'Сохранить замер'}</button>
        <details className="extraction-r2">
          <summary>DiFluid R2 по Bluetooth</summary>
          <fieldset style={{ border: 0, padding: 0, margin: 0, minInlineSize: 0 }} aria-label="Замер с DiFluid R2">
            {!r2Supported ? <p className="small">Здесь Bluetooth недоступен. Введите TDS вручную. На iPhone для подключения можно открыть BrewMate в Bluefy.</p> : <>
              <p className="small">Можно прикрепить только TDS. Для EY используются те же поля фактической дозы и массы напитка.</p>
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
                {r2Warning && <p className="small" data-testid="r2-without-ey" id={title + '-r2-without-ey'}>{r2Warning}</p>}
                <button type="button" className="btn secondary" style={{ minHeight: 44 }} aria-describedby={r2Warning ? title + '-r2-without-ey' : undefined} onClick={() => void attachR2()}>Прикрепить замер к этой чашке</button>
                <button type="button" className="btn secondary" style={{ minHeight: 44 }} onClick={showMasses}>Указать массы для EY</button>
                <button type="button" className="btn secondary" style={{ minHeight: 44 }} onClick={resetR2}>Отключить R2</button>
              </>}
            </>}
          </fieldset>
        </details>
      </fieldset>
      {studySurface && <button type="button" className="btn secondary" style={{ minHeight: 44 }}
        aria-expanded={true} aria-controls={title + '-form'} disabled={busy} onClick={collapse}>Свернуть</button>}
    </form>
    {draftActive && !busy && <button type="button" className="btn secondary" style={{ minHeight: 44 }}
      disabled={pendingDeletion} onClick={discard}>Сбросить черновик замера</button>}
    {error && <p ref={errorAlert} role="alert" tabIndex={-1}>{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {!studySurface && savedMeasurements}
  </section>
}
