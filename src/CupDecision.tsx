import { Fragment, useEffect, useId, useRef, useState, type ReactNode, type SyntheticEvent } from 'react'
import type { BrewLog, Recipe } from './types'
import { planValue, type RepeatPlan } from './brewlog/repeatPlan'
import { loadProfile, grindFor } from './grinders/profile'
import { grinderLabel, migrateGrind, sameGrinderProfile } from './grinders/grind'
import { canAdjustGrind, canOpenGuidedTrial, sameSetting, type TrialField, decisions, makeTrial, validChange, linkSource, readDecision, saveDecision, trialSource, unfinishedTrials, proposeTasteTrial, proposeInCupTasteTrial, improveFromTaste, tasteImprovements, type Decision, type TasteAnswers, type TasteClarify, type TasteImprove } from './brewlog/cupDecision'
import { compareCups } from './brewlog/compare'
import { assessWaterTrial, sameWaterRecord, waterTrialMessage } from './brewlog/waterTrial'
import { describeWater, loadWaterProfiles, waterSnapshot } from './water/profiles'
import { ExtractionComparison } from './extraction/ExtractionComparison'
import { SavedExtractionComparison } from './extraction/SavedExtractionComparison'
import { canRepeatStoredPlan, loadRecipeListSnapshot, readJournalForBackup, readStoredDeleted, uid } from './storage'
import { triedCups, triedWitness } from './brewlog/triedTrials'
import { fmtDate } from './brewlog/format'
import { navigate } from './useRoute'
import { SwitchTrialPreview } from './SwitchTrialPreview'
import { hasUserReportedBrewLogField } from './brewlog/provenance'
import { TASTE_LABEL } from './brewlog/taste'
import { findGrinder } from './grinders/catalog'
import { getGrinderScale } from './grinders/presets'
import { LivingEnsoCue } from './companion/LivingEnsoCue'
import { loadSkillLevel, showHints } from './companion/level'
import { CupComparisonSummary } from './CupComparisonSummary'
import './cupDecision.css'

export type ResumeTrial = { recipes: Recipe[]; open: (id: string) => boolean }

const trialInput = {
  doseG: { label: 'Новая доза кофе, г', action: 'Создать пробу с новой дозой' },
  tempC: { label: 'Новая температура воды, °C', action: 'Создать пробу с новой температурой' },
  waterG: { label: 'Новая масса воды, г', action: 'Создать пробу с новой пропорцией' },
  grind: { label: 'Новая настройка помола', action: 'Создать пробу с новым помолом' },
}

// Cups the user deleted are not evidence. Throws if the deletion map is unreadable.
function liveCups(rows: BrewLog[]) {
  const deleted = readStoredDeleted()
  const ids = new Set<string>()
  for (const row of rows) {
    if (!row || typeof row.id !== 'string' || !row.id || ids.has(row.id)) throw new Error('Ambiguous journal identities')
    ids.add(row.id)
  }
  return rows.filter(row => row && typeof row.id === 'string' &&
    !(Object.hasOwn(deleted, row.id) && deleted[row.id] >= (row.updatedAt ?? 0)))
}

// A separate, optional tasting experiment. Opening the conditional
// disclosure acknowledges a finished cup is available; all answers are local.
function InCupTasteOption({ answers }: { answers: TasteAnswers }) {
  const [intense, setIntense] = useState(false)
  const [cupAvailable, setCupAvailable] = useState(false)
  const proposal = proposeInCupTasteTrial(answers, intense, cupAvailable)
  if (!proposal) return null
  const asksIntensity = proposeInCupTasteTrial(answers)?.kind === 'confirm-intensity'
  return <div>
    {asksIntensity && <button type="button" className={'chip' + (intense ? ' on' : '')}
      aria-pressed={intense} onClick={() => { setIntense(!intense); setCupAvailable(false) }}>Вся чашка слишком интенсивная</button>}
    {proposal.kind !== 'confirm-intensity' && <details className="compact-explainer" onToggle={event => setCupAvailable(event.currentTarget.open)}>
      <summary>Проверить прямо сейчас · если чашка ещё есть</summary>
      {proposal.kind === 'in-cup' && <p className="small"><b>Enso:</b> {proposal.beverageG} г готового напитка + {proposal.addedWaterG} г той же воды.
        Сравни {proposal.compare} с неразбавленной порцией при похожей температуре. Рецепт и замеры не меняются.</p>}
    </details>}
  </div>
}

export function CupDecision({ log, history, plan, preflight, onMakeTrial, onSave, onDecisionChange, resumeTrial, doseTrialIntent = false, feedback }: {
  log: BrewLog
  history: BrewLog[]
  plan: RepeatPlan
  doseTrialIntent?: boolean
  resumeTrial?: ResumeTrial
  preflight: () => string | undefined
  onMakeTrial: (recipe: Recipe) => boolean | void
  onSave: () => void
  onDecisionChange?: () => void
  feedback?: { content: ReactNode; summary: string; forceOpen: boolean }
}) {
  const [decision, setDecision] = useState(() => readDecision(log))
  const isSwitch = plan.method === 'hario-switch'
  const chooseField = isSwitch || plan.method === 'v60'
  const guidedFirst = chooseField || plan.method === 'moccamaster'
  // A transient answer is not a persisted repeat decision. A generic pair
  // intent already means the user wants a new trial.
  const [wantsChange, setWantsChange] = useState<boolean | undefined>()
  const [field, setField] = useState<Exclude<TrialField, 'doseOnlyG'> | ''>(chooseField ? '' : 'doseG')
  const [grinder, setGrinder] = useState(() => loadProfile().grinder)
  const grindAvailable = canAdjustGrind(plan, grinder)
  const temperature = field === 'tempC'
  const [draft, setDraft] = useState('')
  const [waterProfiles, setWaterProfiles] = useState<ReturnType<typeof loadWaterProfiles> | null>(null)
  const waterSelectId = useId()
  const sourceWater = waterSnapshot(log.waterSnapshot)
  const [error, setError] = useState('')
  const tasteKey = 'brewmate.taste-trial.v1.' + JSON.stringify([log.id, log.createdAt])
  const storedTaste = (() => {
    try {
      const raw: unknown = JSON.parse(sessionStorage.getItem(tasteKey) ?? 'null')
      return raw && typeof raw === 'object' ? raw as Partial<TasteAnswers> & { grindDraft?: string } : undefined
    } catch { return undefined }
  })()
  const [liked, setLiked] = useState<string[]>(() =>
    Array.isArray(storedTaste?.liked) ? storedTaste.liked.filter((item): item is string => typeof item === 'string') : [])
  const [improve, setImprove] = useState<TasteImprove | undefined>(() =>
    storedTaste?.clarify === 'dry' && (storedTaste.improve === undefined || storedTaste.improve === 'bitter') ? 'astringent' : tasteImprovements.find(value => value === storedTaste?.improve))
  const [clarify, setClarify] = useState<TasteClarify | undefined>(() =>
    (['sharp', 'soft'] as const).find(value => value === storedTaste?.clarify))
  const proposalAnchor = useRef<HTMLDivElement>(null)
  const questionAnchor = useRef<HTMLDivElement>(null)
  const [confirmedSameGrinder, setConfirmedSameGrinder] = useState(false)
  const [guidedGrind, setGuidedGrind] = useState(() => typeof storedTaste?.grindDraft === 'string' ? storedTaste.grindDraft.slice(0, 200) : '')
  const guidedHelpId = useId()
  useEffect(() => {
    if (guidedFirst && (decision !== 'Доработать' || wantsChange !== undefined)) return
    try { sessionStorage.setItem(tasteKey, JSON.stringify({ liked, improve, clarify, grindDraft: guidedGrind })) }
    catch { /* Session storage can be unavailable; the cup itself is still saved. */ }
  }, [tasteKey, liked, improve, clarify, guidedGrind, guidedFirst, decision, wantsChange])
  const recordedTaste = hasUserReportedBrewLogField(log, 'taste') ? log.taste : undefined
  // Guided flow: a concrete recorded taste is the goal once the user asks to improve; «Баланс» stays a choice.
  const autoGoal = !guidedFirst || (!doseTrialIntent && wantsChange === true)
  const effectiveImprove = improve ?? (autoGoal ? improveFromTaste(recordedTaste) : undefined)
  const tasteAnswers: TasteAnswers = { liked, improve: effectiveImprove, clarify }
  const heading = useRef<HTMLHeadingElement>(null)
  const goalDetails = useRef<HTMLDetailsElement>(null)
  const goalSummary = useRef<HTMLElement>(null)
  const goalHeading = useRef<HTMLHeadingElement>(null)
  const focusGoal = useRef(false)
  const [storedOpen, setStoredOpen] = useState(false)
  useEffect(() => {
    if (!focusGoal.current) return
    focusGoal.current = false
    if (effectiveImprove) {
      if (goalDetails.current) goalDetails.current.open = false
      // An explicit choice opens the next step; align its real summary once.
      goalSummary.current?.focus({ preventScroll: true })
      goalSummary.current?.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'instant' })
    } else goalHeading.current?.focus()
  }, [effectiveImprove])
  useEffect(() => {
    if (!doseTrialIntent) return
    heading.current?.focus({ preventScroll: true })
    heading.current?.scrollIntoView({ block: 'center', inline: 'nearest' })
  }, [doseTrialIntent])
  const mayResume = (choice: Decision | null | undefined) =>
    choice === 'Доработать' || (guidedFirst && canOpenGuidedTrial(choice))
  const mayMakeTrial = (choice: Decision | null | undefined) => guidedFirst ? mayResume(choice) : choice === 'Доработать'
  const showTrial = mayMakeTrial(decision)
  const guidedOpen = guidedFirst
    ? showTrial && wantsChange !== false && (wantsChange === true || doseTrialIntent || decision === 'Доработать')
    : decision === 'Доработать' && !doseTrialIntent
  const tasteProposal = guidedOpen ? proposeTasteTrial(plan, tasteAnswers, grinder) : undefined
  const source = trialSource(log, history)
  const comparison = source && compareCups(source, log)
  const study = typeof document !== 'undefined' && document.documentElement.dataset.recipeStudy === 'recipe32'
  // A verified experimental child returns directly to its actual comparison,
  // after its taste controls. The explicit new-trial route stays focused.
  const comparisonNearTaste = study && !doseTrialIntent && !!comparison
  const waterTrial = source && assessWaterTrial(source, log)
  const pickedWater = field === 'waterPlan' ? waterSnapshot(waterProfiles?.find(item => item.id === draft)) : undefined
  const value = field === 'waterPlan' ? pickedWater : field === 'grind' ? draft.trim() : /^\d+(?:[.,]\d+)?$/.test(draft.trim()) ? Number(draft.replace(',', '.')) : NaN
  const valid = field !== '' && validChange(plan, field, value, grinder, sourceWater)
  const [selectedId, setSelectedId] = useState('')
  const [picked, setPicked] = useState<[string, string]>(['', ''])
  const [comparing, setComparing] = useState(comparisonNearTaste)
  const duplicateFor = (f: TrialField, v: typeof value, pendingTrials = resumeTrial?.recipes) => pendingTrials?.find(r =>
    f === 'waterPlan' ? sameWaterRecord(r.waterTrialTarget, waterSnapshot(v))
      : f === 'grind' ? sameSetting(r.grind?.setting ?? '', String(v))
        : f === 'waterG' ? r.doseG === plan.doseG && r.waterG === v
          : f === 'doseOnlyG' ? r.doseG === v && r.waterG === plan.waterG
            // Same dose with the water left alone is a different experiment on Switch.
            : f === 'doseG' && isSwitch ? r.doseG === v && r.waterG === Math.round(Number(v) * (plan.waterG / plan.doseG)) : r[f] === v)
  // Set when a click finds that the journal moved on since the proposal was shown.
  const [reread, setReread] = useState<BrewLog[]>()
  const triedFor = (f: TrialField, v: typeof value, rows: BrewLog[]) => {
    const next = makeTrial(plan, v, 'preview', 0, f, grinder, sourceWater, confirmedSameGrinder)
    const source = rows.find(row => row.id === log.id && row.createdAt === log.createdAt)
    return next && source ? triedCups(next, source, rows) : []
  }
  const shownJournal = () => {
    try {
      const entries = reread ?? readJournalForBackup().entries
      return entries ? liveCups(entries) : []
    } catch { return [] }
  }
  const duplicate = showTrial && chooseField && field && valid ? duplicateFor(field, value) : undefined
  const guidedGrindProposal = tasteProposal?.kind === 'manual-grind' ? tasteProposal : undefined
  const guidedValue = guidedGrind.trim()
  const guidedValid = !!guidedGrindProposal && validChange(plan, 'grind', guidedValue, grinder, undefined, confirmedSameGrinder)
  const guidedDuplicate = guidedValid ? duplicateFor('grind', guidedValue) : undefined
  const pending = duplicate || resumeTrial?.recipes.find(r => r.id === selectedId) || resumeTrial?.recipes[0]
  const trialLabel = (recipe: Recipe) => {
    if (recipe.doseG !== plan.doseG)
      return `${recipe.doseG} г${isSwitch && recipe.waterG === plan.waterG ? ' · вода та же' : ''}`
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
    if (guidedFirst) setWantsChange(undefined)
    onDecisionChange?.()
    setError('')
  }

  // `seen` lists the earlier cups Enso showed next to its proposal; the manual editor has no override.
  function startTrial(override?: { field: TrialField; value: typeof value; seen: string }) {
    const blocked = preflight()
    if (blocked) return setError(blocked)
    const trialField = override?.field ?? field
    const trialValue = override?.value ?? value
    if (!trialField || duplicateFor(trialField, trialValue)) return
    const currentGrinder = loadProfile().grinder
    const manualConfirmation = !!override && !!guidedGrindProposal?.confirmSameGrinder && confirmedSameGrinder
    if (trialField === 'grind' && !canAdjustGrind(plan, currentGrinder, manualConfirmation)) {
      setGrinder(currentGrinder)
      setField('')
      setDraft('')
      setError('Кофемолка изменилась. Проба не создана.')
      return
    }
    if (trialField === 'waterPlan') {
      let fresh = null
      try { fresh = loadWaterProfiles() } catch { /* Storage is unavailable. */ }
      const target = override ? waterSnapshot(trialValue) : pickedWater
      const current = fresh?.find(item => item.id === draft)
      if (!current || !sameWaterRecord(current, target)) {
        setWaterProfiles(fresh)
        setDraft('')
        setError('Профиль воды изменился или недоступен. Выбери воду заново.')
        return
      }
    }
    const recipe = makeTrial(plan, trialValue, uid(), Date.now(), trialField, currentGrinder, sourceWater, manualConfirmation)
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
    let freshJournal = history
    if (override) {
      let fresh: BrewLog[] | null = null
      try {
        const entries = readJournalForBackup().entries
        fresh = entries && liveCups(entries)
      } catch { /* Unreadable journal: refuse below. */ }
      if (!fresh) {
        setError('Не удалось перечитать журнал. Проба не создана.')
        return
      }
      const freshSource = fresh.filter(cup => cup.id === log.id && cup.createdAt === log.createdAt)
      if (freshSource.length !== 1 || !canRepeatStoredPlan(log) || triedWitness(freshSource.map(migrateGrind)) !== triedWitness([log])) {
        setError('Исходная чашка изменилась. Обновите журнал перед новой пробой.')
        return
      }
      freshJournal = fresh
      if (triedWitness(triedCups(recipe, freshSource[0], fresh)) !== override.seen) {
        setReread(fresh)
        setError('Журнал изменился. Проба не создана: проверь настройки и реши заново.')
        return
      }
    }
    // This tab's recipe list can be behind: name the conflict instead of
    // letting the guarded write report it as a full or broken storage.
    const elsewhere = unfinishedTrials(log, loadRecipeListSnapshot().recipes, freshJournal, currentGrinder)
      .filter(item => !Object.hasOwn(readStoredDeleted(), item.id))
    if (duplicateFor(trialField, trialValue, elsewhere)) {
      setError('Такая проба уже создана в другой вкладке. Обновите страницу, чтобы продолжить её.')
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

  const likedOptions = [
    ['flavor', 'Вкус'], ['sweetness', 'Сладость'], ['fruit', 'Фруктовость'], ['strength', 'Крепость'], ['aroma', 'Аромат'], ['aftertaste', 'Послевкусие'],
  ] as const
  const improveOptions: { value: TasteImprove; label: string }[] = [
    { value: 'too-strong', label: 'Меньше крепости' },
    ...(!guidedFirst && recordedTaste === 'weak' && wantsChange !== true && !doseTrialIntent ? [] : [{ value: 'too-weak' as const, label: 'Плотнее тело' }]),
    ...(!guidedFirst && recordedTaste === 'sour' && wantsChange !== true && !doseTrialIntent ? [] : [{ value: 'sour' as const, label: 'Мягче кислотность' }]),
    ...(!guidedFirst && recordedTaste === 'bitter' && wantsChange !== true && !doseTrialIntent ? [] : [{ value: 'bitter' as const, label: 'Меньше горечи' }]),
    { value: 'astringent', label: 'Меньше сухости' },
    { value: 'low-sweetness', label: 'Больше сладости' },
  ]
  const toggleLiked = (value: string) =>
    setLiked(items => items.includes(value) ? items.filter(item => item !== value) : [...items, value])
  const pickImprove = (value: TasteImprove) => {
    if (guidedFirst) focusGoal.current = true
    setImprove(improve === value ? undefined : value)
    setClarify(undefined)
    setGuidedGrind('')
    setConfirmedSameGrinder(false)
    setError('')
  }

  const startNewBaseCup = () => {
    const blocked = preflight()
    if (blocked) return setError(blocked)
    const current = loadProfile()
    const size = plan.grind?.size
    const grind = current.grinder
      ? (size ? grindFor(current, size) : { grinder: current.grinder })
      : undefined
    const now = Date.now()
    const saved = onMakeTrial({
      id: uid(), title: 'Новая базовая · ' + plan.title, method: plan.method,
      doseG: plan.doseG, waterG: plan.waterG, tempC: plan.tempC,
      steps: plan.steps.map(step => ({ ...step })),
      createdAt: now, updatedAt: now,
      ...(plan.beanId ? { beanId: plan.beanId } : {}),
      ...(plan.beanRoastDate ? { beanRoastDate: plan.beanRoastDate } : {}),
      ...(plan.waterTdsBand ? { waterTdsBand: plan.waterTdsBand } : {}),
      ...(plan.waterPlan ? { waterPlan: plan.waterPlan } : {}),
      ...(grind ? { grind } : {}),
    })
    if (saved === false) setError('Новая базовая чашка не сохранена. Проверьте хранилище и повторите.')
  }

  const savedGrinder = plan.grind?.grinder
  // Units describe the known dial, not a conversion or a suffix for arbitrary user text.
  const savedModel = findGrinder(savedGrinder?.id ?? '')
  const scaleUnit = savedModel?.id === 'eureka-drogheria' ? 'дел.' : savedModel ? getGrinderScale(savedModel.id)?.unit : undefined
  const scaleWord = scaleUnit && ({ 'кл.': 'клики', 'дел.': 'деления', 'ст.': 'ступени', 'об.': 'обороты', 'мкм': 'микрометры' } as Record<string,string>)[scaleUnit]
  const activeGrinderName = grinder?.label?.trim() || grinder?.id
  const savedGrinderName = savedGrinder?.label?.trim() || grinderLabel(plan.grind) || 'не записан'
  const sameGrinder = sameGrinderProfile(savedGrinder, grinder)
  const grinderNotice = field === 'grind' || (field === '' && !grindAvailable) ? <div className="taste-grinder">
    {!plan.grind?.setting
      ? <p><b>В исходной чашке нет подтверждённой настройки помола.</b> Выбор активной кофемолки не восстановит историю этой чашки.</p>
      : sameGrinder
        ? <p><b>Кофемолка исходной чашки активна:</b> {savedGrinderName}.</p>
        : <p><b>Исходная кофемолка:</b> {savedGrinderName}. Сейчас активна {activeGrinderName ?? 'другая'}.</p>}
    {!sameGrinder && <p className="small">Точный ID профиля нельзя переактивировать: BrewMate хранит один профиль кофемолки. Выбор в настройках создаст новую идентичность и не подтвердит старую чашку{!findGrinder(savedGrinder?.id ?? '') ? ', а нужной модели может не быть в каталоге' : ''}.</p>}
    <p className="small">Исходная чашка не изменится.</p>
    <button type="button" className="linkBtn" onClick={() => navigate({ name: 'grinder' })}>Открыть настройки кофемолки</button>
    <button type="button" className="btn secondary" onClick={startNewBaseCup}>Новая базовая чашка с текущей кофемолкой</button>
  </div> : null

  const ComparisonDetail = study ? 'details' : Fragment
  const compactTrial = study && doseTrialIntent && guidedFirst
  const ManualFrame = study ? 'div' : Fragment
  const oldValue = field === 'grind' ? plan.grind?.setting : field && field !== 'waterPlan' ? planValue(plan, field, field === 'tempC' ? ' °C' : ' г') : undefined
  const manualTrial = showTrial ? <ManualFrame {...(study ? {className: 'study-trial-panel'} : {})}>
    {chooseField && <>
      {isSwitch && !field && <p className="small">Слишком крепко? Попробуйте другую пропорцию. Для другой порции измените дозу кофе.</p>}
      <label>Что изменить
        <select className="select" value={field} onChange={event => {
          const next = event.target.value as Exclude<TrialField, 'doseOnlyG'>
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
    </>}
    {grinderNotice}
    {field === 'waterPlan' && <>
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
      <button type="button" className="btn" disabled={!valid || !!duplicate} onClick={() => startTrial()}>Создать пробу с другой водой</button>
    </>}
    {field && field !== 'waterPlan' && <>
      {study && <p className="study-trial-old" id="study-trial-old">Было: <strong>{oldValue ?? 'не указано'}</strong></p>}
      <label className={study ? "study-trial-reading" : undefined}>{trialInput[field].label}
        <input data-trial-field={study ? field : undefined} inputMode={field === 'grind' ? 'text' : 'decimal'} value={draft}
          maxLength={field === 'grind' ? 200 : undefined}
          placeholder={field === 'grind' ? plan.grind?.setting : planValue(plan, field, '')}
          aria-describedby={study ? 'study-trial-old trial-help' : 'trial-help'} aria-invalid={!!draft && !valid}
          onChange={event => setDraft(event.target.value)} />
      </label>
      {isSwitch ? <SwitchTrialPreview plan={plan} field={field}
        next={makeTrial(plan, value, 'preview', 0, field, grinder)} />
      : compactTrial && (field === 'tempC' || field === 'doseG') ? <>
        <p className="small" id="trial-help">{temperature ? 'Другое значение: > 0, ≤ 100 °C.' : 'Другое значение: больше 0 г.'}</p>
        <details className="study-trial-locked"><summary>Остальной план без изменений</summary>
          <p className="small">{temperature ? `Доза ${plan.doseG} г` : `Температура ${planValue(plan, 'tempC', ' °C') ?? 'не указана'}`}, вода {plan.waterG} г, помол и проливы останутся прежними.</p>
        </details>
      </> : field === 'grind' ? <p className="small" id="trial-help">
        {grinderLabel(plan.grind)} · {plan.grind?.grinder?.label} · сейчас {plan.grind?.setting}. Укажите другую настройку той же кофемолки.
        Доза {plan.doseG} г, вода {plan.waterG} г, температура {planValue(plan, 'tempC', ' °C') ?? 'не указана'} и проливы останутся прежними.
      </p> : <p className="small" id="trial-help">{
        temperature
          ? <>{!study && `${planValue(plan, 'tempC', ' °C') ?? 'Температура не указана'}. `}Укажите другую температуру выше 0 и до 100 °C включительно. Доза {plan.doseG} г</>
          : <>{!study && `Сейчас ${plan.doseG} г. `}Укажите другую дозу больше нуля. Температура {planValue(plan, 'tempC', ' °C') ?? 'не указана'}</>
      }, вода {plan.waterG} г, помол и проливы останутся прежними.</p>}
      {duplicate && <p role="status">Такая проба уже есть. Выберите «Продолжить пробу».</p>}
      <button type="button" className="btn" disabled={!valid || !!duplicate} onClick={() => startTrial()}>{trialInput[field].action}</button>
    </>}
  </ManualFrame> : null

  function resumeExact(id: string) {
    const blocked = preflight()
    if (blocked) return setError(blocked)
    const current = readDecision(log)
    if (!mayResume(current)) {
      setDecision(current)
      setError(current === 'Не повторять'
        ? 'Для этой чашки выбрано «Не повторять». Проба не открыта.'
        : 'Не удалось подтвердить текущий выбор. Обновите журнал перед продолжением.')
      return
    }
    if (!resumeTrial?.open(id)) setError('Проба изменилась или уже заварена. Обновите журнал.')
  }
  const answerChange = (yes: boolean) => {
    setWantsChange(yes)
    setError('')
    if (yes && guidedFirst && improveFromTaste(recordedTaste)) focusGoal.current = true
    if (yes && decision !== 'Доработать') {
      setImprove(undefined)
      setClarify(undefined)
      setGuidedGrind('')
      setConfirmedSameGrinder(false)
    }
  }

  const trialProposal = tasteProposal?.kind === 'trial' ? tasteProposal : undefined
  const trialDuplicate = trialProposal ? duplicateFor(trialProposal.field, trialProposal.value) : undefined
  const journal = trialProposal || guidedValid ? shownJournal() : []
  const tried = trialProposal ? triedFor(trialProposal.field, trialProposal.value, journal) : []
  const guidedTried = guidedValid ? triedFor('grind', guidedValue, journal) : []
  function openTried(cups: BrewLog[], f: TrialField, v: typeof value) {
    let fresh: BrewLog[] | null = null
    try {
      const entries = readJournalForBackup().entries
      fresh = entries && liveCups(entries)
    } catch { /* Do not navigate using stale history. */ }
    if (!fresh) {
      setError('Не удалось перечитать журнал. Чашка не открыта.')
      return
    }
    const source = fresh.filter(cup => cup.id === log.id && cup.createdAt === log.createdAt)
    const next = makeTrial(plan, v, 'preview', 0, f, loadProfile().grinder, sourceWater, confirmedSameGrinder)
    const matches = next && source.length === 1 && canRepeatStoredPlan(log) &&
      triedWitness(source.map(migrateGrind)) === triedWitness([log]) ? triedCups(next, source[0], fresh) : []
    if (triedWitness(matches) !== triedWitness(cups)) {
      setReread(fresh)
      setError('Прошлая чашка или исходная запись изменилась. Чашка не открыта: проверь журнал.')
      return
    }
    if (history.some(cup => triedWitness([cup]) === triedWitness([cups[0]])))
      navigate({ name: 'entry', id: cups[0].id })
    else window.location.reload()
  }
  const triedNote = (cups: BrewLog[], f: TrialField, v: typeof value) => cups.length > 0 && <div role="status">
    <p className="small">Прошлая чашка с такими же записанными настройками: <b>{fmtDate(cups[0].startedAt)}</b>
      {cups.length > 1 && ` · всего таких: ${cups.length}`}. Повторить можно.</p>
    <button type="button" className="linkBtn" onClick={() => openTried(cups, f, v)}>
      {history.some(cup => triedWitness([cup]) === triedWitness([cups[0]]))
        ? 'Открыть ту чашку' : 'Обновить журнал, чтобы открыть чашку'}
    </button>
  </div>
  const trialAction = tried.length ? 'Всё равно повторить' : 'Попробовать этот вариант'
  const grindAction = guidedTried.length ? 'Всё равно повторить' : study && guidedGrindProposal?.actionLabel ? 'Заварить пробу' : guidedGrindProposal?.actionLabel ?? 'Попробовать более крупный помол'
  const startProposed = trialProposal
    ? () => {
      // Recompute against current profile before acting on the displayed hypothesis.
      const fresh = proposeTasteTrial(plan, tasteAnswers, loadProfile().grinder)
      if (fresh.kind !== 'trial' || fresh.field !== trialProposal.field || fresh.value !== trialProposal.value) {
        setError('Предложение изменилось. Выберите цель заново.')
        return
      }
      startTrial({ field: fresh.field, value: fresh.value, seen: triedWitness(tried) })
    }
    : undefined

  const selectedGoal = guidedFirst && guidedOpen ? improveOptions.find(item => item.value === effectiveImprove) : undefined
  const answerRow = guidedFirst && !doseTrialIntent && <div className="cup-options guided-answer" role="group" aria-label="Хочешь улучшить?">
    <button type="button" aria-pressed={guidedOpen} disabled={!showTrial} onClick={() => answerChange(true)}>Да</button>
    <button type="button" aria-pressed={wantsChange === false} onClick={() => answerChange(false)}>Нет</button>
  </div>
  // One actor owns the current decision. A linked comparison owns its own
  // observation; a concrete proposal takes over after the user chooses Yes.
  const questionCard = study && !!feedback && guidedFirst && !doseTrialIntent && !comparisonNearTaste && !guidedOpen && showTrial
  const questionHero = questionCard && wantsChange !== false && showHints(loadSkillLevel())
  const GoalFrame = guidedFirst ? 'details' : Fragment
  const numericField = trialProposal?.field === 'doseOnlyG' ? 'doseG' : trialProposal?.field === 'doseG' || trialProposal?.field === 'waterG' || trialProposal?.field === 'tempC' ? trialProposal.field : undefined
  const numericSuffix = numericField === 'tempC' ? ' °C' : ' г'
  const numericBefore = numericField ? planValue(plan, numericField, numericSuffix) : undefined
  const briefReason = trialProposal && (effectiveImprove === 'too-strong' || effectiveImprove === 'too-weak')
    ? trialProposal.field === 'doseOnlyG' ? 'Меньше кофе, вода и клапан те же: проверим крепость. Залив не растёт. Помол по плану не меняется.'
      : numericField === 'doseG' ? (trialProposal.value < plan.doseG ? 'Меньше кофе при той же воде: проверим крепость.' : 'Больше кофе при той же воде: проверим насыщенность и тело.')
      : numericField === 'waterG' ? (trialProposal.value < plan.waterG ? 'Меньше воды при той же дозе: проверим насыщенность и тело.' : 'Больше воды при той же дозе: проверим крепость.')
        : trialProposal.why
    : trialProposal?.why
  // Recipe32: the chosen goal and before/after values already explain the action.
  // Keep the plan facts and a single sensory check instead of repeating rationale.
  const studyTitle = trialProposal && numericField
    ? numericField === 'doseG' ? (trialProposal.value < plan.doseG ? 'Уменьши дозу' : 'Увеличь дозу')
      : numericField === 'waterG' ? (trialProposal.value < plan.waterG ? 'Уменьши воду' : 'Увеличь воду')
        : trialProposal.title
    : trialProposal?.title
  const studyUnchanged = trialProposal?.unchanged.map(item =>
    item === 'помол по плану не меняется' ? 'помол (план, не факт)' : item)
  const studyCompare = effectiveImprove === 'too-strong'
    ? liked.includes('flavor') ? 'Сравни крепость и сохранился ли вкус. Проба, не гарантия.'
      : 'Сравни вкус и крепость. Проба, не диагноз экстракции.'
    : effectiveImprove === 'too-weak' ? 'Сравни насыщенность и тело. Проба, не гарантия.'
      : trialProposal?.compare
  const saveRecipe = decision !== 'Не повторять' && decision !== 'Доработать' &&
    <button type="button" className="btn secondary cup-save" onClick={onSave}>
      {decision === 'Повторить' ? 'Сохранить удачный план' : 'Создать рецепт'}
    </button>
  const compactStored = study && guidedFirst
  const combinedRecord = compactStored && !doseTrialIntent && feedback
  const ActionFrame = combinedRecord ? 'div' : Fragment
  const storedLocked = decision === 'Не повторять' || decision === undefined
  const StoredFrame = compactStored ? 'details' : Fragment
  const declineAction = guidedFirst && <button type="button" className="btn secondary" onClick={() => answerChange(false)}>Не сейчас</button>
  const proposalHeader = (title: string, alreadyTried: boolean) => study
    ? <div ref={proposalAnchor} className="study-proposal-heading" data-enso-hero={showHints(loadSkillLevel()) ? '' : undefined}>
        {alreadyTried && <p className="small"><b>Уже заваривали</b></p>}
        <h3 data-enso-target>{title}</h3>
      </div>
    : <><p className="small"><b>{alreadyTried ? 'Уже заваривали' : 'Enso предлагает'}</b></p><h3>{title}</h3></>
  const ComparisonFrame = comparisonNearTaste ? 'section' : 'details'
  const comparisonVisible = comparisonNearTaste || comparing
  const comparisonPanel = comparison && source && <ComparisonFrame className={comparisonNearTaste ? "journal-comparison study-linked-comparison" : "journal-comparison"}
      {...(comparisonNearTaste ? {'aria-label':'Сравнение с исходной чашкой'} : {open:comparing,onToggle:(event:SyntheticEvent<HTMLDetailsElement>)=>setComparing(event.currentTarget.open)})}>
      {comparisonNearTaste ? <h2>Сравнение с исходной чашкой</h2> : <summary>Сравнить с исходной чашкой</summary>}
      {waterTrial && <p className="small">
        {waterTrialMessage[waterTrial]} Одна проба не объясняет разницу во вкусе.
      </p>}
      {comparison.switchSummary && <p>{comparison.switchSummary}</p>}
      {!waterTrial && !comparisonNearTaste && <p className="small">Одна проба не доказывает причину различия вкуса.</p>}
      {study && <CupComparisonSummary first={source} second={log} comparison={comparison} active={comparisonVisible && !guidedOpen} />}
      {!waterTrial && comparisonNearTaste && <p className="small">Одна проба не доказывает причину различия вкуса.</p>}
      {!study && comparison.keyChanges.length > 0 && <ul aria-label="Что изменилось в плане">
        {comparison.keyChanges.map(row => <li key={row.label}>{row.label}: {row.first} → {row.second}</li>)}
      </ul>}
      {study && <p className="study-taste-pair"><strong>Вкус</strong> · А — {comparison.rows.find(row=>row.label==='Отметка вкуса')?.first ?? 'не отмечен'} · Б — {comparison.rows.find(row=>row.label==='Отметка вкуса')?.second ?? 'не отмечен'}</p>}
      <ComparisonDetail {...(study ? {className:"study-comparison-detail"} : {})}>
        {study && <summary>Подробнее · все параметры чашек</summary>}
      <table>
        <caption>{source.title} → {log.title}</caption>
        <thead><tr><th scope="col">Параметр</th><th scope="col">Было</th><th scope="col">Сейчас</th></tr></thead>
        <tbody>
          <tr><th scope="row">Мой выбор</th><td>{readDecision(source) ?? '—'}</td><td>{decision ?? '—'}</td></tr>
          {comparison.water && <tr style={{ overflowWrap: 'anywhere' }}>
            <th scope="row">Вода</th><td>{comparison.water.first}</td><td>{comparison.water.second}</td>
          </tr>}
          {(hasUserReportedBrewLogField(source, 'notes') || hasUserReportedBrewLogField(log, 'notes')) && <tr style={{ overflowWrap: 'anywhere' }}>
            <th scope="row">Заметка о вкусе</th>
            <td>{hasUserReportedBrewLogField(source, 'notes') ? source.notes : '—'}</td>
            <td>{hasUserReportedBrewLogField(log, 'notes') ? log.notes : '—'}</td>
          </tr>}
          {comparison.rows.map(row => <tr key={row.label}>
            <th scope="row">{row.label}</th><td>{row.first ?? '—'}</td><td>{row.second ?? '—'}</td>
          </tr>)}
        </tbody>
      </table>
      </ComparisonDetail>
      {comparison.context.length > 0 && <p className="small">{comparison.context.join(' · ')}</p>}
      {comparisonVisible && <SavedExtractionComparison first={source} second={log} picked={picked} onPick={(index, recordId) =>
        setPicked(prev => index === 0 ? [recordId, prev[1]] : [prev[0], recordId])} />}
      {source.method === 'v60' && log.method === 'v60' && (
        <ExtractionComparison key={JSON.stringify([source.id, log.id])}
          firstTitle={source.title} secondTitle={log.title} />
      )}
    </ComparisonFrame>
  return <>
    {comparisonNearTaste && comparisonPanel}
    <section className={compactTrial ? "cup-decision study-explicit-trial" : "cup-decision"} aria-label="Быстрая оценка">
    {questionCard ? <div ref={questionAnchor} className="study-cup-question" data-enso-hero={questionHero ? '' : undefined}
      data-ready-to-improve={recordedTaste && wantsChange === undefined ? '' : undefined}>
      <h2 ref={heading} data-enso-target={questionHero ? '' : undefined}>Хочешь улучшить?</h2>
      {answerRow}
    </div> : <h2 ref={heading} tabIndex={doseTrialIntent ? -1 : undefined}>
      {doseTrialIntent ? (plan.method === 'v60' ? 'Новая проба V60: один параметр' : 'Новая проба: один параметр') : guidedFirst ? (selectedGoal ? 'Следующая проба' : 'Хочешь улучшить?') : 'Что дальше?'}
    </h2>}
    {study && guidedFirst && <LivingEnsoCue anchor={questionAnchor} stay
      enabled={questionHero} scene={questionHero ? 'cup-question' : ''} />}
    {doseTrialIntent && <p className="small">Исходная чашка: <strong>{log.title}</strong>. Оценка чашки останется прежней.</p>}
    {doseTrialIntent && decision === 'Не повторять' &&
      <p className="small">Для этой чашки выбрано «Не повторять». Чтобы всё же сделать пробу, сначала измените свой выбор.</p>}
    {!questionCard && !selectedGoal && answerRow}
    {guidedFirst && doseTrialIntent && wantsChange === false && showTrial && <button type="button" className="btn secondary" onClick={() => answerChange(true)}>Выбрать другую цель</button>}
    {guidedFirst && decision === 'Не повторять' && !doseTrialIntent &&
      <p className="small">Выбрано «Не повторять». Чтобы открыть новую пробу, сначала измени этот выбор.</p>}
    {decision === undefined &&
      <p className="small" role="status">Не удалось загрузить отметку. Рецепт всё ещё можно сохранить.</p>}
    {error && <p role="alert">{error}</p>}
    {resumeTrial && pending && mayResume(decision) && resumeTrial.recipes.length > 1 &&
      <label>Незавершённая проба
        <select className="select" value={pending.id} onChange={event => {
          setSelectedId(event.target.value)
          if (duplicate) setDraft('')
          if (guidedDuplicate) setGuidedGrind('')
          setConfirmedSameGrinder(false)
        }}>
          {resumeTrial.recipes.map(recipe =>
            <option key={recipe.id} value={recipe.id}>{trialLabel(recipe)}</option>)}
        </select>
      </label>}
    {resumeTrial && pending && mayResume(decision) && <button type="button" className="btn secondary" onClick={() => resumeExact(pending.id)}>Продолжить пробу · {trialLabel(pending)}</button>}
    {study && guidedFirst && <LivingEnsoCue anchor={proposalAnchor} stay
      enabled={guidedOpen && !!(trialProposal || guidedGrindProposal)}
      scene={guidedOpen && (trialProposal || guidedGrindProposal) ? `proposal:${effectiveImprove}:${clarify ?? ''}` : ''} />}
    {guidedOpen && <div className="taste-guided" aria-label="Следующая проба">
      {!selectedGoal && <h3 ref={guidedFirst ? goalHeading : undefined} tabIndex={guidedFirst ? -1 : undefined}>Что хочется улучшить?</h3>}
      <GoalFrame {...(guidedFirst ? {className: 'guided-goal-choice', ref: goalDetails, open: selectedGoal ? undefined : true} : {})}>
      {guidedFirst && <summary ref={goalSummary} hidden={!selectedGoal}>Цель: <strong>{selectedGoal?.label}</strong> · Изменить</summary>}
      {selectedGoal && answerRow}
      {recordedTaste && <p className="small">Уже отмечено: {TASTE_LABEL[recordedTaste]}.</p>}
      <div className="lotChips" role="group" aria-label="Что хочется улучшить">
        {improveOptions.map(option => <button key={option.value} type="button"
          className={'chip' + (effectiveImprove === option.value ? ' on' : '')}
          aria-pressed={effectiveImprove === option.value} onClick={() => pickImprove(option.value)}>{option.label}</button>)}
      </div>
      <details className="taste-liked">
        <summary>Что понравилось? <small>{liked.length ? `выбрано: ${liked.length}` : 'необязательно'}</small></summary>
        <div className="lotChips" role="group" aria-label="Что понравилось">
          {likedOptions.map(([option, label]) => <button key={option} type="button"
            className={'chip' + (liked.includes(option) ? ' on' : '')}
            aria-pressed={liked.includes(option)} onClick={() => toggleLiked(option)}>{label}</button>)}
        </div>
      </details>
      </GoalFrame>
      {tasteProposal?.kind === 'question' && <fieldset className="taste-question">
        <legend>{tasteProposal.question}</legend>
        {tasteProposal.options.map(option => <button key={option.value} type="button"
          className={'chip' + (clarify === option.value ? ' on' : '')}
          aria-pressed={clarify === option.value} onClick={() => setClarify(option.value)}>{option.label}</button>)}
      </fieldset>}
      {trialProposal && guidedFirst && <div className="taste-trial guided-proposal">
        {proposalHeader(study ? studyTitle ?? trialProposal.title : trialProposal.title, tried.length > 0)}
        {guidedFirst && numericField ? <div className="guided-parameter">
          <span>{numericField === 'doseG' ? 'Кофе' : numericField === 'waterG' ? 'Вода' : 'Температура'}</span>
          <div className="guided-values"><div><small>Было</small><strong>{numericBefore ?? '—'}</strong></div><span aria-hidden="true">→</span><div><small>Проба</small><strong>{trialProposal.value}{numericSuffix}</strong></div></div>
        </div> : <dl>
          <div><dt>Было</dt><dd>{trialProposal.was}</dd></div>
          <div><dt>Проба</dt><dd>{trialProposal.next}</dd></div>
        </dl>}
        {!study && <p className="small">{briefReason}</p>}
        {guidedFirst ? <p className="small guided-locked-essential">Без изменений: {(study ? studyUnchanged ?? trialProposal.unchanged : trialProposal.unchanged.slice(0, 2)).join(' · ')}.{!study && <> <b>Проба, не гарантия.</b></>}</p> : <>
          <p className="small"><b>Что сравнить:</b> {trialProposal.compare}</p>
          <p className="small">Это пробная гипотеза, а не гарантия или измеренный оптимум.</p>
        </>}
        {trialProposal.capacity && <p className="small" role="note">{trialProposal.capacity}</p>}
        {trialDuplicate && <p role="status">Такая проба уже есть.</p>}
        {triedNote(tried, trialProposal.field, trialProposal.value)}
        {study && <p className="small study-trial-check">{studyCompare}</p>}
        <div className={guidedFirst ? 'guided-proposal-actions' : undefined}>
          {trialDuplicate
            ? <button type="button" className="btn" onClick={() => resumeExact(trialDuplicate.id)}>Продолжить этот вариант · {trialLabel(trialDuplicate)}</button>
            : <button type="button" className="btn" onClick={() => startProposed?.()}>{trialAction}</button>}
          {declineAction}
        </div>
        {!study && <details className="compact-explainer"><summary>Остальное без изменений · почему</summary>
          {guidedFirst && <><dl><div><dt>Было</dt><dd>{trialProposal.was}</dd></div><div><dt>Проба</dt><dd>{trialProposal.next}</dd></div></dl>
            <p className="small">{trialProposal.why}</p>
            <p className="small"><b>Что сравнить:</b> {trialProposal.compare}</p>
            <p className="small">Это пробная гипотеза, а не гарантия или измеренный оптимум.</p></>}
          <p className="small"><b>Не изменится:</b> {trialProposal.unchanged.join(' · ')}.</p>
        </details>}
      </div>}
      {trialProposal && !guidedFirst && <div className="taste-trial">
        <p className="small"><b>{tried.length ? 'Уже заваривали' : 'Enso предлагает'}</b></p>
        <h3>{trialProposal.title}</h3>
        <dl>
          <div><dt>Было</dt><dd>{trialProposal.was}</dd></div>
          <div><dt>Проба</dt><dd>{trialProposal.next}</dd></div>
        </dl>
        <p className="small">{trialProposal.why}</p>
        <p className="small"><b>Что сравнить:</b> {trialProposal.compare}</p>
        <p className="small">Это пробная гипотеза, а не гарантия или измеренный оптимум.</p>
        <details className="compact-explainer"><summary>Остальное без изменений · почему</summary>
          <p className="small"><b>Не изменится:</b> {trialProposal.unchanged.join(' · ')}.</p>
        </details>
        {trialProposal.capacity && <p className="small" role="note">{trialProposal.capacity}</p>}
        {triedNote(tried, trialProposal.field, trialProposal.value)}
        {trialDuplicate
          ? <><p role="status">Такая проба уже есть.</p><button type="button" className="btn" onClick={() => resumeExact(trialDuplicate.id)}>Продолжить этот вариант · {trialLabel(trialDuplicate)}</button></>
          : <button type="button" className="btn" onClick={() => startProposed?.()}>{trialAction}</button>}
      </div>}
      {guidedGrindProposal && guidedFirst && <div className="taste-trial guided-proposal guided-grind-proposal">
        {proposalHeader(guidedGrindProposal.title, guidedTried.length > 0)}
        <div className="guided-parameter">
          <span>Помол</span>
          <div className="guided-values guided-grind-values">
            <div><small>Было</small><strong>{guidedGrindProposal.was}</strong></div>
            <span aria-hidden="true">→</span>
            <label className="guided-grind-value">
              <small>Проба{scaleWord ? ` · ${scaleWord}` : ''}</small>
              <input className="taste-grind-input" inputMode="text" maxLength={200} value={guidedGrind}
                placeholder="Укажи" aria-label="Настройка для пробного помола"
                aria-describedby={guidedHelpId} aria-invalid={!!guidedValue && !guidedValid}
                onChange={event => { setGuidedGrind(event.target.value); setError('') }} />
            </label>
          </div>
        </div>
        <p className="small" id={guidedHelpId}>{guidedValue && !guidedValid
          ? (guidedGrindProposal.confirmSameGrinder && !confirmedSameGrinder ? 'Подтверди ту же кофемолку.' : 'Укажи другую настройку.')
          : scaleWord ? `Укажи новое значение (${scaleWord}).` : 'Укажи новое значение по своей шкале.'}</p>
        {guidedGrindProposal.confirmSameGrinder && <label className="guided-grinder-confirm">
          <input type="checkbox" checked={confirmedSameGrinder} onChange={event => setConfirmedSameGrinder(event.target.checked)} />
          Да, использую ту же кофемолку: {grinderLabel(plan.grind)}
        </label>}
        <p className="small guided-locked-essential">Остальной план без изменений: {(study ? guidedGrindProposal.unchanged : guidedGrindProposal.unchanged.slice(0, 2)).join(' · ')}. <b>Проба, не гарантия.</b></p>
        {guidedDuplicate && <p role="status">Такая проба уже есть. Продолжи её.</p>}
        {triedNote(guidedTried, 'grind', guidedValue)}
        <div className={guidedFirst ? 'guided-proposal-actions' : undefined}>
          {guidedDuplicate
            ? <button type="button" className="btn" onClick={() => resumeExact(guidedDuplicate.id)}>Продолжить этот вариант · {trialLabel(guidedDuplicate)}</button>
            : <button type="button" className="btn taste-grind-submit" disabled={!guidedValid} onClick={() => startTrial({field: 'grind', value: guidedValue, seen: triedWitness(guidedTried)})}>{grindAction}</button>}
          {declineAction}
        </div>
        {study ? <div className="study-trial-check">
          {plan.method !== 'moccamaster' && <p className="small">{guidedGrindProposal.next}</p>}
          <p className="small">{guidedGrindProposal.why} {guidedGrindProposal.compare}</p>
        </div> : <details className="compact-explainer"><summary>Остальное без изменений · почему</summary>
          <p className="small"><b>Шаг:</b> {guidedGrindProposal.next}</p>
          <p className="small"><b>Не изменится:</b> {guidedGrindProposal.unchanged.join(' · ')}.</p>
          <p className="small">{guidedGrindProposal.why}</p>
          <p className="small"><b>Что сравнить:</b> {guidedGrindProposal.compare}</p>
        </details>}
      </div>}
      {guidedGrindProposal && !guidedFirst && <div className="taste-trial">
        <p className="small"><b>{guidedTried.length ? 'Уже заваривали' : 'Enso предлагает'}</b></p>
        <h3>{guidedGrindProposal.title}</h3>
        <dl>
          <div><dt>Было</dt><dd>{guidedGrindProposal.was}</dd></div>
          <div><dt>Шаг</dt><dd>{guidedGrindProposal.next}</dd></div>
        </dl>
        <p className="small"><b>Что сравнить:</b> {guidedGrindProposal.compare}</p>
        <details className="compact-explainer"><summary>Остальное без изменений · почему</summary>
          <p className="small"><b>Не изменится:</b> {guidedGrindProposal.unchanged.join(' · ')}.</p>
          <p className="small">{guidedGrindProposal.why}</p>
        </details>
        <p className="small" id={guidedHelpId}>{!sameGrinder ? 'Профиль не подтверждён: сверь ту же кофемолку. ' : 'Та же кофемолка. '}{guidedValue && !guidedValid ? 'Укажи другую настройку.' : 'Введи свою настройку.'}</p>
        <label>Настройка для пробного помола
          <input className="taste-grind-input" inputMode="text" maxLength={200} value={guidedGrind} placeholder={guidedGrindProposal.was}
            aria-describedby={guidedHelpId} aria-invalid={!!guidedValue && !guidedValid}
            onChange={event => { setGuidedGrind(event.target.value); setError('') }} />
        </label>
        {triedNote(guidedTried, 'grind', guidedValue)}
        {guidedDuplicate
          ? <><p role="status">Такая проба уже есть. Продолжи её.</p><button type="button" className="btn" onClick={() => resumeExact(guidedDuplicate.id)}>Продолжить этот вариант · {trialLabel(guidedDuplicate)}</button></>
          : <button type="button" className="btn taste-grind-submit" disabled={!guidedValid} onClick={() => startTrial({field: 'grind', value: guidedValue, seen: triedWitness(guidedTried)})}>{grindAction}</button>}
      </div>}
      {tasteProposal?.kind === 'none' && <>
        <p className="small"><b>{tasteProposal.title}.</b> {tasteProposal.reason}</p>
        {tasteProposal.needsGrinder && <button type="button" className="btn secondary" onClick={startNewBaseCup}>Новая базовая чашка с текущей кофемолкой</button>}
      </>}
      {guidedFirst && <InCupTasteOption key={`${effectiveImprove}:${clarify}`} answers={tasteAnswers} />}
    </div>}
    <ActionFrame {...(combinedRecord ? {className:"study-cup-actions"} : {})}>
      {combinedRecord && !guidedOpen && saveRecipe}
      {showTrial && <details className="taste-manual">
        <summary>Настроить вручную</summary>
        {manualTrial}
      </details>}
    </ActionFrame>
    <StoredFrame {...(compactStored ? {className: combinedRecord ? 'guided-stored-decision study-rating study-cup-feedback study-cup-record' : 'guided-stored-decision',
      open: storedLocked || storedOpen || (combinedRecord && combinedRecord.forceOpen),
      // A forced-open block also reports here, so it stays open once the mark unlocks it.
      onToggle: (event: SyntheticEvent<HTMLDetailsElement>) => setStoredOpen(event.currentTarget.open)} : {})}>
      {compactStored && <summary hidden={storedLocked}>{combinedRecord ? <>Дополнить запись <small>{decision ?? 'без отметки'} · {combinedRecord.summary}</small></> : <>Отметка чашки · {decision ?? 'не указана'}</>}</summary>}
      {guidedFirst && <p className="small">{combinedRecord ? 'Отметка для чашки' : 'Отметка для чашки — отдельный выбор:'}</p>}
      <div className="cup-options cup-stored-options" role="group" aria-label="Отметка для чашки">
        {decisions.map(option => <button key={option} type="button" aria-pressed={option === decision}
          disabled={decision === undefined} onClick={() => choose(option)}>{option}</button>)}
      </div>
      {combinedRecord && <div className="study-cup-feedback-fields">{combinedRecord.content}</div>}
      {compactStored && (!combinedRecord || guidedOpen) && saveRecipe}
    </StoredFrame>
    {!comparisonNearTaste && comparisonPanel}
    {!compactStored && saveRecipe}
    </section>
  </>
}
