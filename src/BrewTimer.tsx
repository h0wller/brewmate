import { sameWaterRecord } from './brewlog/waterTrial'
import { MixInstruction } from './water/MixInstruction'
import { actualCupWater } from './brewlog/actualWater'
import { describeWater, loadWaterProfiles, SIMPLE_WATER_OPTIONS, supportsCupWater, supportsWaterPlan, waterSnapshot } from './water/profiles'
import { fmtDate } from './brewlog/format'
import { switchPlanSummary } from './brewlog/compare'
import { isRepeatOf, trialSource } from './brewlog/cupDecision'
import { repeatWaterContext } from './brewlog/repeatWater'
import { isSharedCopy } from './planOrigin'
import { v60WaterHint } from './recipeScale'
import { planValue } from './brewlog/repeatPlan'
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { BrewLog, LogDraft, Recipe } from './types'
import { fmt, useBrewTimer } from './useBrewTimer'
import './brewTimer.css'
import { GuidedTimerDial } from './GuidedTimerDial'
import { switchActionNote } from './switchActionNote'
import { LivingEnsoCue } from './companion/LivingEnsoCue'
import { Icon } from './ui/shell/Icon'
import { ScaleChip } from './ScaleChip'
import { LiveBrewChart } from './LiveBrewChart'
import { finalWeight } from './brewlog/curve'
import { moccamasterModeForPlan } from './moccamasterPlan'
import { starter } from './recipeStart'
import { downloadText } from './download'
import { activeBrewSessionKey } from './brewlog/activeSession'
import { largestClosedPour } from './brewlog/switchCapacity'

// Step notes are part of the persisted plan. Positive targets alone cannot
// distinguish a manual prewet from an edited standard machine cycle.
const dripNotes = starter('drip').steps.map(step => step.note)
const valveCue = (state: unknown) =>
  state === 'open' ? 'Клапан: открой вручную' : state === 'closed' ? 'Клапан: закрой вручную' : 'Клапан: положение не указано'


function availableWater() {
  try { return loadWaterProfiles() } catch { return null }
}

export function BrewTimer({ recipe, onLog, checkGrinder, history, onEditDose, planDetails }: {
  onEditDose?: () => void
  planDetails?: ReactNode
  recipe: Recipe
  history?: BrewLog[]
  checkGrinder?: () => boolean
  onLog?: (d: LogDraft, entryId?: string) => boolean
}) {
  const {
    status, elapsed, total, stepIndex,
    liveG, setLiveReading, flow, liveTrace, liveStatus, getCurve, getWater, restored, draftUnsaved, lockState, canControl, blockedDraft, lockAllowsControl,
    start, pause, resume, finish, reset, discardBlockedDraft, entryId, prepareRecord, gapS, confirmDuration,
  } = useBrewTimer(recipe)
  const gapEstimate = gapS === null ? '' : `≈${Math.round(gapS)} с`
  const [actionError, setActionError] = useState('')
  const recording = useRef(false)
  const isV60 = recipe.method === 'v60'
  const isMoccamaster = recipe.method === 'moccamaster'
  const showLiveChart = isV60 || recipe.method === 'hario-switch'
  const saveAfterPlan = isV60 && !!onLog && status === 'run' && elapsed >= total
  const finishAfterPlan = (showLiveChart || isMoccamaster) && status === 'run' && elapsed >= total && !saveAfterPlan
  // The journal writer rechecks persisted storage; this only chooses the label.
  const alreadyRecorded = !!entryId && !!history?.some(cup => cup.id === entryId
    && cup.recipeId === recipe.id && cup.method === recipe.method && cup.durationS === Math.round(elapsed))

  const canRecordWater = supportsCupWater(recipe.method)
  const [profiles, setProfiles] = useState(() => canRecordWater ? availableWater() : [])
  const [waterChoice, setWaterChoice] = useState('')
  const profileNameCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const profile of profiles ?? []) counts.set(profile.name, (counts.get(profile.name) ?? 0) + 1)
    return counts
  }, [profiles])
  const sourceCup = canRecordWater && status === 'idle' && history
    ? trialSource({ recipeId: recipe.id }, history) : undefined
  const closedPour = recipe.method === 'hario-switch' && status === 'idle' ? largestClosedPour(recipe) : 0
  const planned = supportsWaterPlan(recipe.method) ? waterSnapshot(recipe.waterPlan) : undefined
  const previous = sourceCup ? actualCupWater(sourceCup) : undefined
  const sourceRepeatWater = (() => {
    try { return sourceCup && isRepeatOf(recipe.id, sourceCup) ? repeatWaterContext(sourceCup) : undefined }
    catch { return undefined }
  })()
  const startCup = () => {
    recording.current = false
    if (!waterChoice) return start()
    if (waterChoice === 'plan' || waterChoice === 'previous') {
      const explicit = waterChoice === 'plan' ? planned : previous
      if (!(explicit?.mix || explicit?.massMix)) {
        setActionError('Смесь недоступна. Выбери воду заново.')
        return
      }
      start(explicit)
      setWaterChoice('')
      return
    }
    const simple = SIMPLE_WATER_OPTIONS.find(([key]) => waterChoice === 'type:' + key)
    if (simple) {
      start({ name: simple[1] })
      setWaterChoice('')
      return
    }
    const match = (profile: { id: string }) => waterChoice === 'profile:' + profile.id
    const fresh = availableWater()
    const selected = waterSnapshot(fresh?.find(match))
    const shown = waterSnapshot(profiles?.find(match))
    if (!selected || JSON.stringify(selected) !== JSON.stringify(shown)) {
      setProfiles(fresh)
      setWaterChoice('')
      setActionError('Профиль воды изменился или недоступен. Выбери воду заново или начни без неё.')
      return
    }
    start(selected)
    setWaterChoice('')
  }

  // A held keyboard gesture belongs to the action visible at keydown, not
  // a new action displayed when the same native button is reused.
  const primaryAction = saveAfterPlan ? 'finish-and-save' : finishAfterPlan ? 'finish' : status === 'done' ? (onLog ? 'save' : 'reset') : status
  const spacePress = useRef<{ action: typeof primaryAction; button: HTMLButtonElement } | null>(null)
  const primaryButton = useRef<HTMLButtonElement>(null)

  // A native focused node does not automatically scroll again when the
  // completion banner moves it under the fixed navigation. Re-expose it
  // only when it already owns focus and its center is obstructed.
  useLayoutEffect(() => {
    const button = primaryButton.current
    if (!canControl || !button || document.activeElement !== button) return
    const rect = button.getBoundingClientRect()
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
    if (hit !== button && !button.contains(hit)) {
      button.scrollIntoView({ block: 'center', inline: 'nearest' })
    }
  }, [primaryAction, canControl])



  /* Сначала приложение должно подтвердить запись BrewLog, только потом удаляем локальный draft. */
  const logBrew = () => {
    if (recording.current) return
    const unconfirmed = 'Сначала подтвердите длительность заваривания.'
    const record = prepareRecord()
    if (record === null) {
      if (gapS !== null) { setActionError(unconfirmed); return }
      setActionError('Не удалось зафиксировать время в черновике. Чашка не записана.')
      return
    }
    recording.current = true
    const curve = getCurve()
    const water = canRecordWater ? getWater() : undefined
    const waterTrialTarget = recipe.method === 'v60' ? waterSnapshot(recipe.waterTrialTarget) : undefined
    // A paused cup can still be recorded after a profile change. Keep the plan
    // but do not assert that the original grinder was used.
    const grind = checkGrinder && !checkGrinder() && recipe.grind?.grinder
      ? { ...recipe.grind, grinder: { ...recipe.grind.grinder, profileId: undefined } }
      : recipe.grind
    const saved = onLog?.({
      recipeId: recipe.id,
      trial: recipe.trial,
      reference: recipe.reference,
      beanId: recipe.beanId,
      beanRoastDate: recipe.beanRoastDate,
      waterTdsBand: recipe.waterTdsBand,
      ...(planned ? { waterPlan: planned } : {}),
      ...(water ? { waterSnapshot: water } : {}),
      ...(waterTrialTarget ? { waterTrialTarget } : {}),
      title: recipe.title,
      method: recipe.method,
      doseG: recipe.doseG,
      waterG: recipe.waterG,
      tempC: recipe.tempC,
      grind,
      steps: recipe.steps,
      durationS: Math.round(record.elapsed),
      finalG: finalWeight(curve),
      curve: curve.length ? curve : undefined,
    }, record.entryId)

    if (!saved) {
      recording.current = false
      setActionError('Не удалось сохранить чашку в журнал. Черновик заваривания оставлен — повторите попытку после проверки хранилища.')
      return
    }

    if (!reset()) {
      recording.current = false
      setActionError('Чашка записана в журнал, но не удалось удалить локальный черновик. Проверьте предупреждение о хранилище перед повторной записью.')
      return
    }
    setActionError('')
  }

  const resetTimer = () => {
    if (status !== 'idle' && !window.confirm('Сбросить заваривание? Черновик, время и кривая весов будут удалены. Записи журнала не изменятся.')) return
    if (!reset()) {
      setActionError('Не удалось удалить черновик заваривания. Таймер не сброшен, чтобы не потерять данные.')
      return
    }
    setActionError('')
  }

  const ends = recipe.steps.reduce<number[]>((acc, s) => [...acc, (acc.at(-1) ?? 0) + s.duration], [])
  // Recognize the generated layouts only: [0,T,T] or [0,P,T,T].
  // A changed target must not move the tank cue into the automatic cycle.
  const [setup, second, third] = recipe.steps
  const automaticDrip = recipe.method === 'drip' && setup?.pourTo === 0 && recipe.steps.length >= 3
  const machine = recipe.method === 'moccamaster' || automaticDrip
  const matchesNotes = (notes: (string | undefined)[]) => recipe.steps.length === notes.length &&
    recipe.steps.every((step, index) => step.note?.trim() === notes[index])
  const moccMode = isMoccamaster ? moccamasterModeForPlan(recipe.steps, recipe.waterG) : undefined
  const standard = moccMode === 'standard' || (automaticDrip && matchesNotes(dripNotes) &&
    second.pourTo > 0 && second.pourTo === third.pourTo)
  const prewet = moccMode === 'manual-prewet'
  const tankIndex = prewet ? 2 : standard ? 1 : -1
  const ambiguousMachineSteps = machine && tankIndex < 0
  const rows = recipe.steps.map((s, i) => {
    const previous = recipe.steps[i - 1]?.pourTo ?? 0
    const manual = machine ? prewet && i === 1 : recipe.method !== 'french' || i === 0
    const tankG = machine && i === tankIndex ? Math.max(0, recipe.waterG - previous) : 0
    return { ...s, end: ends[i], i, pour: manual && s.pourTo > previous, tankG: Number(tankG.toFixed(2)) }
  })
  const cur = rows[stepIndex]
  /* план скорости вливания на текущем шаге, г/с */
  const planRate = cur?.pour && cur.duration > 0
    ? (cur.pourTo - (cur.i > 0 ? rows[cur.i - 1].pourTo : 0)) / cur.duration
    : 0

  const study = typeof document !== 'undefined' && document.documentElement.dataset.recipeStudy === 'recipe32'
  // прогресс по граммам, если подключены весы
  const inProgress = status === 'run' || status === 'pause'
  const beyondPlan = (showLiveChart || isMoccamaster) && inProgress && elapsed >= total
  const byWeight = inProgress && !beyondPlan && liveG !== null && cur?.pour && cur.pourTo > 0
  const progressPct = byWeight
    ? Math.min(100, Math.max(0, (liveG / cur.pourTo) * 100))
    : total ? Math.min(100, (elapsed / total) * 100) : 0

  const ensoClock = study && (showLiveChart || isMoccamaster)
  const previousStatus = useRef(status)
  // Starting from a scrolled optional-water section should reveal the
  // actual clock and action, without jumping on every tick or on recovery.
  useLayoutEffect(() => {
    const justStarted = previousStatus.current === 'idle' && status === 'run'
    previousStatus.current = status
    if (ensoClock && justStarted) window.scrollTo(0, 0)
  }, [ensoClock, status])
  const cueAnchor = useRef<HTMLDivElement>(null)
  const cueScene = !canControl || status === 'pause' ? '' : status === 'done' ? 'save' : beyondPlan ? 'finish' : 'step'+stepIndex
  const timePct = total > 0 ? Math.min(100, Math.max(0, elapsed / total * 100)) : 0
  const machineAction = isMoccamaster && tankIndex >= 0 && cur
    ? cur.i === 0 ? 'Подготовь фильтр и кофе'
      : cur.i === tankIndex ? 'Налей воду в резервуар'
      : prewet && cur.i === 1 ? 'Предсмочи кофе вручную'
      : 'Включи Moccamaster'
    : undefined

  // Keep the optional water selector available before pressing Start, but
  // separate it from the immediate brewing action. Capacity remains a
  // visible pre-start safety note; it is deliberately not in a disclosure.
  const optionalWater = canControl && status === 'idle' && canRecordWater ? (
    <>
          {sourceCup && <p className="small" style={{ overflowWrap: 'anywhere' }}>
            Исходная чашка · {typeof sourceCup.title === 'string' && sourceCup.title.trim() || 'Без названия'}
            {Number.isFinite(sourceCup.startedAt) && sourceCup.startedAt > 0 && ' · ' + fmtDate(sourceCup.startedAt)}
          </p>}
          {sourceCup && recipe.method === 'hario-switch' && <p className="small" style={{ overflowWrap: 'anywhere' }}>{switchPlanSummary(sourceCup, recipe)}</p>}
          {sourceCup && <p>Вода исходной чашки · {describeWater(previous)}</p>}
          {sourceRepeatWater?.kind === 'planned-only' && sameWaterRecord(planned, sourceRepeatWater.planned) && <p className="small">Фактическая вода исходной чашки неизвестна. Повтор использует плановую воду.</p>}
          {sourceRepeatWater?.kind === 'unconfirmed' && sameWaterRecord(planned, sourceRepeatWater.planned) && <p className="small">Недостаточно данных, чтобы сопоставить плановую воду и воду исходной чашки. Для повтора сохранена плановая вода.</p>}
          {sourceCup && <MixInstruction water={previous} label="Как приготовить воду исходной чашки" />}
          <label>Вода для этой чашки (необязательно)
            <select className="select" style={{ display: 'block', width: '100%', minHeight: 44, color: 'var(--bmux-text)' }}
              value={waterChoice} onChange={event => { setWaterChoice(event.currentTarget.value); setActionError('') }}>
              <option value="">Не указывать</option>
              {(planned?.mix || planned?.massMix) && <option value="plan">Смесь по плану · {planned.name}</option>}
              {(previous?.mix || previous?.massMix) && !sameWaterRecord(planned, previous) &&
                <option value="previous">Смесь исходной чашки · {previous.name}</option>}
              {!!profiles?.length && <optgroup label="Сохранённые профили">
                {profiles.map(p => <option key={p.id} value={'profile:' + p.id}>
                  {profileNameCounts.get(p.name) === 1 ? p.name : describeWater(p)}
                </option>)}
              </optgroup>}
              <optgroup label="Без данных о составе">
                {SIMPLE_WATER_OPTIONS.map(([key, label]) => <option key={key} value={'type:' + key}>{label}</option>)}
              </optgroup>
            </select>
          </label>
          {profiles === null && <p className="small">Профили воды не загрузились. Можно указать только тип воды.</p>}
</>
  ) : null
  const waterHint = canControl && status === 'idle' && onEditDose && !isSharedCopy(recipe) && v60WaterHint(recipe)
  const capacityNotice = canControl && status === 'idle' && recipe.method === 'hario-switch' ? (
    <>
          {closedPour !== 0 && <div role="note" aria-label="Вместимость Switch">
            <p className="small">
              {closedPour === undefined ? 'Объём залива при закрытом клапане неизвестен.' : <>
                При закрытом клапане — <strong>{closedPour.toLocaleString('ru-RU')} г воды</strong>.
              </>} {ensoClock ? <>Проверьте вместимость: {planValue(recipe, 'doseG', ' г кофе') ?? 'кофе'} + запас до края.</>
                : <>Проверьте вместимость воронки с учётом {planValue(recipe, 'doseG', ' г кофе') ?? 'кофе'} и запаса до края.</>}
            </p>
            {onEditDose && <button className="chip" onClick={onEditDose}>Изменить дозу</button>}
          </div>}
</>
  ) : null
  const timerFacts = <div className="timer-facts">
          <span>{!ensoClock && <Icon name="bean" />}{planValue(recipe, 'doseG', ' г кофе') ?? 'Доза не указана'}</span>
          <span>{!ensoClock && <Icon name="water" />}{planValue(recipe, 'waterG', ' г воды') ?? 'Вода не указана'}</span>
          <span>{!ensoClock && <Icon name="heat" />}{planValue(recipe, 'tempC', ' °C') ?? 'Температура не указана'}{recipe.method === 'moccamaster' && planValue(recipe, 'tempC', ' °C') && ' · ориентир'}</span>
        </div>
  const planSection = (
      <section className="pour-plan" aria-label="План рецепта">
        {!ensoClock && timerFacts}
        <h2>Шаги заваривания</h2>
        <div className="pour-head"><span>До</span><span>Цель</span><span>Действие</span></div>
        <ul className="steps">
          {rows.map(r => (
            <li key={r.i} aria-current={inProgress && !beyondPlan && r.i === stepIndex ? 'step' : undefined}
              className={
                inProgress && !beyondPlan && r.i === stepIndex ? 'active'
                : status === 'done' || beyondPlan || r.i < stepIndex ? 'past'
                : ''
              }>
              <span className="t">{fmt(r.end)}</span>
              <span className="w">{r.pour ? `${r.pourTo} г` : r.tankG > 0 ? `${r.tankG} г` : '—'}</span>
              <span className="n">{r.note || `Шаг ${r.i + 1}`}{recipe.method === 'hario-switch' && <small style={{ display: 'block' }}>{valveCue(r.valve)}</small>}</span>
            </li>
          ))}
        </ul>
      </section>
  )
  const primaryControl = canControl ? (
    <button
      ref={primaryButton}
      className={(status === 'run' && !saveAfterPlan && !finishAfterPlan) || (status === 'done' && !onLog) ? 'btn secondary' : 'btn'}
      onKeyDown={event => {
        if (event.key === 'Enter' && event.repeat) event.preventDefault()
        if (event.key === ' ') {
          if (event.repeat) {
            event.preventDefault()
          } else {
            spacePress.current = { action: primaryAction, button: event.currentTarget }
          }
        }
      }}
      onKeyUp={event => {
        if (event.key !== ' ') return
        const press = spacePress.current
        spacePress.current = null
        if (press?.action !== primaryAction || press.button !== event.currentTarget) event.preventDefault()
      }}
      onBlur={() => { spacePress.current = null }}
      onClick={() => {
        spacePress.current = null
        if ((status === 'idle' || status === 'pause') && checkGrinder && !checkGrinder()) {
          setActionError('Профиль пробы изменился. Для этой кофемолки создайте новый рецепт.')
          return
        }
        setActionError('')
        const act = saveAfterPlan ? logBrew : finishAfterPlan ? finish : status === 'idle' ? startCup : status === 'run' ? pause : status === 'pause' ? resume : onLog ? logBrew : resetTimer
        act()
      }}
    >
      {saveAfterPlan ? '📓 Записать в журнал' : finishAfterPlan ? 'Завершить заваривание' : status === 'idle' ? 'Старт' : status === 'run' ? 'Пауза'
        : status === 'pause' ? 'Продолжить' : alreadyRecorded ? 'Открыть чашку' : onLog ? '📓 Записать в журнал' : 'Ещё раз'}
    </button>
  ) : null
  const manualValve = ensoClock && recipe.method === 'hario-switch' && (cur?.valve === 'open' || cur?.valve === 'closed') ? cur.valve : null
  const valveNote = manualValve ? switchActionNote(cur?.note, manualValve) : null
  return (
    <div className="brew-console">
      {ensoClock && <div className="guided-plan-facts" aria-label="Плановые параметры">{timerFacts}</div>}
      <section className={ensoClock ? "brew-clock guided-clock guided-instrument" : "brew-clock"} aria-label="Таймер заваривания"
        data-compact-switch-ready={ensoClock && status === 'idle' && recipe.method === 'hario-switch' && canControl && closedPour !== 0 ? '' : undefined}>
        {lockState === 'pending' && (
          <div className="small" role="status" aria-live="polite">
            Проверяем, не открыто ли это заваривание в другой вкладке…
          </div>
        )}
        {lockState === 'busy' && (
          <div className="small" role="alert">
            Этот рецепт уже открыт в другой вкладке. Закройте второй таймер и откройте этот экран снова.
          </div>
        )}
        {lockState === 'error' && (
          <div className="small" role="alert">
            Не удалось проверить владение таймером. Чтобы не перезаписать чужой черновик, запуск заблокирован.
          </div>
        )}
        {lockState === 'unsupported' && (
          <div className="small" role="alert">
            Браузер не поддерживает межвкладочную блокировку. Таймер работает, но не запускайте один рецепт в нескольких вкладках.
          </div>
        )}
        {blockedDraft && <div role="alert" className="small">
          <p>Не удалось подтвердить исходный план. Черновик заваривания сохранён без изменений: {blockedDraft.reason === 'changed'
            ? 'рецепт изменился после начала.' : blockedDraft.reason === 'unbound'
              ? 'старая версия не связывала черновик с планом.' : 'данные недоступны или несовместимы.'} Продолжение и запись заблокированы.</p>
          {blockedDraft.raw && <button className="chip" onClick={() => downloadText('brewmate-brew-draft.json', blockedDraft.raw!)}>Скачать черновик</button>}
          {lockAllowsControl && <button className="chip" onClick={() => {
            if (window.confirm('Удалить исходный черновик? Это удалит сохранённое время и измерения.')) {
              if (!discardBlockedDraft()) setActionError('Черновик не удалён. Проверьте хранилище.')
            }
          }}>Удалить черновик</button>}
        </div>}
        {restored && !blockedDraft && (
          <div className="small" role="status" aria-live="polite">
            {alreadyRecorded ? 'Найдена запись с ID черновика. Перед удалением проверим, совпадают ли данные.' : status === 'done'
              ? 'Восстановлена завершённая, но ещё не записанная чашка. Кривая весов сохранена.'
              : 'Восстановлено незавершённое заваривание. Таймер поставлен на паузу; проверьте прошедшее время и продолжайте вручную.'}
          </div>
        )}
        {gapS !== null && canControl && status !== 'idle' && <div role="alert" className="small">
          <p>Часть времени нельзя проверить. {gapS > 0
            ? `Оценка непроверенного времени: ${gapEstimate} по часам устройства. Выберите, учитывать ли его во времени заваривания.`
            : 'Не удалось оценить дополнительное время. Подтвердите отсчитанную длительность перед записью.'}</p>
          <button className="chip" onClick={() => { setActionError(''); confirmDuration(false) }}>{gapS > 0 ? `Не добавлять ${gapEstimate}` : 'Оставить время без изменений'}</button>
          {gapS > 0 && <button className="chip" onClick={() => { setActionError(''); confirmDuration(true) }}>Добавить {gapEstimate}</button>}
        </div>}
        {draftUnsaved && !blockedDraft && status !== 'idle' && <div className="small" role="alert">
          Черновик заваривания не сохранён полностью. Последние данные остаются в памяти страницы. Не закрывайте и не обновляйте её, пока сохранение не восстановится.
        </div>}
        {actionError && <div className="small" role="alert">{actionError}
          {entryId && !blockedDraft && <button className="chip" onClick={() => {
            try {
              const raw = window.localStorage.getItem(activeBrewSessionKey(recipe.id))
              if (raw !== null) downloadText('brewmate-brew-draft.json', raw)
              else setActionError('Черновик недоступен. Проверьте хранилище.')
            } catch { setActionError('Не удалось прочитать черновик. Проверьте хранилище.') }
          }}>Скачать черновик</button>}
        </div>}
        {ensoClock ? <GuidedTimerDial
          elapsed={elapsed} total={total} timePct={timePct} beyondPlan={beyondPlan}
          status={status} />
        : <>
        <div className="clock-label">
          {status === 'idle' ? 'План заваривания' : status === 'done' ? 'Заваривание завершено'
            : status === 'pause' ? 'На паузе' : 'Заваривание'}
          {inProgress && !beyondPlan && cur && ` · Шаг ${cur.i + 1} из ${rows.length}`}
        </div>
        <div className="time" role="timer" aria-label="Прошло времени">{fmt(elapsed)}</div>
        <div className="clock-caption">
          {byWeight ? `Вес на шаге · цель ${cur.pourTo} г` : `План · ${fmt(total)}`}
        </div>
        <div className="bar" role="progressbar" aria-label={byWeight ? 'Вес на шаге' : 'Время заваривания'}
          aria-valuenow={Math.round(progressPct)}>
          <div className="fill" style={{ width: `${progressPct}%` }} />
        </div></>}

        {ensoClock && <LivingEnsoCue anchor={cueAnchor} scene={cueScene} enabled={ensoClock && canControl} />}
        {(inProgress || (ensoClock && status === 'idle')) && !beyondPlan && cur && (
          <div className="now" ref={cueAnchor} data-enso-cue={ensoClock ? '' : undefined}>
            {ensoClock && <span className="guided-action-kicker">{status === 'idle' ? 'ПЕРВЫЙ ШАГ' : status === 'pause' ? 'НА ПАУЗЕ' : `ШАГ ${cur.i + 1} ИЗ ${rows.length}`}</span>}
            <div className="note" data-enso-target>{machineAction || (manualValve ? valveCue(manualValve) : cur.note || `Шаг ${cur.i + 1}`)}</div>
            {manualValve
              ? valveNote && <p className="small">{valveNote}</p>
              : <>
                  {machineAction && cur.note && <p className="small">{cur.note}</p>}
                  {recipe.method === 'hario-switch' && <p className="small">{valveCue(cur.valve)}</p>}
                </>}
            {ambiguousMachineSteps && <p className="small">Только таймер: проверьте объём воды в рецепте.</p>}
            {(study && cur.pour) ? <div className="study-target" data-instrument-live={ensoClock && liveG !== null ? '' : undefined}>
              <div><span>Цель · долить до</span><strong>{cur.pourTo} <small>г</small></strong></div>
              {ensoClock && liveG !== null && <div className="instrument-current"><span>Сейчас{' '}</span><strong>{liveG.toFixed(1)} <small>г</small></strong></div>}
              <div className="study-target-remaining">
                {!ensoClock && liveG !== null && <span>Сейчас {liveG.toFixed(1)} г</span>}
                <span>{ensoClock ? 'Осталось по плану' : 'Осталось'}</span><b>{fmt(Math.ceil(Math.max(0, cur.end - elapsed)))}</b>
              </div>
            </div> : <div className={ensoClock ? "guided-step-end" : "sub"}>
              {cur.pour && <>долить до {cur.pourTo} г{liveG !== null ? ` · сейчас ${liveG.toFixed(1)} г` : ''} · </>}
              {cur.tankG > 0 && <>В резервуар · {cur.tankG} г воды · </>}
              {ensoClock ? <><div className="guided-step-end-row"><span className="guided-step-end-label">Осталось по плану</span><strong>{fmt(Math.ceil(Math.max(0, cur.end - elapsed)))}</strong></div></> : <>осталось {fmt(Math.ceil(Math.max(0, cur.end - elapsed)))}</>}
            </div>}
            {!showLiveChart && cur.pour && flow !== null && (
              <div className="sub">
                скорость {Math.max(0, flow).toFixed(1)} г/с{planRate > 0 ? ` · по плану ${planRate.toFixed(1)}` : ''}
              </div>
            )}
          </div>
        )}

        {beyondPlan && (
          <div className="now" role="status" ref={cueAnchor} data-enso-cue={ensoClock ? '' : undefined}>
            <div className="note" data-enso-target>{status === 'run' ? 'План закончился. Таймер продолжает идти.' : 'План закончился. Таймер на паузе.'}</div>
            <p className="small">{isV60
              ? 'Запишите чашку, когда кофе стечёт.'
              : isMoccamaster ? 'Заверши, когда кофеварка закончит цикл и кофе стечёт.'
              : 'Если клапан закрыт, откройте его вручную. Завершите, когда кофе стечёт.'}</p>
          </div>
        )}
        {canControl && status === 'done' && (
          <div className="now" ref={cueAnchor} data-enso-cue={ensoClock ? '' : undefined}><div className="note" data-enso-target>Чашка готова к записи</div></div>
        )}
        {!ensoClock && optionalWater}
        {waterHint && <div>
          <p className="small" role="status">{waterHint}</p>
          <button type="button" className="chip" onClick={onEditDose}>Проверить воду</button>
        </div>}
        {capacityNotice}
        {/* Keep the primary button mounted across timer states. A focused
            button retains native keyboard focus, without stealing it from
            another control when a brew finishes automatically. */}
        {ensoClock && canControl
          ? <div className="guided-timer-controls" data-wide-action={saveAfterPlan || finishAfterPlan || status === 'done' ? '' : undefined}>
              {primaryControl}
              <ScaleChip onWeight={setLiveReading} receiptTrace={showLiveChart}
                inline={{ massInAction: !beyondPlan && (inProgress || status === 'idle') && !!cur?.pour, liveMass: liveG }} />
            </div>
          : primaryControl}
        {canControl && isMoccamaster && status === 'run' && !beyondPlan && cur?.i === rows.length - 1 && <button type="button" className="btn secondary" onClick={finish}>Завершить заваривание</button>}
        {canControl && (saveAfterPlan || finishAfterPlan) && <button type="button" className="btn secondary" onClick={pause}>Пауза</button>}
        {canControl && status === 'pause' && <>
          {onLog && <button className="btn secondary" onClick={logBrew}>📓 Закончить и записать в журнал</button>}
          <button className="btn secondary" onClick={resetTimer}>Сброс</button>
        </>}
        {canControl && status === 'done' && onLog && (
          <button className="btn secondary" onClick={resetTimer}>Ещё раз</button>
        )}
        {canControl && isMoccamaster && status === 'idle' && <details className="moccamaster-water-advice">
          <summary>Рекомендация производителя по воде</summary>
          <p>Moccamaster не рекомендует дистиллированную воду и воду после обратного осмоса: очень низкая минерализация может повредить медный нагреватель.</p>
          <p>Допустимый состав реминерализованной воды производитель не указал. Проверь руководство своей модели.</p>
          <a href="https://support.moccamaster.com/hc/en-us/articles/1500009388901-What-kind-of-water-should-I-use" target="_blank" rel="noreferrer">Рекомендация Moccamaster</a>
        </details>}
        {ensoClock && optionalWater && <section className="guided-preparation-details" aria-label="Дополнительные параметры чашки">
          <h2>Перед стартом · по желанию</h2>
          {optionalWater}
        </section>}
        {canControl && showLiveChart && inProgress && (study
          ? <details className="study-live-chart" open={liveG !== null ? true : undefined}><summary>Кривая пролива · {liveG === null ? 'нет показаний' : 'показания весов'}</summary>
              <LiveBrewChart steps={recipe.steps} elapsed={elapsed} trace={liveTrace} current={liveStatus} restored={restored} paused={status === 'pause'} />
            </details>
          : <LiveBrewChart steps={recipe.steps} elapsed={elapsed} trace={liveTrace} current={liveStatus} restored={restored} paused={status === 'pause'} />)}
        {canControl && !ensoClock && <ScaleChip onWeight={setLiveReading} receiptTrace={showLiveChart} />}
      </section>
      {ensoClock ? <details className="guided-plan-sheet"><summary>План заваривания · шагов {rows.length}</summary>
        {planSection}
        {planDetails}
      </details> : planSection}

    </div>
  )
}
