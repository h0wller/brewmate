import { useEffect, useId, useRef, useState } from 'react'
import type { BrewLog, Recipe } from './types'
import { planValue, type RepeatPlan } from './brewlog/repeatPlan'
import { loadProfile } from './grinders/profile'
import { grinderLabel } from './grinders/grind'
import { canAdjustGrind, sameSetting, type TrialField, decisions, makeTrial, validChange, linkSource, readDecision, saveDecision, trialSource, type Decision } from './brewlog/cupDecision'
import { compareCups } from './brewlog/compare'
import { assessWaterTrial, sameWaterRecord, waterTrialMessage } from './brewlog/waterTrial'
import { describeWater, loadWaterProfiles, waterSnapshot } from './water/profiles'
import { ExtractionComparison } from './extraction/ExtractionComparison'
import { canRepeatStoredPlan, loadRecipeListSnapshot, uid } from './storage'
import { navigate } from './useRoute'
import { SwitchTrialPreview } from './SwitchTrialPreview'
import './cupDecision.css'

export type ResumeTrial = { recipes: Recipe[]; open: (id: string) => boolean }

const trialInput = {
  doseG: { label: 'Новая доза кофе, г', action: 'Создать пробу с новой дозой' },
  tempC: { label: 'Новая температура воды, °C', action: 'Создать пробу с новой температурой' },
  waterG: { label: 'Новая масса воды, г', action: 'Создать пробу с новой пропорцией' },
  grind: { label: 'Новая настройка помола', action: 'Создать пробу с новым помолом' },
}

export function CupDecision({ log, history, plan, onMakeTrial, onSave, onDecisionChange, resumeTrial, doseTrialIntent = false }: {
  log: BrewLog
  history: BrewLog[]
  plan: RepeatPlan
  doseTrialIntent?: boolean
  resumeTrial?: ResumeTrial
  onMakeTrial: (recipe: Recipe) => void
  onSave: () => void
  onDecisionChange?: () => void
}) {
  const [decision, setDecision] = useState(() => readDecision(log))
  const isSwitch = plan.method === 'hario-switch'
  const chooseField = isSwitch || plan.method === 'v60'
  const [field, setField] = useState<TrialField | ''>(chooseField ? '' : 'doseG')
  const [grinder, setGrinder] = useState(() => loadProfile().grinder)
  const grindAvailable = canAdjustGrind(plan, grinder)
  const temperature = field === 'tempC'
  const [draft, setDraft] = useState('')
  const [waterProfiles, setWaterProfiles] = useState<ReturnType<typeof loadWaterProfiles> | null>(null)
  const waterSelectId = useId()
  const sourceWater = waterSnapshot(log.waterSnapshot)
  const [error, setError] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (!doseTrialIntent) return
    heading.current?.focus({ preventScroll: true })
    heading.current?.scrollIntoView({ block: 'center', inline: 'nearest' })
  }, [doseTrialIntent])
  const mayResume = (choice: Decision | null | undefined) =>
    choice === 'Доработать' || (plan.method === 'v60' && choice !== 'Не повторять' && choice !== undefined)
  const mayMakeTrial = (choice: Decision | null | undefined) => plan.method === 'v60'
    ? doseTrialIntent && mayResume(choice) : choice === 'Доработать'
  const showTrial = mayMakeTrial(decision)
  const source = trialSource(log, history)
  const comparison = source && compareCups(source, log)
  const waterTrial = source && assessWaterTrial(source, log)
  const pickedWater = field === 'waterPlan' ? waterSnapshot(waterProfiles?.find(item => item.id === draft)) : undefined
  const value = field === 'waterPlan' ? pickedWater : field === 'grind' ? draft.trim() : /^\d+(?:[.,]\d+)?$/.test(draft.trim()) ? Number(draft.replace(',', '.')) : NaN
  const valid = field !== '' && validChange(plan, field, value, grinder, sourceWater)
  const [selectedId, setSelectedId] = useState('')
  const duplicate = showTrial && chooseField && field && valid && resumeTrial?.recipes.find(r =>
    field === 'waterPlan' ? sameWaterRecord(r.waterTrialTarget, pickedWater)
      : field === 'grind' ? sameSetting(r.grind?.setting ?? '', draft)
      : field === 'waterG' ? r.doseG === plan.doseG && r.waterG === value : r[field] === value)
  const pending = duplicate || resumeTrial?.recipes.find(r => r.id === selectedId) || resumeTrial?.recipes[0]
  const trialLabel = (recipe: Recipe) => {
    if (recipe.doseG !== plan.doseG) return `${recipe.doseG} г`
    if (recipe.waterG !== plan.waterG) return `вода · ${recipe.waterG} г`
    if (recipe.tempC !== plan.tempC) return `${recipe.tempC} °C`
    if (recipe.waterTrialTarget) return `вода · ${recipe.waterTrialTarget.name}`
    return `помол · ${recipe.grind?.setting}`
  }

  function choose(option: Decision) {
    const next = option === decision ? null : option
    if (decision === undefined || !saveDecision(log, decision, next)) {
      setError('Не удалось сохранить выбор. Проверьте хранилище и заново откройте чашку.')
      return
    }
    setDecision(next)
    onDecisionChange?.()
    setError('')
  }

  function startTrial() {
    if (!field || duplicate) return
    const currentGrinder = loadProfile().grinder
    if (field === 'grind' && !canAdjustGrind(plan, currentGrinder)) {
      setGrinder(currentGrinder)
      setField('')
      setDraft('')
      setError('Кофемолка изменилась. Проба не создана.')
      return
    }
    if (field === 'waterPlan') {
      let fresh = null
      try { fresh = loadWaterProfiles() } catch { /* Storage is unavailable. */ }
      const current = fresh?.find(item => item.id === draft)
      if (!current || !sameWaterRecord(current, pickedWater)) {
        setWaterProfiles(fresh)
        setDraft('')
        setError('Профиль воды изменился или недоступен. Выбери воду заново.')
        return
      }
    }
    const recipe = makeTrial(plan, value, uid(), Date.now(), field, currentGrinder, sourceWater)
    if (!recipe) return
    const current = readDecision(log)
    if (!mayMakeTrial(current)) {
      setDecision(current)
      setError('Проба не создана. Проверьте текущий выбор для этой чашки.')
      return
    }
    if (!canRepeatStoredPlan(log)) {
      setError('Исходная чашка изменилась или удалена. Обновите журнал перед новой пробой.')
      return
    }
    const unlink = linkSource(recipe.id, log)
    if (!unlink) {
      setError('Не удалось связать пробу с чашкой. Проверьте свободное место на устройстве.')
      return
    }
    setError('')
    // The existing synchronous save callback returns void. Confirm that this
    // specific new recipe reached storage before retaining the local link.
    try {
      onMakeTrial(recipe)
    } finally {
      const saved = loadRecipeListSnapshot().recipes.some(row =>
        row.id === recipe.id && row.createdAt === recipe.createdAt)
      if (!saved) {
        unlink()
        setError('Проба не сохранена. Проверьте хранилище и обновите список рецептов.')
      }
    }
  }

  return <section className="cup-decision" aria-label="Быстрая оценка">
    <h2 ref={heading} tabIndex={doseTrialIntent ? -1 : undefined}>
      {doseTrialIntent ? 'Новая проба V60: один параметр' : 'Что дальше?'}
    </h2>
    {doseTrialIntent && <p className="small">Исходная чашка: <strong>{log.title}</strong>. Оценка чашки останется прежней.</p>}
    {doseTrialIntent && decision === 'Не повторять' &&
      <p className="small">Для этой чашки выбрано «Не повторять». Чтобы всё же сделать пробу, сначала измените свой выбор.</p>}
    <div className="cup-options">
      {decisions.map(option => <button key={option} type="button" aria-pressed={option === decision}
        disabled={decision === undefined} onClick={() => choose(option)}>{option}</button>)}
    </div>
    {decision === undefined &&
      <p className="small" role="status">Не удалось загрузить отметку. Рецепт всё ещё можно сохранить.</p>}
    {error && <p role="alert">{error}</p>}
    {resumeTrial && pending && mayResume(decision) && resumeTrial.recipes.length > 1 &&
      <label>Незавершённая проба
        <select className="select" value={pending.id} onChange={event => {
          setSelectedId(event.target.value)
          if (duplicate) setDraft('')
        }}>
          {resumeTrial.recipes.map(recipe =>
            <option key={recipe.id} value={recipe.id}>{trialLabel(recipe)}</option>)}
        </select>
      </label>}
    {resumeTrial && pending && mayResume(decision) && <button type="button" className="btn secondary" onClick={() => {
      const current = readDecision(log)
      if (!mayResume(current)) {
        setDecision(current)
        setError(current === 'Не повторять'
          ? 'Для этой чашки выбрано «Не повторять». Проба не открыта.'
          : 'Не удалось подтвердить текущий выбор. Обновите журнал перед продолжением.')
        return
      }
      if (!resumeTrial.open(pending.id)) setError('Проба изменилась или уже заварена. Обновите журнал.')
    }}>Продолжить пробу · {trialLabel(pending)}</button>}
    {plan.method === 'v60' && decision === 'Доработать' && !doseTrialIntent && (
      <button type="button" className="btn" onClick={() => {
        setField('')
        setDraft('')
        navigate({ name: 'entry', id: log.id, intent: 'dose-trial' })
      }}>Изменить один параметр</button>
    )}
    {showTrial && chooseField && <>
      {isSwitch && !field && <p className="small">Слишком крепко? Попробуйте другую пропорцию. Для другой порции измените дозу кофе.</p>}
      <label>Что изменить
        <select className="select" value={field} onChange={event => {
          const next = event.target.value as TrialField
          setField(next)
          setDraft('')
          setError('')
          if (next === 'waterPlan') {
            try { setWaterProfiles(loadWaterProfiles()) }
            catch { setWaterProfiles(null) }
          }
        }}>
          <option value="" disabled>Выберите параметр</option>
          <option value="doseG">Дозу кофе</option>
          {isSwitch ? <option value="waterG">Пропорцию кофе и воды</option> : <>
            <option value="tempC">Температуру воды</option>
            <option value="waterPlan">Профиль воды</option>
          </>}
          {grindAvailable && <option value="grind">Помол</option>}
        </select>
      </label>
      {!grindAvailable && <p className="small">{isSwitch
        ? 'Не удалось подтвердить исходную кофемолку. Выберите другой параметр.'
        : 'Для пробы с помолом нужны сохранённая настройка и тот же именованный профиль кофемолки.'}</p>}
    </>}
    {showTrial && field === 'waterPlan' && <>
      <p className="small">Вода исходной чашки · {describeWater(sourceWater)}</p>
      {!sourceWater && <p className="small">Без записи об исходной воде сравнение не подтвердит её изменение.</p>}
      <label htmlFor={waterSelectId}>Плановая вода для пробы</label>
      <select id={waterSelectId} className="select" value={draft} aria-describedby="water-trial-help"
        onChange={event => { setDraft(event.target.value); setError('') }}>
        <option value="">Не выбрана</option>
        {waterProfiles?.map(item => <option key={item.id} value={item.id} disabled={sameWaterRecord(sourceWater, item)}>
          {describeWater(item)}
        </option>)}
      </select>
      <p className="small" id="water-trial-help">Доза, объём, температура, помол и проливы не меняются. Фактическую воду выбери отдельно перед стартом.</p>
      {!waterProfiles?.length && <p className="small">{waterProfiles
        ? 'Сначала добавь профиль в разделе «Лаборатория → Вода».'
        : 'Не удалось прочитать профили воды.'}</p>}
      {duplicate && <p role="status">Такая проба уже есть. Выберите «Продолжить пробу».</p>}
      <button type="button" className="btn" disabled={!valid || !!duplicate} onClick={startTrial}>Создать пробу с другой водой</button>
    </>}
    {showTrial && field && field !== 'waterPlan' && <>
      <label>{trialInput[field].label}
        <input inputMode={field === 'grind' ? 'text' : 'decimal'} value={draft}
          maxLength={field === 'grind' ? 200 : undefined}
          placeholder={field === 'grind' ? plan.grind?.setting : planValue(plan, field, '')}
          aria-describedby="trial-help" aria-invalid={!!draft && !valid}
          onChange={event => setDraft(event.target.value)} />
      </label>
      {isSwitch ? <SwitchTrialPreview plan={plan} field={field}
        next={makeTrial(plan, value, 'preview', 0, field, grinder)} />
      : field === 'grind' ? <p className="small" id="trial-help">
        {grinderLabel(plan.grind)} · {plan.grind?.grinder?.label} · сейчас {plan.grind?.setting}. Укажите другую настройку той же кофемолки.
        Доза {plan.doseG} г, вода {plan.waterG} г, температура {planValue(plan, 'tempC', ' °C') ?? 'не указана'} и проливы останутся прежними.
      </p> : <p className="small" id="trial-help">{
        temperature
          ? <>{planValue(plan, 'tempC', ' °C') ?? 'Температура не указана'}. Укажите другую температуру выше 0 и до 100 °C включительно. Доза {plan.doseG} г</>
          : <>Сейчас {plan.doseG} г. Укажите другую дозу больше нуля. Температура {planValue(plan, 'tempC', ' °C') ?? 'не указана'}</>
      }, вода {plan.waterG} г, помол и проливы останутся прежними.</p>}
      {duplicate && <p role="status">Такая проба уже есть. Выберите «Продолжить пробу».</p>}
      <button type="button" className="btn" disabled={!valid || !!duplicate} onClick={startTrial}>{trialInput[field].action}</button>
    </>}
    {comparison && source && <details className="journal-comparison">
      <summary>Сравнить с исходной чашкой</summary>
      {waterTrial && <p className="small">
        {waterTrialMessage[waterTrial]} Одна проба не объясняет разницу во вкусе.
      </p>}
      {comparison.switchSummary && <p>{comparison.switchSummary}</p>}
      {comparison.keyChanges.length > 0 && <ul aria-label="Что изменилось в плане">
        {comparison.keyChanges.map(row => <li key={row.label}>{row.label}: {row.first} → {row.second}</li>)}
      </ul>}
      <table>
        <caption>{source.title} → {log.title}</caption>
        <thead><tr><th scope="col">Параметр</th><th scope="col">Было</th><th scope="col">Сейчас</th></tr></thead>
        <tbody>
          <tr><th scope="row">Мой выбор</th><td>{readDecision(source) ?? '—'}</td><td>{decision ?? '—'}</td></tr>
          {comparison.water && <tr style={{ overflowWrap: 'anywhere' }}>
            <th scope="row">Вода</th><td>{comparison.water.first}</td><td>{comparison.water.second}</td>
          </tr>}
          {comparison.rows.map(row => <tr key={row.label}>
            <th scope="row">{row.label}</th><td>{row.first ?? '—'}</td><td>{row.second ?? '—'}</td>
          </tr>)}
        </tbody>
      </table>
      {comparison.context.length > 0 && <p className="small">{comparison.context.join(' · ')}</p>}
      {source.method === 'v60' && log.method === 'v60' && (
        <ExtractionComparison key={JSON.stringify([source.id, log.id])}
          firstTitle={source.title} secondTitle={log.title} />
      )}
    </details>}
    {decision !== 'Не повторять' && decision !== 'Доработать' &&
      <button type="button" className="btn secondary cup-save" onClick={onSave}>
        {decision === 'Повторить' ? 'Сохранить удачный план' : 'Создать рецепт'}
      </button>}
  </section>
}
