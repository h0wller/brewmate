import { BagEntry } from './BagEntry'
import { hasBagUse } from './bagBackup'
import { MixInstruction } from './water/MixInstruction'
import { actualCupWater } from './brewlog/actualWater'
import { describeWater, supportsCupWater, supportsWaterPlan, waterSnapshot } from './water/profiles'
import './logView.css'
import { METHODS, type MethodKey } from './beans/engine'
import { canUseJournalMutation, withJournalMutation } from './journalMutation'
import { hasNoStoredExtractionRecords } from './extraction/storedHistoryReader'
import { navigate, registerDraftExitGuard } from './useRoute'
import { setJournalCupActivity } from './pwa/journalCupActivity'
import { hasMeasurementDraft, subscribeMeasurementDraft } from './extraction/measurementDraftActivity'
import { ManualCupMeasurement, type MeasurementStatus } from './extraction/ManualCupMeasurement'
import { V60Series } from './V60Series'
import { CupDecision, type ResumeTrial } from './CupDecision'
import type { BeanProfile, BrewLog, Recipe } from './types'
import { loadDialInProfiles, saveDialInProfile, profileFromRepeatableEvidence, findDialInProfile } from './beans/dialInProfile'
import type { GrindCheck } from './grind/store'
import { BREW_TASTES, TASTE_LABEL } from './brewlog/taste'
import { CurveChart } from './CurveChart'
import { fmtDate } from './brewlog/format'
import { formatGrind } from './grinders/grind'
import { SIZE_LABEL } from './grinders/size'
import { fmt } from './useBrewTimer'
import { readBrewTimerSeconds } from './brewlog/brewEvidence'
import { coveredStepStats, stepStats } from './brewlog/curve'
import { assessTrialOutcome, assessTrialRepeatability, assessTrialEvidenceConfidence, extraTrialChanges, findBestComparableBrew } from './beans/dialIn'
import { Fragment, useCallback, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type Ref } from 'react'
import { WATER_TDS_BAND_LABEL } from './water/tds'
import { hasCalculatedBrewLogFinalG, hasUserReportedBrewLogField, updateBrewLogWithProvenance } from './brewlog/provenance'
import { planValue, hasReadableSteps, repeatPlanFromLog } from './brewlog/repeatPlan'
import type { RepeatPlan } from './brewlog/repeatPlan'

function loggedMassLabel(log: BrewLog): string | undefined {
  if (typeof log.finalG !== 'number' || !Number.isFinite(log.finalG)) return undefined
  return hasCalculatedBrewLogFinalG(log)
    ? `Последняя точка графика веса: ${log.finalG} г`
    : `Сохранённая масса: ${log.finalG} г (источник не подтверждён)`
}

export function LogView({ log, preflightRef, sourceLog, history, beans, check, pendingDeletion = false, repeatPlanAvailable = true, doseTrialIntent = false, onChange, onBack, onRepeat, onCheckGrind, onDelete, onMakeTrial, resumeTrial, studyObservation }: {
  log: BrewLog
  sourceLog?: BrewLog
  history: BrewLog[]
  beans: BeanProfile[]
  check?: GrindCheck         // последний замер помола, привязанный к этой записи
  preflightRef?: Ref<() => string | undefined>
  pendingDeletion?: boolean
  repeatPlanAvailable?: boolean
  doseTrialIntent?: boolean
  onChange: (l: BrewLog) => boolean
  onBack: () => void
  onRepeat: (log: BrewLog, plan: RepeatPlan, seriesFrom?: BrewLog) => string | undefined
  onCheckGrind: () => void
  onDelete: (id: string) => boolean | Promise<boolean>
  resumeTrial?: ResumeTrial
  studyObservation?: (measurementSurface: boolean) => ReactNode
  onMakeTrial: (recipe: Recipe) => boolean | void
}) {
  const [provenanceWarning, setProvenanceWarning] = useState('')
  const [notesDraft, setNotesDraft] = useState<string | null>(null)
  const noteOwner = useRef({})
  const notePending = notesDraft !== null
  // Register before the next browser event; an empty failed note is still a draft.
  useLayoutEffect(() => {
    setJournalCupActivity(noteOwner.current, notePending ? 'note' : null)
  }, [notePending])
  useLayoutEffect(() => {
    const owner = noteOwner.current
    return () => setJournalCupActivity(owner, null)
  }, [])
  const measurementPending = useSyncExternalStore(subscribeMeasurementDraft, hasMeasurementDraft, hasMeasurementDraft)
  const [deleteWarning, setDeleteWarning] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const deleteInFlight = useRef(false)
  const measurement = useRef<(() => MeasurementStatus) | null>(null)
  const [blocked, setBlocked] = useState<{message: string}>()
  const clearBlocked = useCallback(() => setBlocked(undefined), [])
  const blockedAlert = useRef<HTMLParagraphElement>(null)
  useLayoutEffect(() => {
    if (blocked && !document.querySelector('dialog[open]')) blockedAlert.current?.focus()
  }, [blocked])
  const isDeleting = () => deleteInFlight.current
  const readDraft = () => {
    const status = measurement.current?.() ?? 'clean'
    if (deleteInFlight.current) return { busy: true, message: 'Дождитесь окончания удаления чашки.' }
    if (status === 'busy') return { busy: true, message: 'Дождитесь окончания сохранения замера.' }
    const note = notesDraft !== null
    if (status === 'clean' && !note) return
    const fields = status === 'clean' ? 'заметки' : note ? 'замера и заметки' : 'замера'
    const warning = status === 'uncertain' ? ' Сохранение замера не подтверждено. Проверьте историю чашки.' : ''
    return { busy: false, message: 'Сначала сохраните или сбросьте черновик ' + fields + '.' + warning,
      question: 'Выйти без сохранения черновика ' + fields + '?' + warning }
  }
  // Keep one warning on the cup, not stale errors on every command button.
  const preflight = () => {
    const draft = readDraft()
    if (draft) setBlocked({ message: draft.message })
    return draft?.message
  }
  useImperativeHandle(preflightRef, () => preflight)
  useLayoutEffect(() => {
    const unregister = registerDraftExitGuard('cup', () => {
      const draft = readDraft()
      return !draft || (!draft.busy && window.confirm(draft.question))
    })
    const warn = (event: BeforeUnloadEvent) => {
      if (!readDraft()) return
      event.preventDefault()
      event.returnValue = true
    }
    // Avoid a native leave listener on a clean cup. The live guard still
    // rechecks the measurement status and synchronous deletion lock.
    if (notePending || deleting || measurementPending || readDraft()) window.addEventListener('beforeunload', warn)
    return () => {
      unregister()
      window.removeEventListener('beforeunload', warn)
    }
  })
  const safeDeletionAvailable = canUseJournalMutation() || hasNoStoredExtractionRecords()
  const deleteEntry = async () => {
    if (deleteInFlight.current || !safeDeletionAvailable) return
    if (preflight()) return
    const name = typeof log.title === 'string' && log.title.trim() ? log.title.trim() : 'Без названия'
    if (!window.confirm(`Удалить чашку «${name}» из журнала? Это действие нельзя отменить.`)) return
    const originHash = window.location.hash
    deleteInFlight.current = true
    // This owner belongs to the operation, not the mounted view: deleting
    // can remove the view before the promise and journal navigation finish.
    const deleteOwner = {}
    setJournalCupActivity(deleteOwner, 'deletion')
    setDeleting(true)
    setDeleteWarning(false)
    let removed = false
    try {
      removed = await onDelete(log.id)
      if (!removed) setDeleteWarning(true)
    } finally {
      deleteInFlight.current = false
      setDeleting(false)
      clearBlocked()
      try {
        if (removed && window.location.hash === originHash) navigate({ name: 'journal' }, { replace: true })
      } finally { setJournalCupActivity(deleteOwner, null) }
    }
  }
  const [decisionRevision, setDecisionRevision] = useState(0)
  const [repeatError, setRepeatError] = useState<string>()
  const repeatPlan = repeatPlanAvailable ? repeatPlanFromLog(log) : undefined
  const massLabel = loggedMassLabel(log)
  const readableSteps = hasReadableSteps(log.steps)
  const planSeconds = readableSteps && log.steps.every(step => step.duration > 0)
    ? log.steps.reduce((sum, step) => sum + step.duration, 0) : 0
  const hasPlanTime = Number.isFinite(planSeconds) && planSeconds > 0
  const stepDescription = (index: number) => {
    const { note, valve } = log.steps[index]
    const action = note || `Шаг ${index + 1}`
    if (log.method !== 'hario-switch') return action
    const position = valve === 'open' ? 'открыт' : valve === 'closed' ? 'закрыт' : 'не указан'
    return `${action} · Клапан ${position} по плану`
  }
  const hasWeightTrace = Array.isArray(log.curve) && log.curve.length > 1
  const canCompareSteps = readableSteps && (!sourceLog || hasReadableSteps(sourceLog.steps))
  const stepHistory = history.filter(item => hasReadableSteps(item.steps))
  const reportedRating = hasUserReportedBrewLogField(log, 'rating') ? log.rating : undefined
  const reportedTaste = hasUserReportedBrewLogField(log, 'taste') ? log.taste : undefined
  const rawProvenanceVersion = (log as unknown as { provenance?: { version?: unknown } }).provenance?.version
  const unsupportedProvenanceVersion = log.provenance !== undefined && rawProvenanceVersion !== 1
  const sourceReportedRating = sourceLog && hasUserReportedBrewLogField(sourceLog, 'rating')
    ? sourceLog.rating : undefined
  const sourceReportedTaste = sourceLog && hasUserReportedBrewLogField(sourceLog, 'taste')
    ? sourceLog.taste : undefined
  const set = (p: Partial<BrewLog>): boolean => {
    if (pendingDeletion) return false
    const updated = updateBrewLogWithProvenance(log, p)
    if (updated === log) {
      setProvenanceWarning('Эта запись использует более новую версию происхождения данных. Изменение не сохранено, чтобы не перезаписать неизвестный формат. Обновите BrewMate перед редактированием.')
      return false
    }
    if (!onChange(updated)) {
      if (!Object.hasOwn(p, 'notes')) setProvenanceWarning('Изменение не сохранено. Повторите после проверки хранилища.')
      return false
    }
    setProvenanceWarning('')
    return true
  }
  // An empty string is a real draft. Retry only the note against the current
  // committed log, never a captured copy of the other fields.
  const saveNotes = (value: string) => {
    if (deleteInFlight.current || pendingDeletion) return
    clearBlocked()
    const saved = set({ notes: value })
    if (!saved) setJournalCupActivity(noteOwner.current, 'note')
    setNotesDraft(saved ? null : value)
  }
  const trialAssessment = canCompareSteps && log.trial ? assessTrialOutcome(sourceLog, log) : undefined
  const trialExtraChanges = canCompareSteps && log.trial && sourceLog ? extraTrialChanges(sourceLog, log) : []
  const referenceAssessment = canCompareSteps && log.reference ? assessTrialOutcome(sourceLog, log) : undefined
  const comparable = findBestComparableBrew(log, history, {
    grinderId: log.grind?.grinder?.id,
    roastDate: log.beanRoastDate,
    waterTdsBand: log.waterTdsBand,
  })
  const comparableMassLabel = comparable && loggedMassLabel(comparable)
  const repeatabilitySource = log.trial && sourceLog ? sourceLog : log
  const repeatability = canCompareSteps ? assessTrialRepeatability(repeatabilitySource, stepHistory) : undefined
  const evidenceConfidence = canCompareSteps && log.trial && sourceLog
    ? assessTrialEvidenceConfidence(sourceLog, stepHistory, log)
    : undefined
  const candidateProfile = evidenceConfidence ? profileFromRepeatableEvidence(log, evidenceConfidence) : undefined
  const [profiles, setProfiles] = useState(loadDialInProfiles)
  const [profileSaveError, setProfileSaveError] = useState('')
  const savedProfile = findDialInProfile(profiles, log.grind?.grinder?.id, log.method, {
    matchBean: true, beanId: log.beanId, matchRoastDate: true, roastDate: log.beanRoastDate,
    matchWaterTdsBand: true, waterTdsBand: log.waterTdsBand,
  })
  const relatedTrials = stepHistory.filter(item =>
    item.trial?.sourceLogId === log.id &&
    item.method === log.method &&
    item.waterTdsBand === log.waterTdsBand
  )

  const pickBean = (id: string) => {
    if (id === (log.beanId ?? '')) return // keep the existing historical snapshot
    const apply = () => {
      if (hasBagUse(log.id)) {
        setProvenanceWarning('Смена зерна недоступна. Проверь историю пачек. После учёта расхода зерно чашки изменить нельзя.')
        return
      }
      const b = beans.find(x => x.id === id)
      set({ beanId: b?.id, beanName: b ? (b.name || 'Без названия') : undefined,
        beanRoastDate: typeof b?.roastDate === 'string' ? b.roastDate || undefined : undefined })
    }
    // Browsers without Web Locks cannot write inventory. Keep legacy editing available there.
    if (!canUseJournalMutation()) return apply()
    void withJournalMutation(apply).catch(() => setProvenanceWarning('Журнал занят. Повтори выбор зерна.'))
  }

  /* если зерно удалили, запись всё равно показывает сохранённое имя */
  const beanKnown = !log.beanId || beans.some(b => b.id === log.beanId)
  // Keep the ref stable so edits do not move focus back to the heading.
  const [focusHeading] = useState(() => (heading: HTMLHeadingElement | null) => {
    if (!heading) return
    heading.focus()
    // WebKit can leave the prior page's scroll offset after a hash navigation.
    // Reveal a newly opened trial heading without resetting scroll on edits.
    if (log.trial && document.activeElement === heading) {
      const { top, bottom } = heading.getBoundingClientRect()
      if (top < 0 || bottom > window.innerHeight) {
        heading.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
      }
    }
  })

  const study = typeof document !== 'undefined' && document.documentElement.dataset.recipeStudy === 'recipe32'
  const guidedReceipt = !doseTrialIntent && !pendingDeletion && !unsupportedProvenanceVersion
    && (log.method === 'v60' || log.method === 'hario-switch' || log.method === 'moccamaster')
  const measurementSurface = study && guidedReceipt && !!repeatPlan
  const observation = studyObservation?.(measurementSurface)
  const compactTrialSource = study && doseTrialIntent && !!repeatPlan && !pendingDeletion && !unsupportedProvenanceVersion
    && !(log.rating !== undefined && reportedRating === undefined) && !(log.taste !== undefined && reportedTaste === undefined)
  const TrialSourceFrame = compactTrialSource ? 'details' : Fragment
  const timerRecorded = readBrewTimerSeconds(log) !== null
  const actualTimeKnown = Number.isFinite(log.durationS) && (log.durationS > 0 || timerRecorded)
  const sharedTimeScale = study && hasPlanTime && actualTimeKnown && log.durationS > 0
    ? Math.max(planSeconds, log.durationS) : undefined
  const timeTrack = (seconds: number) => sharedTimeScale !== undefined &&
    <dd className="study-receipt-track" aria-hidden="true"><i style={{width: `${seconds / sharedTimeScale * 100}%`}} /></dd>
  const timerReading = <div className="study-time-fact"><dt>{timerRecorded ? 'Время по таймеру' : 'Время в записи (не подтверждено)'}</dt><dd data-extended-time={study && actualTimeKnown && fmt(log.durationS).length > 5 ? '' : undefined}>{actualTimeKnown ? fmt(log.durationS) : '—'}</dd>{timeTrack(log.durationS)}</div>
  const plannedTime = hasPlanTime && <div className="study-time-plan"><dt>Время по плану</dt><dd data-extended-time={study && fmt(planSeconds).length > 5 ? '' : undefined}>{fmt(planSeconds)}</dd>{timeTrack(planSeconds)}</div>
  const methodLabel = typeof log.method === 'string' ? METHODS[log.method as MethodKey]?.label ?? log.method : 'Метод неизвестен'
  const exactIdentityTitle = study && typeof log.beanName === 'string' && typeof log.title === 'string' &&
    log.title.replace(/^(?:Проба · )+/, '') === `${log.beanName} · ${methodLabel}`
  const ratingGroup = <>
<div className="small" id="log-rating">Оценка</div>
        {log.rating !== undefined && reportedRating === undefined && (
          <div className="small" role="note">
            {unsupportedProvenanceVersion
              ? `Сохранённая оценка ${log.rating}/5 не учитывается: запись использует неподдерживаемую версию происхождения. Обновите BrewMate перед редактированием.`
              : `Сохранённая оценка ${log.rating}/5 имеет неизвестное происхождение и не участвует в анализе. Выбери оценку ниже, чтобы подтвердить её как свою отметку.`}
          </div>
        )}
        <div className="lotChips log-view-ratings" role="group" aria-labelledby="log-rating">
          {[1, 2, 3, 4, 5].map(n => (
            <button key={n} className={'chip' + (reportedRating === n ? ' on' : '')}
              aria-pressed={reportedRating === n} aria-label={`Оценка: ${n} из 5`}
              disabled={unsupportedProvenanceVersion || pendingDeletion}
              onClick={() => set({ rating: reportedRating === n ? undefined : n })}>
              {n} <span aria-hidden="true">★</span>
            </button>
          ))}
        </div>
  </>
  const notesFields = <>
        <label className="small" htmlFor="log-notes">Заметка о вкусе или следующей пробе</label>
        <textarea id="log-notes" rows={2} value={notesDraft ?? log.notes ?? ''} onChange={e => saveNotes(e.target.value)}
          disabled={pendingDeletion || deleting}
          placeholder="Например: прохладная чашка стала слаще" />
        {notesDraft !== null && (
          <div className="small">
            <div role="alert">Заметка не сохранена. Текст — черновик на этом экране; скопируйте его перед выходом или повторите сохранение.</div>
            <button className="btn secondary" disabled={pendingDeletion || deleting} onClick={() => saveNotes(notesDraft)}>Повторить сохранение заметки</button>
            <button type="button" className="btn secondary" disabled={deleting} onClick={() => {
              setNotesDraft(null)
              clearBlocked()
            }}>Сбросить черновик заметки</button>
          </div>
        )}
  </>
  // One secondary task: add a rating and/or note to the saved cup.
  // Never hide a provenance warning or unsaved note behind a closed control.
  const feedbackNeedsAttention = notesDraft !== null || (log.rating !== undefined && reportedRating === undefined)
  const feedbackSummary = (reportedRating !== undefined ? reportedRating + '/5' : 'без оценки') + (log.notes ? ' · есть заметка' : '')
  // Ordinary guided cups have one place to edit the saved record. Keep the
  // fallback on damaged, deleted, explicit trial and other-method records.
  const combinedFeedback = study && guidedReceipt && !!repeatPlan &&
    ['v60','hario-switch','moccamaster'].includes(repeatPlan.method)
  const optionalFeedback = study ? <details className="study-rating study-cup-feedback" open={feedbackNeedsAttention ? true : undefined}>
    <summary>Оценка и заметка <small>{feedbackSummary}</small></summary>
    {ratingGroup}
    {notesFields}
  </details> : notesFields
  const planFacts = <dl className={hasPlanTime ? "log-view-plan with-plan-time" : "log-view-plan"} aria-label="План и время">
      {study && timerReading}{study && plannedTime}
      <div><dt>Кофе по плану</dt><dd>{planValue(log, 'doseG', ' г') ?? '—'}</dd></div>
      <div><dt>Вода по плану</dt><dd>{planValue(log, 'waterG', ' г') ?? '—'}</dd></div>
      {!study && plannedTime}{!study && timerReading}
    </dl>
  return (
    <div className="log-view">
      <button className="back" onClick={onBack}>← Журнал</button>
      <h1 tabIndex={-1} ref={focusHeading}>{typeof log.title === 'string' ? log.title : 'Запись журнала'}</h1>
      <p className="log-view-meta">
        {fmtDate(log.startedAt)}{!exactIdentityTitle && ' · '}{!exactIdentityTitle && <span>{methodLabel}{typeof log.beanName === 'string' && log.beanName && ' · ' + log.beanName}</span>}
      </p>
      {log.trial && <p className="log-view-meta">Исходная чашка: {sourceLog?.title ?? 'запись недоступна'}.</p>}
      {provenanceWarning && <div className="small" role="alert">{provenanceWarning}</div>}
      {pendingDeletion
        ? <div className="small" role="alert">Метка удаления сохранена, но запись ещё осталась в журнале. При синхронизации она может быть удалена. Повторите удаление после проверки хранилища.</div>
        : deleteWarning && <div className="small" role="alert">Удаление не выполнено. Запись оставлена в журнале.</div>}

      <TrialSourceFrame {...(compactTrialSource ? {className: 'study-trial-source', ...(notesDraft !== null ? {open: true} : {})} : {})}>
      {compactTrialSource && <summary>Запись и оценка исходной чашки</summary>}
      {!guidedReceipt && planFacts}
      {!guidedReceipt && observation}
      <section className="log-view-section" aria-labelledby="log-tasting">
        <h2 id="log-tasting">Как получилась чашка?</h2>
        {!study && !guidedReceipt && ratingGroup}

        <div className="small" id="log-taste">Вкус</div>
        {log.taste !== undefined && reportedTaste === undefined && (
          <div className="small" role="note">
            {unsupportedProvenanceVersion
              ? `Сохранённая отметка «${TASTE_LABEL[log.taste]}» не учитывается: запись использует неподдерживаемую версию происхождения. Обновите BrewMate перед редактированием.`
              : `Сохранённая отметка «${TASTE_LABEL[log.taste]}» имеет неизвестное происхождение и не участвует в анализе. Выбери вкус ниже, чтобы подтвердить его как свою отметку.`}
          </div>
        )}
        <div className="lotChips log-view-tastes" role="group" aria-labelledby="log-taste">
          {BREW_TASTES.map(t => (
            <button key={t} className={'chip' + (reportedTaste === t ? ' on' : '')} aria-pressed={reportedTaste === t}
              disabled={unsupportedProvenanceVersion || pendingDeletion}
              onClick={() => set({ taste: reportedTaste === t ? undefined : t })}>
              {TASTE_LABEL[t]}
            </button>
          ))}
        </div>

        {!guidedReceipt && optionalFeedback}
      </section>
      </TrialSourceFrame>

      {!pendingDeletion && (repeatPlan
        ? <CupDecision preflight={preflight} doseTrialIntent={doseTrialIntent} resumeTrial={resumeTrial} log={log} history={history} plan={repeatPlan} onMakeTrial={onMakeTrial}
            onDecisionChange={() => setDecisionRevision(revision => revision + 1)}
            onSave={(cup = log) => {
              const selected = repeatPlanFromLog(cup)
              if (selected) setRepeatError(onRepeat(cup, selected))
            }}
            feedback={combinedFeedback ? {content:<>{ratingGroup}{notesFields}</>,summary:feedbackSummary,forceOpen:feedbackNeedsAttention} : undefined} />
        : <div className="small">План записи неполный или повреждён — повтор недоступен.</div>)}
      <div role="status" className={repeatError ? 'small' : undefined}>{repeatError}</div>
      {guidedReceipt && !combinedFeedback && <section className="log-view-optional-feedback log-view-section" aria-label="Дополнительная оценка чашки">
        {!study && ratingGroup}
        {optionalFeedback}
      </section>}

      {guidedReceipt && planFacts}

      {blocked && <p ref={blockedAlert} role="alert" tabIndex={-1} className="small">{blocked.message}</p>}
      {measurementSurface && observation}
      {measurementSurface
        ? <ManualCupMeasurement key={JSON.stringify([log.id, log.createdAt, log.startedAt])} cup={log} statusRef={measurement} onDraftChange={clearBlocked} isDeleting={isDeleting} pendingDeletion={pendingDeletion || deleting}
            studySurface onSaved={() => setDecisionRevision(revision => revision + 1)} />
        : <details className="log-view-disclosure">
          <summary>Измерения TDS и EY</summary>
          <div className="log-view-disclosure-body">
            {guidedReceipt && observation}
            <ManualCupMeasurement key={JSON.stringify([log.id, log.createdAt, log.startedAt])} cup={log} statusRef={measurement} onDraftChange={clearBlocked} isDeleting={isDeleting} pendingDeletion={pendingDeletion || deleting}
              onSaved={() => setDecisionRevision(revision => revision + 1)} />
          </div>
        </details>}

      {log.method === 'v60' && !pendingDeletion && !doseTrialIntent &&
        <V60Series log={log} history={history} beans={beans} decisionRevision={decisionRevision} onRepeat={onRepeat} />}
      {supportsWaterPlan(log.method) && waterSnapshot(log.waterPlan) && <>
        <p style={{ overflowWrap: 'anywhere' }}>Плановая вода · {describeWater(log.waterPlan)}</p>
        <MixInstruction water={log.waterPlan} label="Как приготовить воду по плану" />
      </>}
      {supportsCupWater(log.method) && <p style={{ overflowWrap: 'anywhere' }}>Вода чашки · {describeWater(actualCupWater(log))}</p>}
      {supportsCupWater(log.method) && <MixInstruction water={actualCupWater(log)} label="Как приготовить воду чашки" />}

      {(repeatability && !log.trial && !log.reference && relatedTrials.length > 0 ||
        comparable || log.reference || candidateProfile || canCompareSteps && log.trial) && (
        <details className="log-view-disclosure">
          <summary>Разбор чашки</summary>
          <div className="log-view-disclosure-body">
            {repeatability && !log.trial && !log.reference && relatedTrials.length > 0 && (
              <div className="log-view-finding">
                <b>Повторяемость настройки</b>
                <div className="small">
                  {repeatability.trials} проб с сенсорными отметками · положительных {repeatability.positive} · ухудшений {repeatability.worse} · без ясного сигнала {repeatability.unchanged}.
                </div>
                <div><b>{repeatability.status === 'repeatable-signal' ? 'Повторяемый практический сигнал (эвристика BrewMate)' : repeatability.status === 'promising' ? 'Перспективный, но не окончательный' : repeatability.status === 'inconsistent' ? 'Результат пока нестабилен' : 'Недостаточно проб'}</b></div>
                <div>{repeatability.summary}</div>
              </div>
            )}

            {comparable && (
              <div className="log-view-finding">
                <b>Удачная чашка для этого зерна и метода</b>
                <div className="small">
                  Исторический ориентир: {fmtDate(comparable.startedAt)} · оценка {comparable.rating}/5 · отмечен баланс.
                </div>
                <div>
                  {comparable.doseG} г кофе / {comparable.waterG} г воды · {comparable.tempC} °C
                  {comparable.grind ? ` · ${formatGrind(comparable.grind, { withGrinder: true })}` : ''}
                </div>
                <div className="small">
                  Время {fmt(comparable.durationS)}
                  {comparableMassLabel ? ` · ${comparableMassLabel}` : ''}.
                  Это прошлый удачный результат, а не гарантия для другой партии или степени свежести.
                </div>
              </div>
            )}

            {log.reference && (
              <div className="log-view-finding">
                <b>Рецепт на основе исторической чашки</b>
                <div className="small">
                  Исходная чашка: {sourceLog?.title ?? 'запись недоступна'} · оценка при выборе: {log.reference.sourceRating}/5.
                </div>
                {sourceLog && repeatPlan && (
                  <div>
                    Ориентир: {sourceLog.doseG} г / {sourceLog.waterG} г · {sourceLog.tempC} °C
                    {' → '}
                    Сейчас: {log.doseG} г / {log.waterG} г · {log.tempC} °C
                  </div>
                )}
                {referenceAssessment && (
                  <div style={{ marginTop: 8 }}>
                    <b>{referenceAssessment.verdict === 'promising' ? 'Положительный сигнал' : referenceAssessment.verdict === 'worse' ? 'Возможное ухудшение' : referenceAssessment.verdict === 'mixed' ? 'Нет заметного изменения' : 'Пока недостаточно данных'}</b>
                    <div>{referenceAssessment.summary}</div>
                    {referenceAssessment.evidence.map((item, i) => <div className="small" key={i}>• {item}</div>)}
                  </div>
                )}
              </div>
            )}

            {candidateProfile && (
              <div className="log-view-finding">
                <b>Практический повторяемый сигнал: профиль можно сохранить</b>
                <div className="small">
                  Сохранение допускается строгой эвристикой BrewMate: {candidateProfile.positiveTrials} сбалансированных проб из {candidateProfile.totalTrials}, с близкими оценками.
                  Профиль сохраняется отдельно от ручной калибровки и привязан к зерну «{candidateProfile.beanName ?? candidateProfile.beanId}» и дате обжарки {candidateProfile.roastDate}.
                </div>
                <div>
                  {candidateProfile.doseG} г кофе / {candidateProfile.waterG} г воды · {candidateProfile.tempC} °C
                  {candidateProfile.grindSize ? ` · ${SIZE_LABEL[candidateProfile.grindSize]}` : ''}
                  {candidateProfile.grinderSetting ? ` · ${candidateProfile.grinderSetting}` : ''}
                </div>
                <button className="btn" onClick={() => {
                  if (!saveDialInProfile(candidateProfile)) {
                    setProfileSaveError('Не удалось сохранить профиль на этом устройстве. Повторите попытку или скачайте резервную копию.')
                    return
                  }
                  setProfiles(loadDialInProfiles())
                  setProfileSaveError('')
                }}>
                  {savedProfile?.sourceLogId === log.id ? 'Обновить сохранённый профиль' : 'Сохранить как профиль кофемолка × метод'}
                </button>
                {profileSaveError && <div className="small" role="alert">{profileSaveError}</div>}
                <div className="small">Это эвристический снимок конкретной серии проб, а не статистическое или причинное доказательство и не универсальный рецепт. Он не изменяет ручную калибровку кофемолки и не применяется автоматически к другим партиям.</div>
              </div>
            )}

            {canCompareSteps && log.trial && (
              <div className="log-view-finding">
                <b role="heading" aria-level={3}>{!sourceLog ? 'Проба' : trialExtraChanges.length > 0 ? 'Проба с несколькими изменениями' : 'Контролируемая проба'}</b>
                <div className="small">
                  {trialExtraChanges.length > 0
                    ? <>Заявленный параметр: {log.trial.variable === 'dose' ? 'доза кофе' : 'крупность помола'}. Дополнительно изменено: {trialExtraChanges.map(change => change.label).join(', ')}. Результат нельзя приписать одному изменению.</>
                    : <>Проверяемый параметр: {log.trial.variable === 'dose' ? 'доза кофе' : 'крупность помола'}.</>}
                </div>
                {sourceLog && (
                  <div>
                    Было: {sourceReportedTaste
                      ? TASTE_LABEL[sourceReportedTaste]
                      : sourceLog.taste
                        ? `${TASTE_LABEL[sourceLog.taste]} (происхождение неизвестно)`
                        : 'вкус не отмечен'}
                    {sourceReportedRating !== undefined
                      ? ` · оценка ${sourceReportedRating}/5`
                      : sourceLog.rating !== undefined
                        ? ` · сохранённая оценка ${sourceLog.rating}/5 (не учтена в анализе)`
                        : ''}
                    {' → '}
                    Сейчас: {reportedTaste
                      ? TASTE_LABEL[reportedTaste]
                      : log.taste
                        ? `${TASTE_LABEL[log.taste]} (происхождение неизвестно)`
                        : 'вкус не отмечен'}
                    {reportedRating !== undefined
                      ? ` · оценка ${reportedRating}/5`
                      : log.rating !== undefined
                        ? ` · сохранённая оценка ${log.rating}/5 (не учтена в анализе)`
                        : ''}
                  </div>
                )}
                {evidenceConfidence && (
                  <div className="small" style={{ marginTop: 8 }}>
                    <b>Уровень доказательности: {evidenceConfidence.status === 'repeatable' ? 'повторяемый сигнал' : evidenceConfidence.status === 'preliminary' ? 'предварительный сигнал' : 'гипотеза'}</b>
                    <div>{evidenceConfidence.ratedTrials} чашек с оценкой и отметкой вкуса · баланс: {evidenceConfidence.balancedTrials}
                      {evidenceConfidence.meanRating !== undefined ? ` · средняя оценка ${evidenceConfidence.meanRating}/5` : ''}
                      {evidenceConfidence.ratingRange ? ` · диапазон ${evidenceConfidence.ratingRange[0]}–${evidenceConfidence.ratingRange[1]}/5` : ''}.
                    </div>
                    <div>{evidenceConfidence.summary}</div>
                  </div>
                )}
                {trialAssessment && (
                  <div style={{ marginTop: 8 }}>
                    <b>{trialAssessment.verdict === 'promising' ? 'Положительный сигнал' : trialAssessment.verdict === 'worse' ? 'Возможное ухудшение' : trialAssessment.verdict === 'mixed' ? 'Нет заметного изменения' : 'Пока недостаточно данных'}</b>
                    <div>{trialAssessment.summary}</div>
                    {trialAssessment.evidence.map((item, i) => <div className="small" key={i}>• {item}</div>)}
                  </div>
                )}
                <div className="small">Время и показания весов фиксируются как контекст, а не как оценка вкуса. Повтори удачную пробу, прежде чем считать настройку устойчивой.</div>
              </div>
            )}

          </div>
        </details>
      )}

      {!pendingDeletion && log.beanId && beanKnown &&
        <BagEntry key={log.beanId} log={log} beanName={beans.find(b=>b.id===log.beanId)?.name || 'Зерно чашки'} />}
      <details className="log-view-disclosure">
        <summary>Детали заваривания</summary>
        <div className="log-view-disclosure-body">
          {planValue(log, 'tempC', ' °C') && <div>Температура по плану: {planValue(log, 'tempC', ' °C')}</div>}
          {log.grind && <div>Помол: {formatGrind(log.grind, { withGrinder: true })}</div>}
          {log.waterTdsBand && <div className="small">Вода: {WATER_TDS_BAND_LABEL[log.waterTdsBand]} (выбранная категория, не замер)</div>}
          {massLabel && <div className="small">{massLabel}</div>}
          <label className="small" htmlFor="log-bean">Зерно</label>
          <select id="log-bean" className="select" value={log.beanId ?? ''} disabled={pendingDeletion} onChange={e => pickBean(e.target.value)}>
            <option value="">— не выбрано —</option>
            {!beanKnown && <option value={log.beanId}>{log.beanName ?? 'удалённое зерно'} (удалено)</option>}
            {beans.map(b => <option key={b.id} value={b.id}>{b.name || 'Без названия'}</option>)}
          </select>

          {readableSteps && hasWeightTrace && log.curve &&
            <CurveChart curve={log.curve} steps={log.steps} durationS={log.durationS} />}

          {readableSteps && hasWeightTrace && log.curve && (
            <>
              <table className="log-step-table">
                <caption>Шаги заваривания</caption>
                <thead><tr>
                  <th scope="col">Шаг</th>
                  <th scope="col">План</th>
                  <th scope="col">По весам <small>оценка</small></th>
                </tr></thead>
                <tbody>
                  {coveredStepStats(log.curve, log.steps).map(st => (
                    <tr key={st.index}>
                      <th scope="row">{stepDescription(st.index)}<small>{fmt(st.end)}</small></th>
                      <td className="log-step-plan"><span>{Math.round(st.planG)} г</span><small>{st.planRate.toFixed(1)} г/с</small></td>
                      <td className="log-step-observed">{st.actualG === null || st.actualRate === null
                        ? <span className="small">Нет данных</span>
                        : <><span>{Math.round(st.actualG)} г</span><small>{st.actualRate.toFixed(1)} г/с</small></>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="small log-step-help">Изменение веса · средняя скорость. «Нет данных» означает недостаточно показаний, а не нулевой вес.</p>
            </>
          )}

          {!hasWeightTrace && repeatPlan && (
            <section aria-label="Шаги по плану" className="log-view-planned-steps">
              <h3>Шаги по плану</h3>
              <p className="small">Показаний весов нет. Ниже только план этой чашки.</p>
              <ol>
                {stepStats([], repeatPlan.steps).map(step => (
                  <li key={step.index}>
                    <span>{stepDescription(step.index)}</span>
                    <span className="small">
                      {fmt(step.start)} → {fmt(step.end)} · {repeatPlan.steps[step.index].pourTo} г воды к концу шага
                    </span>
                  </li>
                ))}
              </ol>
            </section>
          )}

          <button className="btn secondary" onClick={onCheckGrind}>📷 Проверить помол по фото</button>

          {check && (
            <div className="small" style={{ marginTop: 0 }}>
              Замер помола: настройка {check.setting}, типичный размер ≈ {check.d50} мкм
            </div>
          )}
        </div>
      </details>

      <div className="log-view-record-actions">
        {!safeDeletionAvailable && <p className="small" role="status">Этот браузер не поддерживает безопасное удаление чашки. Журнал и резервная копия остаются доступны.</p>}
        <button type="button" className="btn danger" disabled={deleting || !safeDeletionAvailable} onClick={() => void deleteEntry()}>{deleting ? 'Удаление…' : 'Удалить запись'}</button>
      </div>
    </div>
  )
}
