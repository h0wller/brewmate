import { AddPlanWater, PlanGrinder } from './RecipeContext'
import { canMarkAsRoasterPlan, confirmedRoasterSource, makeRoasterSource, readRoasterUrl } from './beans/roasterPlan'
import { findLotReference } from './beans/lotReference'
import { planValue } from './brewlog/repeatPlan'
import './recipeJournal.css'
import './recipeEditor.css'
import { canDeferRecipeBackConfirmation, registerRecipeExitGuard } from './useRoute'
import { stableJson } from './sync/merge'
import { useMemo, useId, useRef, useState, useLayoutEffect } from 'react'
import type { BeanProfile, BrewLog, BrewStep, Grind, GrinderProfile, Recipe } from './types'
import { uid } from './storage'
import type { RecipeListSnapshot, RecipeSaveIntent, RecipeSaveFailure } from './recipeListStorage'
import { inspectActiveBrewSession } from './brewlog/activeSession'
import { firstBrewPlan } from './firstBrew'
import { GRIND_SIZES, SIZE_LABEL } from './grinders/size'
import type { GrindSize } from './grinders/size'
import { METHODS, SWITCH_STARTER_NOTES } from './beans/engine'
import { brewingMethods, recipeBeanLabel, recipeSuggestion, starter, type BrewMethod } from './recipeStart'
import { formatGrind, normalizeGrind, sameGrinderProfile } from './grinders/grind'
import { assertProfileWritable, grindFor, GRINDER_KEY, loadProfile } from './grinders/profile'
import { readConfirmedSection } from './useConfirmedSection'
import { recipeGrindView } from './grinders/recipeSetting'
import { fromDose, fromWater, ratioOf, v60WaterHint } from './recipeScale'
import type { Base } from './recipeScale'
import { moccamasterModeForPlan, moccamasterNotes, resizeMoccamasterWater } from './moccamasterPlan'
import { GrinderConverter } from './GrinderConverter'
import { NumField } from './NumField'
import { HelpTip } from './companion/HelpTip'
import { WATER_TDS_BAND_LABEL } from './water/tds'
import type { WaterTdsBand } from './water/tds'
import { sameWaterRecord } from './brewlog/waterTrial'
import { describeWater, loadWaterProfiles, supportsCupWater, waterSnapshot } from './water/profiles'
import { PLAN_ORIGIN_LABEL, editedSource, isSharedCopy } from './planOrigin'

type PlanFields = Pick<Recipe, 'doseG' | 'waterG' | 'tempC' | 'grind' | 'steps' | 'waterTdsBand'>
interface AppliedPlan {
  kind: 'history' | 'roaster' | 'base'
  source: string
  reason: string
  considered: string[]
  lotSourceUrl?: string
  plan: PlanFields
}

/** A saved origin must describe the plan that was applied, not the suggestion shown later. */
const samePlanFields = (a: PlanFields, b: PlanFields) =>
  a.doseG === b.doseG && a.waterG === b.waterG && a.tempC === b.tempC && a.waterTdsBand === b.waterTdsBand &&
  stableJson(a.steps) === stableJson(b.steps) && stableJson(a.grind) === stableJson(b.grind)

const historyGrindChanged = 'Профиль кофемолки изменился или не подтверждён. Обновите редактор и выберите настройки заново.'

// Read only: a stale editor must not copy a stored setting after another tab changes the grinder.
function storedGrindStillCurrent(grind: Grind | undefined) {
  if (!grind?.setting && !grind?.grinder) return true
  const confirmed = readConfirmedSection(GRINDER_KEY, loadProfile, assertProfileWritable)
  return confirmed.raw !== undefined && sameGrinderProfile(grind.grinder, confirmed.value.grinder)
}

export function RecipeEditor({
  initial,
  protectedGrind = false,
  preset,
  beans, recipes = [], logs = [], deleted = {},
  profile,
  onSave,
  editSnapshot,
  onAddBean,
  onCancel,
  onDelete,
}: {
  initial?: Recipe
  protectedGrind?: boolean
  preset?: 'v60-starter'
  recipes?: readonly Recipe[]
  logs?: readonly BrewLog[]
  deleted?: Record<string, number>
  beans: readonly BeanProfile[]
  profile: GrinderProfile
  editSnapshot?: RecipeListSnapshot
  onAddBean?: (name: string, select: (id: string) => void) => Promise<boolean>
  onSave: (r: Recipe, intent?: RecipeSaveIntent, baseline?: RecipeListSnapshot) => boolean | void | RecipeSaveFailure | Promise<boolean | void | RecipeSaveFailure>
  onCancel: () => void
  onDelete?: (id: string, baseline?: RecipeListSnapshot) => boolean | void
}) {
  /* ленивая инициализация: новый id и время считаются один раз, а не на каждый рендер */
  const [r, setRecipe] = useState<Recipe>(
    () => initial ?? {
      id: uid(),
      ...(preset === 'v60-starter' ? firstBrewPlan() : {
        title: '',
        method: 'v60',
        ...starter('v60'),
      }),
      createdAt: Date.now(),
    }
  )

  const waterSelectId = useId()
  const [waterChoices, setWaterChoices] = useState(() => {
    try { return loadWaterProfiles() }
    catch { return null }
  })
  const plannedWater = waterSnapshot(r.waterPlan)
  const waterChoice = plannedWater && waterChoices?.find(p => sameWaterRecord(p, plannedWater))
  const [method, setMethod] = useState<BrewMethod>('v60')
  const { beanId: selectedBean, beanRoastDate } = r
  const selectedLot = findLotReference(beans.find(bean => bean.id === selectedBean)?.name ?? '')
  const suggestion = useMemo(() => recipeSuggestion(method, { beanId: selectedBean, beanRoastDate },
    recipes, logs, deleted, selectedLot, { grinder: profile.grinder }), [method, selectedBean, beanRoastDate, recipes, logs, deleted, selectedLot, profile.grinder])
  const { historical, source, plan } = suggestion
  // The method template supplies a size, not a setting on a particular dial.
  // Never replace a setting from a saved plan or journal with today's grinder.
  const offerSize = !historical && profile.grinder ? plan.grind?.size : undefined
  const offeredGrind = offerSize
    ? (plan.grind?.setting ? plan.grind : grindFor(profile, offerSize))
    : plan.grind
  const offerCalibration = offerSize && !plan.grind?.setting
    ? recipeGrindView(plan.grind, profile, profile.grinder)
    : undefined
  const methodLabel = typeof r.method === 'string' ? METHODS[r.method as BrewMethod]?.label ?? r.method : 'Метод неизвестен'
  const switching = !initial && method !== r.method
  // Never attach today's grinder or calibration to a saved setting.
  const [borrowedGrind, setBorrowedGrind] = useState((initial?.method === 'v60' || initial?.method === 'hario-switch' || initial?.method === 'moccamaster') &&
    !sameGrinderProfile(initial.grind?.grinder, profile.grinder))
  const [appliedProfileSetting, setAppliedProfileSetting] = useState<{ size: GrindSize; value: string }>()
  const [roasterEdit, setRoasterEdit] = useState<{ url: string; source?: Recipe['roasterSource'] }>()
  const roasterEdited = roasterEdit !== undefined
  const roasterUrl = roasterEdit?.url ?? (initial && confirmedRoasterSource(initial)?.url) ?? ''
  // A bean or size edit can clear the suggested origin while retaining the dial setting.
  const [storedGrind, setStoredGrind] = useState<Grind>()
  const [appliedPlan, setAppliedPlan] = useState<AppliedPlan | null>(null)
  const [errorMsg, setErrorMsg] = useState('')
  const [offerError, setOfferError] = useState('')
  const [saveFailure,setSaveFailure] = useState<RecipeSaveFailure>()
  const [saving,setSaving] = useState(false)
  const savingRef = useRef(false)
  const saveButton = useRef<HTMLButtonElement>(null)
  const restoreSaveFocus = useRef(false)
  useLayoutEffect(() => {
    if (!saving && restoreSaveFocus.current) {
      restoreSaveFocus.current = false
      saveButton.current?.focus({ preventScroll: true })
    }
  }, [saving])
  const [baseline] = useState(editSnapshot)
  const [initialDraft] = useState(() => stableJson(r))
  const dirty = stableJson(r) !== initialDraft || roasterEdited || appliedPlan !== null || switching
  const dirtyRef = useRef(dirty)
  useLayoutEffect(() => { dirtyRef.current = dirty }, [dirty])
  useLayoutEffect(() => registerRecipeExitGuard(() =>
    !dirtyRef.current || window.confirm('Есть несохранённые изменения рецепта. Выйти без сохранения?')), [])
  const [showConverter, setShowConverter] = useState(false)
  const titleId = useId()
  const beanId = useId()
  const settingId = useId()
  // The actual V60/Switch repeat contract requires positive finite masses.
  // Empty temperature remains the existing unknown sentinel, not a required amount.
  const requiresAmounts = r.method === 'v60' || r.method === 'hario-switch'
  const [amountError, setAmountError] = useState<{ field: 'doseG' | 'waterG' }>()
  const amountErrorId = useId()
  const doseInput = useRef<HTMLInputElement>(null)
  const waterInput = useRef<HTMLInputElement>(null)
  const validAmount = (value: number) => Number.isFinite(value) && value > 0
  const validDuration = (step: BrewStep) => Number.isFinite(step.duration) && step.duration > 0
  const [stepError, setStepError] = useState<{ index: number }>()
  const stepErrorId = useId()
  // Presentation only: which editor parts are expanded.
  const [openSteps, setOpenSteps] = useState<ReadonlySet<number>>(() => new Set())
  const [grindToggle, setGrindToggle] = useState<boolean>()
  const [waterToggle, setWaterToggle] = useState<boolean>()
  const durationInputs = useRef<Array<HTMLInputElement | null>>([])
  const showStepError = stepError !== undefined && r.steps.some(step => !validDuration(step))
  useLayoutEffect(() => {
    if (!stepError) return
    const input = durationInputs.current[stepError.index]
    input?.focus({ preventScroll: true })
    input?.scrollIntoView({ block: 'center', inline: 'nearest' })
  }, [stepError])

  const invalidAmount = amountError && requiresAmounts && !validAmount(r[amountError.field])
    ? amountError.field : undefined
  const setR = (next: Recipe) => {
    if (amountError && (validAmount(next[amountError.field]) ||
        (next.method !== 'v60' && next.method !== 'hario-switch'))) setAmountError(undefined)
    if (stepError && next.steps.every(validDuration)) setStepError(undefined)
    setRecipe(next)
  }
  useLayoutEffect(() => {
    if (!invalidAmount) return
    const input = invalidAmount === 'doseG' ? doseInput.current : waterInput.current
    input?.focus({ preventScroll: true })
    input?.scrollIntoView({ block: 'center', inline: 'nearest' })
  }, [amountError, invalidAmount])

  const converterToggle = useRef<HTMLButtonElement>(null)
  const closeConverter = () => {
    setShowConverter(false)
    converterToggle.current?.focus()
  }

  const set = (p: Partial<Recipe>) => {
    setErrorMsg('')
    setR({ ...r, ...p })
  }

  /* Пропорция воды к кофе. Включена по умолчанию: меняешь кофе — вода пересчитывается по ней
     (и шаги вместе с водой), меняешь воду — пересчитывается кофе. 🔓 — править числа независимо. */
  const [locked, setLocked] = useState(true)
  const [lockedRatio, setLockedRatio] = useState(() => ratioOf(r.doseG, r.waterG) ?? 16)
  const ratio = locked ? lockedRatio : ratioOf(r.doseG, r.waterG)
  /* снимок воды и шагов до правок: пересчёт идёт от него, чтобы не копить округление */
  const baseRef = useRef<Base>({ water: r.waterG, steps: r.steps })
  const machineWaterEdited = useRef(false)
  const rebase = (next: Recipe) => {
    const target = next.steps.at(-1)?.pourTo
    // During an incomplete independent water edit, a dose or duration edit
    // must not replace the valid machine geometry with the invalid input.
    const machineTarget = machineWaterEdited.current && next.method === 'moccamaster' &&
      target !== undefined && moccamasterModeForPlan(next.steps, target) ? target : undefined
    baseRef.current = { water: machineTarget ?? next.waterG, steps: next.steps }
  }
  const update = (next: Recipe, rebaseToo = true) => { setR(next); if (rebaseToo) rebase(next) }

  const takeSettings = () => {
    if (historical && !storedGrindStillCurrent(plan.grind)) {
      setOfferError(historyGrindChanged)
      return
    }
    setOfferError('')
    if (method !== 'v60') setRoasterEdit(undefined)
    const { doseG, waterG, tempC, steps, waterTdsBand } = plan
    update({ ...r, method, doseG, waterG, tempC, steps, grind: offeredGrind,
      waterTdsBand: waterTdsBand ?? r.waterTdsBand,
      title: preset && r.title === firstBrewPlan().title && method !== 'v60' ? '' : r.title })
    setLockedRatio(ratioOf(doseG, waterG) ?? 16)
    setAppliedProfileSetting(offerSize && offeredGrind?.setting
      ? { size: offerSize, value: offeredGrind.setting } : undefined)
    setStoredGrind(historical ? plan.grind : undefined)
    setBorrowedGrind(historical)
    setAppliedPlan({
      kind: suggestion.kind, source: suggestion.source, reason: suggestion.reason,
      considered: suggestion.considered,
      ...(suggestion.lot ? { lotSourceUrl: suggestion.lot.source.url } : {}),
      plan: { doseG, waterG, tempC, steps, grind: offeredGrind, waterTdsBand: waterTdsBand ?? r.waterTdsBand },
    })
    setErrorMsg('')
  }

  const setDose = (doseG: number) => {
    if (locked && doseG > 0 && lockedRatio > 0) setR({ ...r, ...fromDose(baseRef.current, lockedRatio, doseG) })
    else update({ ...r, doseG })
  }
  const setWater = (waterG: number) => {
    if (locked && waterG > 0 && lockedRatio > 0) setR({ ...r, ...fromWater(baseRef.current, lockedRatio, waterG) })
    else if (!locked && r.method === 'moccamaster' && baseRef.current.steps.at(-1)?.pourTo === baseRef.current.water && moccamasterModeForPlan(baseRef.current.steps, baseRef.current.water)) {
      machineWaterEdited.current = true
      const steps = resizeMoccamasterWater(baseRef.current.steps, baseRef.current.water, waterG)
      // Preserve the last valid source through intermediate input (e.g. empty,
      // 1, 10, 100, 1000). Do not silently clamp prewet or alter dose.
      setR({ ...r, waterG, steps: steps ?? r.steps })
    } else update({ ...r, waterG })
  }
  const setRatio = (x: number) => {
    if (!(x > 0)) return
    setLockedRatio(x)
    setLocked(true)
    if (r.doseG > 0) setR({ ...r, ...fromDose(baseRef.current, x, r.doseG) })
  }
  const toggleLock = () => {
    if (!locked && machineWaterEdited.current && r.method === 'moccamaster' && r.steps.at(-1)?.pourTo !== r.waterG) {
      setErrorMsg('Сначала исправь объём воды Moccamaster.')
      return
    }
    if (!locked) setLockedRatio(ratioOf(r.doseG, r.waterG) ?? lockedRatio)
    rebase(r)
    setLocked(!locked)
  }

  const grind: Grind = r.grind ?? {}
  const initialOrigin = initial?.planOrigin
  const shared = isSharedCopy(initial)
  const waterHint = !shared && v60WaterHint(r)
  const [newBean, setNewBean] = useState<string>()
  const [addingBean, setAddingBean] = useState(false)
  const addBean = async () => {
    if (!newBean?.trim() || !onAddBean || addingBean) return
    setAddingBean(true)
    try {
      const ok = await onAddBean(newBean.trim(), id => {
        setRecipe(prev => ({ ...prev, beanId: id, beanRoastDate: undefined }))
        setNewBean(undefined)
        setErrorMsg('')
      })
      if (!ok) setErrorMsg('Не удалось добавить зерно. Проверь хранилище и повтори попытку.')
    } finally { setAddingBean(false) }
  }
  const appliedEdited = appliedPlan !== null && !samePlanFields(appliedPlan.plan, r)
  const initialEdited = initial !== undefined && !samePlanFields(initial, r)
  const shownKind = appliedPlan?.kind ?? initialOrigin?.kind ?? suggestion.kind
  const shownLabel = shared ? 'Личная копия' : appliedPlan ? 'Применено' : PLAN_ORIGIN_LABEL[shownKind]
  const shownSource = appliedPlan
    ? (appliedEdited ? editedSource(appliedPlan.kind) : appliedPlan.source)
    : initialOrigin
      ? (initialEdited && initialOrigin.kind !== 'manual' ? editedSource(initialOrigin.kind) : initialOrigin.source)
      : source
  const shownReason = appliedPlan
    ? (appliedEdited ? 'Параметры изменены после применения подсказки.' : appliedPlan.reason)
    : initialOrigin
      ? (initialEdited ? 'Параметры изменены после сохранения плана.' : initialOrigin.reason)
      : suggestion.reason
  const shownConsidered = appliedPlan?.considered ?? initialOrigin?.considered ?? suggestion.considered
  const showingUnapplied = !initial && !appliedPlan
  const profileView = recipeGrindView(r.grind, profile)

  /* Выбор уровня меняет только крупность. Настройку из профиля применяет явная кнопка «Применить». */
  const pickSize = (size: GrindSize | undefined) => {
    set({ grind: { ...grind, size } })
  }
  const chosenGrinder = grind.grinder ?? (shared || borrowedGrind ? undefined : profile.grinder)
  const manualDial = chosenGrinder?.id === 'eureka-drogheria'
  const offerForSize = !initial && !preset && !borrowedGrind && !grind.setting && !grind.grinder &&
    profile.grinder && r.method === 'v60' ? grind.size ?? METHODS.v60.size : undefined
  const personal = offerForSize ? grindFor(profile, offerForSize).setting : profileView.offer
  const applyProfileSetting = () => {
    const size = offerForSize ?? grind.size
    if (!personal || !size) return
    set({ grind: { ...grind, size, grinder: profile.grinder, setting: personal } })
    setGrindToggle(true)
    setAppliedProfileSetting({ size, value: personal })
  }

  const setStep = (i: number, p: Partial<BrewStep>) =>
    update({ ...r, steps: r.steps.map((s, j) => (j === i ? { ...s, ...p } : s)) })

  // A display-only projection cannot replace the original grind or adopt today's grinder.
  const finalGrind = initial && protectedGrind ? initial.grind : normalizeGrind({
    ...r.grind, grinder: r.grind?.grinder ?? (shared || borrowedGrind ? undefined : profile.grinder),
  })
  const candidate = { ...r, grind: finalGrind, roasterSource: roasterEdited ? roasterEdit.source : r.roasterSource }
  const boundSource = confirmedRoasterSource(candidate)
  const bindSource = (url: string) => {
    setRoasterEdit({ url, source: makeRoasterSource(candidate, url) })
    setErrorMsg('')
  }

  const presetSaved = useRef(false)
  const save = async (intent: RecipeSaveIntent = 'normal') => {
    if (switching || savingRef.current) return
    if (preset && presetSaved.current) return
    // A resumed timer reads its plan by recipe ID, including edits from another tab.
    if (intent !== 'copy' && initial) {
      const session = inspectActiveBrewSession(window.localStorage, initial.id)
      if (session.kind !== 'none') {
        setErrorMsg(session.kind === 'present'
          ? 'У рецепта есть незавершённое заваривание. Вернитесь к таймеру и завершите его перед изменением плана.'
          : 'Не удалось проверить черновик заваривания. План не изменён.')
        return
      }
    }
    if (shared && r.grind?.grinder?.profileId && stableJson(r.grind) !== stableJson(initial?.grind)) {
      const confirmed = readConfirmedSection(GRINDER_KEY, loadProfile, assertProfileWritable)
      if (confirmed.raw === undefined || stableJson(confirmed.value.grinder) !== stableJson(r.grind.grinder) ||
          confirmed.value.redClix !== profile.redClix) {
        setErrorMsg(historyGrindChanged)
        return
      }
    }
    if (appliedProfileSetting) {
      const confirmed = readConfirmedSection(GRINDER_KEY, loadProfile, assertProfileWritable)
      if (confirmed.raw === undefined || !r.grind ||
          confirmed.value.grinder?.id !== r.grind.grinder?.id ||
          confirmed.value.grinder?.label !== r.grind.grinder?.label ||
          confirmed.value.grinder?.profileId !== r.grind.grinder?.profileId ||
          confirmed.value.redClix !== profile.redClix ||
          confirmed.value.calibration[appliedProfileSetting.size]?.trim() !== appliedProfileSetting.value) {
        setErrorMsg(historyGrindChanged)
        return
      }
    }
    if (storedGrind && r.grind?.setting === storedGrind.setting &&
        stableJson(r.grind?.grinder) === stableJson(storedGrind.grinder) &&
        !storedGrindStillCurrent(r.grind)) {
      setErrorMsg(historyGrindChanged)
      return
    }
    const steps = r.steps
    if (!r.title.trim() || !steps.length) {
      setErrorMsg('Нужны название и хотя бы один шаг')
      return
    }
    if (requiresAmounts && (!validAmount(r.doseG) || !validAmount(r.waterG))) {
      setErrorMsg('')
      setAmountError({ field: !validAmount(r.doseG) ? 'doseG' : 'waterG' })
      return
    }
    const manualNotes = moccamasterNotes('manual-prewet')
    const manualPrewetInvalid = steps.length === manualNotes.length && steps.every((step, index) => step.note?.trim() === manualNotes[index]) && steps[1].pourTo >= r.waterG
    if (r.method === 'moccamaster' && machineWaterEdited.current &&
        (!validAmount(r.waterG) || manualPrewetInvalid || steps.at(-1)?.pourTo !== r.waterG ||
          steps.some((step, i) => !Number.isFinite(step.pourTo) || step.pourTo < (steps[i - 1]?.pourTo ?? 0) || step.pourTo > r.waterG))) {
      setErrorMsg('Проверь объём воды и шаги Moccamaster. Последний шаг должен совпасть с общей водой, предсмачивание — быть меньше общего объёма.')
      return
    }
    const invalidStepIndex = steps.findIndex(step => !validDuration(step))
    if (invalidStepIndex !== -1) {
      setErrorMsg('')
      setStepError({ index: invalidStepIndex })
      setOpenSteps(prev => new Set([...prev, ...steps.flatMap((step, i) => validDuration(step) ? [] : [i])]))
      return
    }
    // The saved origin describes the applied plan; a shown suggestion that was never taken is not a source.
    const edited = appliedPlan !== null && !samePlanFields(appliedPlan.plan, r)
    const beanChanged = initial ? r.beanId !== initial.beanId || r.beanRoastDate !== initial.beanRoastDate : false
    const manualOrigin: Recipe['planOrigin'] = {
      version: 1, kind: 'manual', source: 'Свой план',
      reason: 'Подсказка не применялась: параметры введены вручную.', considered: [],
    }
    const savedOrigin = initial && (!beanChanged || shared) ? initial.planOrigin : undefined
    const savedPlanEdited = initial && !samePlanFields(initial, { ...r, steps, grind: finalGrind })
    const planOrigin: Recipe['planOrigin'] = appliedPlan ? {
      version: 1, kind: appliedPlan.kind,
      source: edited ? editedSource(appliedPlan.kind) : appliedPlan.source,
      reason: edited ? 'Параметры изменены после применения подсказки.' : appliedPlan.reason,
      considered: appliedPlan.considered,
      ...(appliedPlan.lotSourceUrl ? { lotSourceUrl: appliedPlan.lotSourceUrl } : {}),
    } : shared && savedOrigin ? {
      ...savedOrigin,
      reason: savedPlanEdited || beanChanged ? 'Рецепт получен по ссылке. Изменения сохранены только в этой копии.' : savedOrigin.reason,
    } : savedPlanEdited && savedOrigin?.version === 1 && savedOrigin.kind !== 'manual' ? {
      ...savedOrigin,
      source: editedSource(savedOrigin.kind),
      reason: 'Параметры изменены после сохранения плана.',
    } : initial && !beanChanged ? savedOrigin : manualOrigin
    const finalized = { ...r, title: r.title.trim(), steps, grind: finalGrind, ...(planOrigin ? { planOrigin } : {}) }
    if (roasterEdited && roasterUrl.trim()) {
      const bean = beans.find(b => b.id === r.beanId)
      if (!readRoasterUrl(roasterUrl)) {
        setErrorMsg('Нужна ссылка HTTPS на рецепт обжарщика.')
        return
      }
      if (!bean || (bean.roastDate || undefined) !== r.beanRoastDate) {
        setErrorMsg('Выбери конкретную партию зерна перед привязкой источника.')
        return
      }
      if (!roasterEdit.source) {
        setErrorMsg('Проверь параметры V60 и подтверди ссылку для этого плана.')
        return
      }
    }
    const result = onSave({ ...finalized, roasterSource: boundSource }, intent, baseline)
    let saved: boolean | void | RecipeSaveFailure
    if (result instanceof Promise) {
      savingRef.current = true
      setSaving(true)
      try { saved = await result }
      catch { saved = false }
      finally {
        savingRef.current = false
        restoreSaveFocus.current = true
        setSaving(false)
      }
    } else saved = result
    if (saved === false || (saved && typeof saved === 'object')) {
      const failure: RecipeSaveFailure = saved === false ? {kind:'storage',message:'Не удалось сохранить рецепт. Правки остались в форме.'} : saved
      setSaveFailure(failure)
      setErrorMsg(failure.message)
      return
    }
    setSaveFailure(undefined)
    if (preset && saved === true) presetSaved.current = true
  }

  const study = typeof document !== 'undefined' && document.documentElement.dataset.recipeStudy === 'recipe32'
  const grinderPicker = <>
        {!protectedGrind && <PlanGrinder current={chosenGrinder} personal={profile.grinder} onPick={grinder => {
          if (stableJson(grinder) === stableJson(chosenGrinder)) return
          if (grind.setting && !window.confirm('Очистить прежнюю настройку помола для смены кофемолки в рецепте?')) return
          setShowConverter(false)
          setAppliedProfileSetting(undefined)
          set({ grind: { size: grind.size, grinder } })
        }}/>}
  </>
  const settingInput = <>
        <div className="row">
          <span><label htmlFor={settingId}>Настройка</label> {!study && <HelpTip termId="calibration" />}</span>
          <input id={settingId} aria-describedby={manualDial ? settingId + '-unit' : undefined} readOnly={protectedGrind} value={grind.setting ?? ''}
            onChange={(e) => { setAppliedProfileSetting(undefined); set({ grind: { ...grind, setting: e.target.value } }) }}
            placeholder={manualDial ? 'Деления шкалы' : 'Значение на твоей шкале'} />
        </div>
  </>
  const beanChooser = <>
          <div className="row">
            <label htmlFor={beanId}>Зерно</label>
            <select id={beanId} className="select recipe-bean-select" value={r.beanId ?? ''}
              aria-describedby={!beans.length ? beanId + '-hint' : undefined}
              onChange={event => {
                const bean = beans.find(item => item.id === event.target.value)
                setAppliedPlan(null)
                setOfferError('')
                set({ beanId: bean?.id, beanRoastDate: typeof bean?.roastDate === 'string' ? bean.roastDate || undefined : undefined })
              }}>
              <option value="">Без привязки к зерну</option>
              {beans.map(bean => (
                <option key={bean.id} value={bean.id}>
                  {(typeof bean.name === 'string' && bean.name.trim()) || 'Без названия'}
                  {typeof bean.roastDate === 'string' && bean.roastDate ? ' · ' + bean.roastDate : ''}
                </option>
              ))}
            </select>
          </div>
          {!beans.length && <p id={beanId + '-hint'} className="small">Можно начать без зерна.</p>}
  </>

  const studyCompact = study && !!initial
  // Keep the panel open after applying a setting, but respect a manual collapse.
  const [startWithGrind] = useState(() => profileView.hasGrind && profileView.missing)

  const grindOpen = !study || (grindToggle ?? (startWithGrind || protectedGrind || profileView.grinderMismatch ||
    (!initial && !!personal && !grind.setting)))
  const waterOpen = !study || (waterToggle ?? waterChoices === null)
  // The summary never borrows today's grinder for a saved or protected plan.
  const summaryGrinder = grind.grinder ?? (initial || protectedGrind ? undefined : chosenGrinder)

  const originPanel = (!initial || initialOrigin || boundSource) && <section className="recipe-panel compact-origin">
        <h2>Откуда рецепт</h2>
        {boundSource && <p>Источник указан вами · {new URL(boundSource.url).hostname}. BrewMate не проверял рецепт.</p>}
        {(!boundSource || initialOrigin || appliedPlan) && <>
        {showingUnapplied && <p><b>Текущий план: свой.</b> Подсказка ещё не применена.</p>}
        <p><b>{shownLabel}</b>{' · '}{shownSource}</p>
        <details className="compact-explainer"><summary>Почему и что учтено</summary>
        <p className="small">{shownReason}</p>
        {shownConsidered.length > 0 && <p className="small">{showingUnapplied ? 'В подсказке учтено' : 'Учтено'}: {shownConsidered.join(' · ')}</p>}
        {suggestion.lot && (!initial || initialOrigin?.kind !== 'manual') && <>
          <p className="small"><b>{suggestion.lot.roaster}</b> · {suggestion.lot.lot} · {suggestion.lot.brewing}</p>
          <dl>
            {suggestion.lot.facts.slice(0, 3).map(fact => <div key={fact.key}>
              <dt>{fact.label}</dt>
              <dd>{fact.value} <span className="small">· Обжарщик</span></dd>
            </div>)}
          </dl>
          <p className="small">Получено {suggestion.lot.source.fetchedAt}</p>
          <p className="small">Это справка о лоте: дозу, температуру и помол она не задаёт. «{suggestion.lot.brewing}» — назначение обжарщика, не степень обжарки.</p>
        </>}
        </details>
        </>}
        {suggestion.lot && (!initial || initialOrigin?.kind !== 'manual') && <a className="linkBtn" href={suggestion.lot.source.url} target="_blank" rel="noopener noreferrer">Открыть карточку лота</a>}
        {!suggestion.lot && initialOrigin?.lotSourceUrl && <p className="small">
          <a href={initialOrigin.lotSourceUrl} target="_blank" rel="noopener noreferrer">Карточка лота, сохранённая с планом</a>
          {' '}· на числа плана она не влияла.
        </p>}
      </section>
  const saveAction = <button className="btn" ref={saveButton} disabled={switching || saving || addingBean || !!newBean?.trim()} onClick={() => void save()}>
    {shared ? 'Сохранить и открыть' : 'Сохранить'}
  </button>

  return <>
    {saving && <p role="status">Сохраняем рецепт…</p>}
    <div className="recipeEditor" inert={saving} aria-busy={saving}>
      {/* Defer dirty confirmation only on a proven app Back; keep the failed-save warning otherwise. */}
      <button className="back" onClick={() => { if (!saveFailure || (dirtyRef.current && canDeferRecipeBackConfirmation()) || window.confirm('Правки не сохранены. Выйти без сохранения?')) onCancel() }}>← Назад</button>
      <h1>{shared ? 'Зерно и кофемолка' : initial && onDelete ? 'Редактирование рецепта' : 'Новый рецепт'}</h1>

      <div className="recipe-panels">
      {!initial && (
        <section className="recipe-panel recipe-bean-panel">
          <h2>Зерно и метод</h2>
          {beanChooser}
          <label className="recipe-method">Метод
            <select className="select" value={method} onChange={e => { setMethod(e.target.value as BrewMethod); setAppliedPlan(null); setOfferError('') }}>
              {brewingMethods.map(key => <option key={key} value={key}>{METHODS[key].label}</option>)}
            </select>
          </label>
          {method === 'hario-switch' && <p className="small">
            Клапан переключается вручную. <a href="https://global.hario.com/pdf2021/2021catalog.pdf#page=22">У HARIO</a>:
            сначала настаивание 2 минуты, затем слив. Доза, температура и время слива в плане — ориентиры BrewMate.
            Не превышай вместимость воронки.
          </p>}
          <div className="recipe-offer">
            <div aria-live="polite">
              <strong>{source}</strong>
              <p>{METHODS[method].label} · {plan.doseG} г / {plan.waterG} г · {method === 'moccamaster' ? 'автонагрев' : planValue({ ...plan, method }, 'tempC', ' °C') ?? 'Температура не указана'}</p>
              {offeredGrind && <p>Помол · {formatGrind(offeredGrind, { withGrinder: true })}</p>}
              {offerCalibration && (offerCalibration.offer
                ? <p className="small">Настройка из твоего профиля кофемолки{offerCalibration.grinderLabel ? ` (${offerCalibration.grinderLabel})` : ''}: {offerCalibration.offer}.</p>
                : offerCalibration.profileApprox
                  ? <p className="small">Ориентир из профиля: {offerCalibration.profileApprox} — проверь его и введи своё значение в «Настройка».</p>
                  : <p className="small">В профиле нет настройки для этой крупности. Можно указать её ниже.</p>)}
              {plan.waterTdsBand && <p>Вода · {WATER_TDS_BAND_LABEL[plan.waterTdsBand]}</p>}
              {switching && <p>Сейчас в форме {METHODS[r.method as BrewMethod].label}. Выбери, какие настройки оставить.</p>}
              {!switching && appliedPlan?.source === source && <p>Настройки применены. Можно менять.</p>}
            </div>
            <details>
              <summary>Шаги · {plan.steps.length} · {plan.steps.reduce((total, step) => total + step.duration, 0)} с</summary>
              <ol>{plan.steps.map((step, i) => <li key={i}>{step.duration} с · до {step.pourTo} г · {step.note}</li>)}</ol>
            </details>
            <p className="small">Заменит дозу, воду, {method === 'moccamaster' ? 'плановый ориентир температуры' : 'температуру'}, помол и шаги.{!plan.grind && ' Помол будет очищен.'}</p>
            {offerError && <p className="small" role="alert">{offerError}</p>}
            <button type="button" className="btn" onClick={takeSettings}>Взять настройки</button>
            {switching && <button type="button" className="btn secondary" onClick={() => setMethod(r.method as BrewMethod)}>
              Оставить {METHODS[r.method as BrewMethod].label}
            </button>}
          </div>
        </section>
      )}
      {shared && <section className="recipe-panel shared-setup">
        <h2>{r.title}</h2>
        <p className="small">{methodLabel} · {r.doseG} г кофе · {r.waterG} г воды</p>
        {newBean === undefined ? <>
          {beans.length > 0 && beanChooser}
          {onAddBean && <button className="linkBtn context-action" type="button" onClick={() => setNewBean('')}>Добавить зерно</button>}
        </> : <div className="context-edit">
          <label>Название зерна<input maxLength={120} value={newBean} disabled={addingBean}
            onChange={e => setNewBean(e.target.value)} /></label>
          <button type="button" disabled={addingBean || !newBean.trim()} className="btn secondary" onClick={addBean}>Добавить и выбрать</button>
          <button type="button" disabled={addingBean} className="linkBtn" onClick={() => setNewBean(undefined)}>Отмена</button>
        </div>}
        {grinderPicker}
        {settingInput}
        {manualDial && <p id={settingId + '-unit'} className="small">Деления Drogheria</p>}
        {saveAction}
        {errorMsg && <p role="alert" className="small study-save-error">{errorMsg}</p>}
      </section>}
      <section className="recipe-panel study-parameters">
        <h2>Параметры · {methodLabel}</h2>
        {!shared && initial && r.method === 'v60' && selectedBean && <p>Зерно · {recipeBeanLabel(r, beans)}</p>}
        <div className="row">
          <label htmlFor={titleId}>Название</label>
          <input
            id={titleId}
            value={r.title}
            onChange={(e) => set({ title: e.target.value })}
            placeholder={r.method === 'v60' ? 'V60 15 г' : methodLabel}
          />
        </div>

        <div className="numGrid">
          <label>
            <span>Кофе, г{requiresAmounts && <span aria-hidden="true">*</span>} {!study && <HelpTip termId="dose" />}</span>
            <NumField value={r.doseG} decimal onValue={n => setDose(n ?? 0)} label="Кофе, г"
              inputRef={doseInput} required={requiresAmounts} invalid={requiresAmounts ? invalidAmount === 'doseG' : undefined}
              describedBy={invalidAmount === 'doseG' ? amountErrorId : undefined} />
          </label>
          <label>
            <span>Вода, г{requiresAmounts && <span aria-hidden="true">*</span>} {!study && <HelpTip termId="water" />}</span>
            <NumField value={r.waterG} decimal onValue={n => setWater(n ?? 0)} label="Вода, г"
              inputRef={waterInput} required={requiresAmounts} invalid={requiresAmounts ? invalidAmount === 'waterG' : undefined}
              describedBy={invalidAmount === 'waterG' ? amountErrorId : undefined} />
          </label>
          <label>
            <span>{study ? 'Температура' : 'Темп.'}, °C {!study && <HelpTip termId="temp" />}</span>
            <NumField value={r.tempC} onValue={n => set({ tempC: n ?? 0 })} label="Температура, °C" />
            {r.method === 'moccamaster' && <span className="small">Плановый ориентир, не настройка автоматики.</span>}
          </label>
        </div>

        {requiresAmounts && <p className="small">* Обязательные поля</p>}
        {invalidAmount && <p className="small recipe-amount-error" id={amountErrorId}>
          {invalidAmount === 'doseG' ? 'Укажи массу кофе больше нуля.' : 'Укажи массу воды больше нуля.'}
        </p>}

        <div className="row">
          <label>Пропорция 1: {!study && <HelpTip termId="ratio" />}</label>
          <NumField value={ratio === undefined ? undefined : Math.round(ratio * 10) / 10} decimal
            onValue={n => setRatio(n ?? 0)} label="Пропорция воды к кофе" />
          <button type="button" className={'chip' + (locked ? ' on' : '')} aria-pressed={locked} onClick={toggleLock}>
            {study ? (locked ? '🔗 Доза и вода связаны' : '🔓 Доза и вода независимы') : locked ? '🔗 связаны' : '🔓 независимо'}
          </button>
        </div>

      </section>
      {!studyCompact && originPanel}
      <section className="recipe-panel recipe-steps">
        <h2>Шаги заваривания{study && ` · ${r.steps.reduce((sum, step) => sum + step.duration, 0)} с`}</h2>
        {study && r.method === 'hario-switch' && <p className="small">Клапан переключается вручную. Не превышай вместимость воронки.</p>}
        {waterHint && <p className="small" role="status">{waterHint} Проверь «До веса, г» в этом шаге или измени «Вода, г».</p>}
        {showStepError && <p className="small recipe-amount-error" id={stepErrorId} role="alert">
          Укажи время каждого шага больше нуля или удали ненужный шаг.
        </p>}
        {r.steps.map((s, i) => (
          <div className="re-step" key={i}>
          {study && <div className="re-summary">
            <div>
              <b>{i + 1} · {validDuration(s) ? `${s.duration} с` : 'время не указано'} · до {s.pourTo} г</b>
              {r.method === 'hario-switch' && <span className="re-valve">
                {s.valve === 'open' ? 'Клапан открыт' : s.valve === 'closed' ? 'Клапан закрыт' : 'Клапан не указан'}
              </span>}
              {s.note && <span>{s.note}</span>}
            </div>
            <button type="button" className="chip" aria-expanded={openSteps.has(i)}
              aria-label={`${openSteps.has(i) ? 'Свернуть' : 'Изменить'} шаг ${i + 1}`}
              onClick={() => setOpenSteps(prev => {
                const next = new Set(prev)
                if (!next.delete(i)) next.add(i)
                return next
              })}>{openSteps.has(i) ? 'Готово' : 'Изменить'}</button>
          </div>}
          <div className="stepRow" hidden={study && !openSteps.has(i)}>
            <label><span>Время, с</span><NumField className="dur" value={s.duration} label={`Шаг ${i + 1}: секунды`}
              inputRef={input => { durationInputs.current[i] = input }}
              required invalid={showStepError && !validDuration(s)}
              describedBy={showStepError && !validDuration(s) ? stepErrorId : undefined}
              onValue={n => setStep(i, { duration: n ?? 0 })} /></label>
            <label><span>{r.method === 'french' || r.method === 'aero' ? 'Вода всего, г' : 'До веса, г'}</span><NumField className="pour" value={s.pourTo} decimal label={`Шаг ${i + 1}: вес, г`}
              onValue={n => setStep(i, { pourTo: n ?? 0 })} /></label>
            <label className="step-note"><span>Действие</span><input className="note" value={s.note ?? ''} aria-label={`Шаг ${i + 1}: заметка`}
              onChange={(e) => setStep(i, { note: e.target.value })} /></label>
            {r.method === 'hario-switch' && (
              <label className="step-valve"><span>Клапан (вручную)</span>
                <select className="select" aria-label={`Шаг ${i + 1}: клапан`}
                  value={s.valve === 'open' || s.valve === 'closed' ? s.valve : ''}
                  onChange={event => {
                    const value = event.target.value
                    const valve = value === 'open' || value === 'closed' ? value : undefined
                    // Keep legacy action text aligned only for exact generated notes.
                    const command = valve === 'open' ? 'Открой клапан. ' : valve === 'closed' ? 'Закрой клапан. ' : ''
                    const generatedBody = Object.values(SWITCH_STARTER_NOTES)
                      .map(note => note.split('. ').slice(1).join('. '))
                      .find(body => ['', 'Открой клапан. ', 'Закрой клапан. ']
                        .some(prefix => prefix + body === s.note))
                    setStep(i, { valve, ...(generatedBody ? { note: command + generatedBody } : {}) })
                  }}>
                  <option value="">Не указан</option>
                  <option value="open">Открыт</option>
                  <option value="closed">Закрыт</option>
                </select>
              </label>
            )}
            <button className="x" aria-label={`Удалить шаг ${i + 1}`}
              onClick={() => { setOpenSteps(new Set()); update({ ...r, steps: r.steps.filter((_, j) => j !== i) }) }}>
              ×
            </button>
          </div>
          </div>
        ))}

        <button className="btn secondary"
          onClick={() => {
            setOpenSteps(prev => new Set(prev).add(r.steps.length))
            update({
              ...r,
              steps: [
                ...r.steps,
                {
                  duration: 30,
                  pourTo: (r.steps.at(-1)?.pourTo ?? 0) + 50,
                  note: '',
                },
              ],
            })
          }}>
          + Шаг
        </button>

      </section>
      <section className="recipe-panel study-context">
        <h2>Вода и помол</h2>
        {study && <div className="re-summary">
          <div>
            <b>Плановая вода · {plannedWater ? plannedWater.name || 'Сохранённый состав' : 'не указана'}</b>
            {plannedWater && <span>{supportsCupWater(r.method)
              ? 'Фактическую воду выбери перед стартом.'
              : 'Этот метод не записывает фактическую воду.'}</span>}
            {r.waterTdsBand && <span>TDS: {WATER_TDS_BAND_LABEL[r.waterTdsBand]} (не измерение)</span>}
          </div>
          <button type="button" className="chip" aria-expanded={waterOpen} aria-label={waterOpen ? 'Свернуть воду' : 'Изменить воду'} onClick={() => setWaterToggle(!waterOpen)}>
            {waterOpen ? 'Готово' : 'Изменить'}
          </button>
        </div>}
        <div hidden={!waterOpen}>
        <div className="recipe-panel-water">
          <label htmlFor={waterSelectId}>Плановая вода</label>
          <select id={waterSelectId} className="select recipe-bean-select" value={waterChoice ? 'profile:' + waterChoice.id : plannedWater ? 'saved' : ''}
            onChange={event => {
              const value = event.currentTarget.value
              if (value === 'saved') return
              const profile = waterChoices?.find(item => 'profile:' + item.id === value)
              set({ waterPlan: waterSnapshot(profile) })
            }}>
            <option value="">Не выбрана</option>
            {plannedWater && !waterChoice && <option value="saved">Сохранённый состав</option>}
            {waterChoices?.map(item => <option key={item.id} value={'profile:' + item.id}>{item.name}</option>)}
          </select>
        </div>
        {plannedWater && <p className="small recipe-water-snapshot">{describeWater(plannedWater)}</p>}
        {waterChoices === null
          ? <p className="small">Не удалось прочитать профили воды. Сохранённый состав рецепта не меняется.</p>
          : <>
            {!plannedWater && <p className="small">Можно сохранить воду для повтора чашки. Дозировка и температура от этого не изменятся.</p>}
            <AddPlanWater choices={waterChoices} onSave={(choices,item) => {
              setWaterChoices(choices)
              set({ waterPlan: waterSnapshot(item) })
            }}/>
          </>}
        {plannedWater && !study && <p className="small">{supportsCupWater(r.method)
          ? 'План сохранён. Фактическую воду выбери перед стартом.'
          : 'План сохранён. Этот метод не записывает фактическую воду.'}</p>}
        {(!plannedWater || r.waterTdsBand) && <>
        <div className="small">{study ? 'Категория TDS (не измерение)' : 'Контекст воды · выбранная категория TDS (не измерение)'}</div>
        <div className="lotChips">
          {(['low', 'medium', 'high'] as const).map(band => (
            <button key={band} type="button"
              className={'chip' + (r.waterTdsBand === band ? ' on' : '')}
              aria-pressed={r.waterTdsBand === band}
              onClick={() => set({ waterTdsBand: band as WaterTdsBand })}>
              {WATER_TDS_BAND_LABEL[band]}
            </button>
          ))}
          <button type="button"
            className={'chip' + (!r.waterTdsBand ? ' on' : '')}
            aria-pressed={!r.waterTdsBand}
            onClick={() => set({ waterTdsBand: undefined })}>
            Не выбрано
          </button>
        </div>
        <div className="small">{study ? 'GH, щёлочность и ионный состав неизвестны из этой категории.' : 'Это только сохранённая категория TDS. Она не показывает GH, KH/щёлочность или ионный состав воды.'}</div>

        </>}
        </div>
        {study && <div className="re-summary">
          <div>
            <b>Помол · {grind.setting || 'настройка не указана'}</b>
            <span>{[summaryGrinder ? summaryGrinder.label || summaryGrinder.id : 'кофемолка не указана',
              grind.size && SIZE_LABEL[grind.size]].filter(Boolean).join(' · ')}</span>
          </div>
          <button type="button" className="chip" aria-expanded={grindOpen} aria-label={grindOpen ? 'Свернуть помол' : 'Изменить помол'} onClick={() => setGrindToggle(!grindOpen)}>
            {grindOpen ? 'Готово' : 'Изменить'}
          </button>
        </div>}
        <div hidden={!grindOpen}>
        {!study && <div className="small">Помол <HelpTip termId="grind" /></div>}
        {!shared && grinderPicker}
        {!initial && !protectedGrind && personal && !grind.setting && <>
          <p>Настройка из твоего профиля кофемолки · {personal}</p>
          <button type="button" className="chip" onClick={applyProfileSetting}>Применить</button>
        </>}
        {protectedGrind && <p className="small">В рецепте есть дополнительные данные помола. Помол доступен только для чтения. Остальные настройки можно менять.</p>}
        <div className="lotChips">
          {GRIND_SIZES.map(size => (
            <button key={size} disabled={protectedGrind} className={'chip' + (grind.size === size ? ' on' : '')}
              onClick={() => pickSize(grind.size === size ? undefined : size)}>{SIZE_LABEL[size]}</button>
          ))}
        </div>
        {!shared && settingInput}
        {initial && !protectedGrind && (
          <div aria-live="polite">
            {profileView.saved && profileView.grinderMismatch && <p className="small">
              {profileView.match === 'different'
                ? 'В профиле другая кофемолка. Число в поле осталось из сохранённого плана и не переносится на новую.'
                : 'Кофемолка не подтверждена. Число в поле осталось из сохранённого плана; сверьте его.'}
            </p>}
            {!profileView.saved && profileView.offer && <>
              <p className="small">
                Настройка из твоего профиля кофемолки{profileView.grinderLabel ? ` (${profileView.grinderLabel})` : ''} для «{profileView.sizeLabel}»: {profileView.offer}.
                Нажми «Применить», чтобы записать её в план.
              </p>
              <button type="button" className="chip" onClick={applyProfileSetting}>Применить</button>
            </>}
            {!profileView.saved && profileView.savedApprox && <p className="small">
              В плане указан ориентир: {profileView.savedApprox} — это не точная настройка.
            </p>}
            {!profileView.saved && !profileView.offer && !profileView.savedApprox && profileView.profileApprox && <p className="small">
              Ориентир из профиля: {profileView.profileApprox} — это не сохранённая настройка, введи своё значение вручную.
            </p>}
            {!profileView.saved && !profileView.savedApprox && !profileView.offer && !profileView.profileApprox &&
              profileView.size && profileView.match === 'same' && <p className="small">
                В профиле нет настройки для этой крупности. Введи её вручную.
              </p>}
            {!profileView.saved && profileView.match === 'different' && <p className="small">
              В профиле другая кофемолка — настройка из профиля не подставляется. Введи значение вручную.
            </p>}
            {!profileView.saved && !profileView.savedApprox && profileView.match === 'unconfirmed' && <p className="small">
              Кофемолка не подтверждена — настройка из профиля не подставляется. Введи значение вручную.
            </p>}
            {!profileView.saved && !profileView.savedApprox && profileView.match === 'none' && !!grind.grinder && <p className="small">
              Кофемолка не подтверждена — настройка из профиля не подставляется. Введи значение вручную.
            </p>}
            {!profileView.hasGrind && <p className="small">Настройка не указана. Введи значение для своей кофемолки.</p>}
            {appliedProfileSetting && <p role="status">Настройка из профиля применена: {appliedProfileSetting.value}. Сохрани рецепт.</p>}
          </div>
        )}

        {manualDial ? (!shared &&
          <p className="small" id={settingId + '-unit'}>Деления Drogheria. Перевод из кликов не подтверждён.</p>
        ) : <>
          <div style={{ marginBottom: 10 }}>
            <button
              type="button"
              className="chip"
              style={{ background: '#2c2c31', color: '#82b4ff', fontSize: 13, padding: '5px 12px' }}
              disabled={protectedGrind}
              ref={converterToggle}
              aria-expanded={showConverter}
              onClick={() => setShowConverter(s => !s)}
            >
              {showConverter ? '▲ Скрыть конвертер помола' : '🔄 Перевести из другой кофемолки'}
            </button>
          </div>

          {showConverter && (
            <div style={{ marginBottom: 12 }}>
              <GrinderConverter
                defaultFrom="comandante-c40"
                defaultTo={chosenGrinder?.id}
                targetRedClix={sameGrinderProfile(chosenGrinder, profile.grinder) && profile.redClix}
                onApply={(setting, targetGId) => {
                  setAppliedProfileSetting(undefined)
                  set({
                    grind: {
                      ...grind,
                      setting,
                      grinder: targetGId === chosenGrinder?.id ? chosenGrinder : { id: targetGId },
                    },
                  })
                  closeConverter()
                }}
                onClose={closeConverter}
              />
            </div>
          )}
        </>}

        </div>
      </section>
      {studyCompact && !shared && <div className="study-save-row">{saveAction}
        {errorMsg && <p role="alert" className="small study-save-error">{errorMsg}</p>}
      </div>}
      {studyCompact && originPanel}
      </div>

      {canMarkAsRoasterPlan(r) && !switching && <details className="recipe-panel first-bag-fields">
        <summary>Источник: рецепт обжарщика</summary>
        <p className="small">Укажи партию и ссылку только если параметры совпадают с опубликованным рецептом. BrewMate не скачивает рецепт по ссылке.</p>
        {initial && !shared && beanChooser}
        <label>Ссылка на рецепт обжарщика
          <input type="url" inputMode="url" maxLength={1000} value={roasterUrl}
            onChange={event => bindSource(event.target.value)}
            placeholder="https://…" />
        </label>
        {readRoasterUrl(roasterUrl) && !boundSource && <p className="small">
          Параметры изменились. Старый источник не закрепится за этим планом. Если новые параметры тоже взяты у обжарщика, подтверди ссылку заново.
          <button type="button" className="linkBtn" onClick={() => bindSource(roasterUrl)}>Подтвердить ссылку для нового плана</button>
        </p>}
      </details>}
      {!studyCompact && !shared && errorMsg && (
        <div className="small" role="alert" style={{ color: '#ff6961', margin: '8px 0' }}>
          {errorMsg}
        </div>
      )}

      {switching && <p role="status">Подтверди выбор метода в начале формы.</p>}
      {!studyCompact && !shared && saveAction}
      {saveFailure?.kind === 'other' && <button className="btn secondary" onClick={() => save('rebase')}>Обновить список и сохранить</button>}
      {(saveFailure?.kind === 'conflict' || saveFailure?.kind === 'deleted') && <button className="btn secondary" onClick={() => save('copy')}>Сохранить как новый</button>}

      {initial && onDelete && (
        <button className="btn danger" onClick={() => { if (onDelete(r.id, baseline) === false) setErrorMsg('Не удалось удалить рецепт. Запись не изменена.') }}>
          Удалить рецепт
        </button>
      )}
    </div>
  </>
}