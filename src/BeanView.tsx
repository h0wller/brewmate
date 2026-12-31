import { Fragment, useId, useLayoutEffect, useRef, useState } from 'react'
import './beanEditor.css'
import { StarterPlanSurface } from './beans/StarterPlanSurface'
import { AddPlanWater, PlanGrinder } from './RecipeContext'
import type { BeanProfile, BrewLog, GrinderProfile, Recipe } from './types'
import {
  LEVEL_LABEL, METHODS, WATER_PROFILES, analyzeBeanPhoto, daysSince, recommend, recipeFromBean,
} from './beans/engine'
import type { MethodKey, MoccamasterMode, Recommendation, RoastLevel, WaterKey } from './beans/engine'
import type { GrindSize } from './grinders/size'
import { beanProcessLabel, BEAN_PROCESSES } from './beans/processLabel'
import { BeanElevationField } from './beans/BeanElevationField'
import { BeanGlossary } from './beans/BeanGlossary'
import { formatBeanElevation, parseBeanElevation } from './beans/beanFacts'
import { VarietalOptions } from './beans/VarietalOptions'
import { BREWING_PRINCIPLES, BREW_KNOWLEDGE } from './beans/knowledge'
import { findLotReference } from './beans/lotReference'
import { PRESET_DISCLAIMER, PRESET_ADJUSTMENT_LIMIT, PRESET_EVIDENCE } from './beans/presetEvidence'
import { recipeFromBestHistoricalBrew, summarizeBeanHistory } from './beans/dialIn'
import { selectSameLotPlan, selectOtherDoseLotPlan, type SameLotContext, type SameLotPlan } from './beans/sameLotPlan'
import { SameLotRecipeCard } from './beans/SameLotRecipeCard'
import { selectRoasterPlan, type RoasterPlan } from './beans/roasterPlan'
import { RoasterRecipeCard } from './beans/RoasterRecipeCard'
import { AIError, loadAIConfig, recognizePackage } from './ai/client'
import { prepareImage } from './ai/image'
import { buildAIResult } from './ai/recipe'
import type { AIConfig } from './ai/client'
import { SIZE_LABEL, nudgeText } from './grinders/size'
import { grinderLabel } from './grinders/grind'
import { grindFor, smartSettingFor } from './grinders/profile'
import { isApproximateSetting } from './grind/setting'
import { findGrinder } from './grinders/catalog'
import { NumField } from './NumField'
import { inRange } from './numFieldFormat'
import { loadDialInProfiles, findDialInProfile } from './beans/dialInProfile'
import { uid } from './storage'
import { readDecision } from './brewlog/cupDecision'
import { formatRoute } from './route'
import type { BeanRecipeSelection } from './companion/types'
import { describeWater, loadWaterProfiles, waterSnapshot, type WaterSnapshot } from './water/profiles'
import { sameWaterRecord } from './brewlog/waterTrial'
import { WATER_TDS_BAND_LABEL, waterTdsBandFromKey } from './water/tds'
import { englishProcessLabels, previewLocale, type Locale } from './i18n/firstBagMessages'
import { englishCoffeeGrams, englishGrindSizes, englishMethods, englishPlanFacts, starterReasonText } from './i18n/starterMessages'
import { baseStarterOrigin } from './planOrigin'
import { stableJson } from './sync/merge'

// The edit queue adds updatedAt when confirming a write. That alone is not
// a new recognition context.
const beanFacts = (bean: BeanProfile) => stableJson({ ...bean, updatedAt: undefined })

const DOSES = [15, 18, 30, 60]


function v60Reason(bean: BeanProfile, rec: Recommendation, locale: Locale) {
  const wording = starterReasonText[locale]
  const changes = []
  if (bean.roastLevel === 'light') changes.push(wording.light)
  if (bean.roastLevel === 'dark') changes.push(wording.dark)
  if (rec.bloom > METHODS.v60.bloom) changes.push(wording.fresh)
  return changes.length ? wording.adjusted(changes) : wording.ratio(rec.ratio)
}

export function BeanView({ bean, profile: personalProfile, history, previousV60, onChange, onBack, onMakeRecipe, onOpenGrinder, onOpenGrindHelp, onOpenAI, onRecommendationChange, selection, recipeBlocked = false, onStarterBrew, onOpenFull, starterFromLibrary = false, onRepeatSameLot, recipes = [], deleted, onOpenRoaster }: {
  bean: BeanProfile
  profile: GrinderProfile
  history: BrewLog[]
  previousV60?: { id: string; label: string; startedAt: number }
  onOpenGrinder: () => void
  onOpenGrindHelp: () => void
  onOpenAI: () => void
  onChange: (b: BeanProfile) => void | Promise<boolean>
  onBack: () => void
  onMakeRecipe: (r: Recipe) => void
  onRecommendationChange?: (selection: BeanRecipeSelection) => void
  selection?: BeanRecipeSelection
  recipeBlocked?: boolean
  onStarterBrew?: (r: Recipe) => void
  onOpenFull?: () => void
  starterFromLibrary?: boolean
  onRepeatSameLot: (context: SameLotContext, selected: SameLotPlan) => void
  recipes?: readonly Recipe[]
  deleted?: Readonly<Record<string, number>>
  onOpenRoaster?: (context: SameLotContext, selected: RoasterPlan) => void
}) {
  /* В обычном редакторе нет дефолтов; в стартовом сценарии 15 г видны и редактируются. */
  const [method, setMethod] = useState<MethodKey | null>(selection?.method ?? null)
  const [dose, setDose] = useState<number | null>(selection ? selection.dose : onStarterBrew ? 15 : null)
  const [water, setWater] = useState<WaterKey | null>(selection?.water ?? null)
  const [planWater, setPlanWater] = useState<WaterSnapshot | undefined>(selection?.waterPlan)
  const [recipeModel, setRecipeModel] = useState<GrinderProfile['grinder']>()
  const profile: GrinderProfile = recipeModel ? { grinder: recipeModel, calibration: {} } : personalProfile
  const [waterChoices, setWaterChoices] = useState(() => { try { return loadWaterProfiles() } catch { return null } })
  const waterChoice = planWater && waterChoices?.find(p => sameWaterRecord(p, planWater))
  const [manualGrind, setManualGrind] = useState<{ key: string; setting: string }>()
  const [moccamasterMode, setMoccamasterMode] = useState<MoccamasterMode>(selection?.moccamasterMode ?? (onStarterBrew ? 'standard' : 'manual-prewet'))
  const moccamasterModeGroup = useId()
  const [passportOpen, setPassportOpen] = useState(recipeBlocked)
  const passportSummary = useRef<HTMLElement>(null)
  const focusPassport = useRef(false)
  useLayoutEffect(() => {
    if (!onStarterBrew && focusPassport.current) {
      focusPassport.current = false
      passportSummary.current?.focus()
    }
  }, [onStarterBrew])
  const fieldId = useId()
  const brewTitle = useId()
  const [elevationText, setElevationText] = useState(() => formatBeanElevation(bean.elevationM))
  const [elevationError, setElevationError] = useState(false)
  const [recognition, setRecognition] = useState<'photo' | 'package' | null>(null)
  const busy = recognition === 'photo'
  const busyAI = recognition === 'package'
  const [err, setErr] = useState('')
  const [aiCfg] = useState<AIConfig | null>(loadAIConfig)
  const [errKind, setErrKind] = useState<AIError['kind'] | null>(null)
  /* результат AI показываем на этом экране и не уводим пользователя в редактор без спроса */
  const [aiResult, setAiResult] = useState<{ recipe: Recipe; bean: BeanProfile } | null>(null)
  const [dialInProfiles] = useState(loadDialInProfiles)
  const fileRef = useRef<HTMLInputElement>(null)
  const pkgRef = useRef<HTMLInputElement>(null)

  // One owner for both photo paths. Context changes release the controls
  // immediately; a late completion can neither save nor clear a newer run.
  const active = useRef<object | null>(null)
  const ownWrite = useRef<string | null>(null)
  const beanKey = beanFacts(bean)
  const profileKey = stableJson(profile)
  const previousContext = useRef({ beanKey, profileKey })
  const invalidateRecognition = () => {
    active.current = null
    ownWrite.current = null
    setRecognition(null)
    setAiResult(null)
    setErr('')
    setErrKind(null)
  }
  useLayoutEffect(() => () => { active.current = null }, [])
  useLayoutEffect(() => {
    const previous = previousContext.current
    previousContext.current = { beanKey, profileKey }
    if (previous.profileKey !== profileKey ||
        (previous.beanKey !== beanKey && ownWrite.current !== beanKey)) {
      invalidateRecognition()
    }
  }, [beanKey, profileKey])
  const beginRecognition = (kind: 'photo' | 'package') => {
    invalidateRecognition()
    const run = {}
    active.current = run
    setRecognition(kind)
    return run
  }
  const finishRecognition = (run: object) => {
    if (active.current !== run) return
    active.current = null
    setRecognition(null)
  }
  const set = (p: Partial<BeanProfile>) => {
    invalidateRecognition()
    return onChange({ ...bean, ...p })
  }
  const doseOk = inRange(dose, 1, 500)
  const ready = method !== null && doseOk
  const rec = ready ? recommend(bean, method, water ?? 'balanced', dose, moccamasterMode) : null
  const grindKey = JSON.stringify([profile.grinder, profile.redClix ?? false, rec?.size, method])
  const ownGrind = manualGrind?.key === grindKey ? manualGrind.setting : undefined
  const calibratedSetting = rec ? smartSettingFor(profile, rec.size, rec.coarseness) : undefined
  const mySetting = ownGrind === undefined ? calibratedSetting : ownGrind.trim() || undefined
  const recipeGrind = (recommendation: Recommendation) => {
    const grind = grindFor(profile, recommendation.size, recommendation.coarseness)
    if (recommendation.size === rec?.size && ownGrind !== undefined) {
      if (mySetting) grind.setting = mySetting
      else delete grind.setting
    }
    return grind
  }
  const planContext = planWater ? { waterPlan: planWater } : {}
  const lotContext: SameLotContext | undefined = method && doseOk && dose !== null ? {
    beanId: bean.id, roastDate: bean.roastDate, method, doseG: dose, grinder: profile.grinder,
    waterTdsBand: water ? waterTdsBandFromKey(water) : undefined, ...planContext,
    ...(method === 'moccamaster' ? { moccamasterMode } : {}),
  } : undefined
  const sameLot = lotContext ? selectSameLotPlan(history, lotContext, readDecision) : undefined
  const otherDose = !sameLot && lotContext ? selectOtherDoseLotPlan(history, lotContext, readDecision) : undefined
  const locale = onStarterBrew ? previewLocale(window.location.search) : 'ru'
  const english = locale === 'en'
  const otherDoseHint = otherDose && lotContext && <p className="small" role="note" aria-label={english ? 'Different dose in the journal' : 'Другая доза в журнале'}>
    {english
      ? `Journal plan: ${englishCoffeeGrams(otherDose.plan.doseG)}; selected: ${englishCoffeeGrams(lotContext.doseG)}. Reference only, not applied. `
      : `В журнале есть план на ${otherDose.plan.doseG} г; выбрано ${lotContext.doseG} г. План не подставлен. `}
    <a href={formatRoute({ name: 'entry', id: otherDose.log.id })}>{english ? 'Open the brew' : 'Открыть чашку'}</a>
    {previousV60?.id === otherDose.log.id && !onStarterBrew && <> · <a href={formatRoute({ name: 'entry', id: otherDose.log.id, intent: 'dose-trial' })}>Изменить один параметр</a></>}
  </p>
  const roaster = !sameLot && lotContext ? selectRoasterPlan(recipes, lotContext, deleted) : undefined
  // Only the selected recipe owns this setting. The current calibration belongs to the base plan.
  const sourceGrind = sameLot ? sameLot.plan.grind : roaster?.recipe.grind
  const grindTitle = sameLot
    ? (english ? 'Journal grind' : 'Помол из журнала')
    : (english ? 'Roaster recipe grind' : 'Помол по рецепту обжарщика')
  const grindValue = [
    grinderLabel(sourceGrind),
    sourceGrind?.setting,
    sourceGrind?.size && (english ? englishGrindSizes : SIZE_LABEL)[sourceGrind.size],
    !sourceGrind?.setting && !sourceGrind?.size && (english ? 'Not specified' : 'Не указан'),
  ].filter(Boolean).join(' · ')
  const grindContext = <p className="bean-source-grind">
    <span id={fieldId + '-source-title'}>{grindTitle}</span>
    <strong id={fieldId + '-source-grind'}>{grindValue}</strong>
  </p>
  // Keep the selected reading immediately beside its actual brew action, even
  // when keyboard focus scrolls the card into a short viewport.
  const lotCard = sameLot && lotContext && <SameLotRecipeCard locale={locale} selected={sameLot} blocked={recipeBlocked}
    beforeBrew={grindContext} brewDescribedBy={fieldId + '-source-grind'} onRepeat={() => onRepeatSameLot(lotContext, sameLot)} />
  const sourceRecipe = lotCard ?? (roaster && lotContext && onOpenRoaster
    ? <RoasterRecipeCard locale={locale} selected={roaster} blocked={recipeBlocked} beforeBrew={grindContext}
        brewDescribedBy={fieldId + '-source-grind'} onOpen={() => onOpenRoaster(lotContext, roaster)} />
    : undefined)
  const sourceCard = sourceRecipe && <div className="bean-source-plan" role="group" lang={locale}
    aria-labelledby={fieldId + '-source-title'} aria-describedby={fieldId + '-source-grind'}>
    {sourceRecipe}
  </div>
  // Core methods already use the strict lot selector above. Neither a
  // scaled history recipe nor a legacy profile may bypass its context gates.
  const strictLotMethod = method === 'v60' || method === 'hario-switch' || method === 'moccamaster'
  const historicalRecipe = !planWater && lotContext && method !== null && !strictLotMethod && dose !== null
    ? recipeFromBestHistoricalBrew(bean, method, dose,
      history.filter(log => log.beanId === bean.id && !['Не повторять', 'Доработать'].includes(readDecision(log) ?? '')),
      { grinderId: profile.grinder?.id, roastDate: bean.roastDate, waterTdsBand: lotContext.waterTdsBand })
    : undefined
  const historyEvidence = !planWater && method !== null
    ? summarizeBeanHistory(bean, method, profile.grinder?.id, history, water ? waterTdsBandFromKey(water) : undefined)
    : null
  const savedDialIn = !planWater && method !== null
    ? findDialInProfile(dialInProfiles, profile.grinder?.id, method, {
      matchBean: true, beanId: bean.id, matchRoastDate: true, roastDate: bean.roastDate,
      matchWaterTdsBand: true, waterTdsBand: water ? waterTdsBandFromKey(water) : undefined,
    })
    : undefined
  // The legacy wire has only a grinder model and a TDS category. Preserve its
  // evidence and source link, but do not turn it into a verified core recipe.
  const applicableDialIn = !strictLotMethod && savedDialIn && savedDialIn.beanId === bean.id && savedDialIn.roastDate === bean.roastDate
    ? savedDialIn
    : undefined
  const sourceLogId = savedDialIn?.sourceLogId
  // An empty or malformed imported ID cannot be encoded as a journal entry route.
  const sourceTrial = sourceLogId && !/\p{Surrogate}/u.test(sourceLogId)
    ? history.find(log => log.id === sourceLogId)
    : undefined
  const grinderName = profile.grinder
    ? (profile.grinder.label || findGrinder(profile.grinder.id)?.label || profile.grinder.id)
    : null
  const days = daysSince(bean.roastDate)
  const lotReference = findLotReference(bean.name)
  /* A lot page is reference, not a parameter source: list only the inputs that actually changed numbers. */
  const planOriginFor = (method: MethodKey, dose: number, reason: string): Recipe['planOrigin'] => {
    const considered = [`Метод · ${METHODS[method].label}`, `Доза · ${dose} г`]
    if (bean.roastLevel) considered.push(`Обжарка · ${LEVEL_LABEL[bean.roastLevel]}`)
    const age = daysSince(bean.roastDate)
    if (age !== null && age < 7 && (method === 'v60' || method === 'drip')) considered.push(`Дата обжарки · ${bean.roastDate}`)
    if (method === 'moccamaster') considered.push(`Режим · ${moccamasterMode === 'standard' ? 'штатный цикл' : 'ручное предсмачивание'}`)
    return baseStarterOrigin({ method, reason, considered, lotName: lotReference?.lot })
  }
  const ownLotFacts: { label: string; value: string }[] = []
  if (bean.origin?.trim()) ownLotFacts.push({ label: 'Регион', value: bean.origin.trim() })
  if (typeof bean.variety === 'string' && bean.variety.trim()) ownLotFacts.push({ label: 'Разновидность', value: bean.variety.trim() })
  if (bean.elevationM) {
    const elevation = formatBeanElevation(bean.elevationM)
    if (elevation) ownLotFacts.push({ label: 'Высота', value: elevation + ' м' })
  }
  if (bean.process) ownLotFacts.push({ label: 'Обработка', value: beanProcessLabel(bean.process) })
  if (bean.roastDate) ownLotFacts.push({ label: 'Дата обжарки', value: bean.roastDate })
  if (bean.notes?.trim()) ownLotFacts.push({ label: 'Заметки', value: bean.notes.trim() })
  const chooseMethod = (value: MethodKey) => {
    invalidateRecognition()
    const next = method === value ? null : value
    setMethod(next)
    const nextDose = next && dose === null ? 15 : dose
    setDose(nextDose)
    onRecommendationChange?.({ beanId: bean.id, method: next, dose: nextDose, water, ...planContext, ...(next === 'moccamaster' ? { moccamasterMode } : {}) })
  }
  const chooseDose = (value: number | null) => {
    invalidateRecognition()
    setDose(value)
    onRecommendationChange?.({ beanId: bean.id, method, dose: value, water, ...planContext, ...(method === 'moccamaster' ? { moccamasterMode } : {}) })
  }
  const chooseWater = (value: WaterKey) => {
    invalidateRecognition()
    const next = water === value ? null : value
    setWater(next)
    onRecommendationChange?.({ beanId: bean.id, method, dose, water: next, ...(method === 'moccamaster' ? { moccamasterMode } : {}) })
  }
  const choosePlanWater = (value: string, choices = waterChoices) => {
    if (value === 'saved') return
    invalidateRecognition()
    const next = waterSnapshot(choices?.find(item => 'profile:' + item.id === value))
    setPlanWater(next)
    setWater(null)
    onRecommendationChange?.({ beanId: bean.id, method, dose, water: null, waterPlan: next, ...(method === 'moccamaster' ? { moccamasterMode } : {}) })
  }
  const chooseMoccamasterMode = (mode: MoccamasterMode) => {
    invalidateRecognition()
    setMoccamasterMode(mode)
    onRecommendationChange?.({ beanId: bean.id, method, dose, water, ...planContext, moccamasterMode: mode })
  }

  const onPhoto = async (f: File) => {
    if (recipeBlocked) return
    const run = beginRecognition('photo')
    try {
      const res = await analyzeBeanPhoto(f)
      if (active.current !== run) return
      const next = { ...bean, agtron: res.agtron, roastLevel: res.level, photoColor: res.color }
      ownWrite.current = beanFacts(next)
      await onChange(next)
    } catch (e) {
      if (active.current === run) setErr((e as Error).message)
    } finally { finishRecognition(run) }
  }

  const onPackage = async (f: File) => {
    if (!ready || recipeBlocked) return
    const run = beginRecognition('package')
    try {
      const img = await prepareImage(f)
      if (active.current !== run) return
      const out = await recognizePackage(aiCfg, METHODS[method].label, img, {
        water: water ?? undefined, doseG: dose,
        bean: {
          ...(bean.process === 'washed' || bean.process === 'natural' || bean.process === 'honey' || bean.process === 'anaerobic' || bean.process === 'natural-anaerobic' || bean.process === 'washed-anaerobic' || bean.process === 'honey-anaerobic' ? { process: bean.process } : {}),
          ...(bean.roastLevel ? { roastLevel: bean.roastLevel } : {}),
          ...(bean.roastDate ? { roastDate: bean.roastDate } : {}),
        },
      })
      if (active.current !== run) return
      const res = buildAIResult(out, {
        bean, method, doseG: dose, water: water ?? 'balanced',
        waterTdsBand: water ? waterTdsBandFromKey(water) : undefined,
        profile,
        moccamasterMode,
      })
      ownWrite.current = beanFacts(res.bean)
      if (await onChange(res.bean) !== false && active.current === run) setAiResult({ ...res, recipe: { ...res.recipe, ...planContext,
        ...(rec && ownGrind !== undefined && res.recipe.grind?.size === rec.size ? { grind: recipeGrind(rec) } : {}),
      } })
    } catch (e) {
      if (active.current !== run) return
      setErr((e as Error).message)
      setErrKind(e instanceof AIError ? e.kind : null)
    } finally { finishRecognition(run) }
  }

  const methodChips = (
    <div className="beanChoices" role="group" aria-label="Метод заваривания">
      {(Object.keys(METHODS) as MethodKey[]).map(m => (
        <button key={m} className={'chip' + (method === m ? ' on' : '')} aria-pressed={method === m} onClick={() => chooseMethod(m)}>
          {METHODS[m].label}
        </button>
      ))}
    </div>
  )
  const study = typeof document !== 'undefined' && document.documentElement.dataset.recipeStudy === 'recipe32'
  const doseControls = (<>
    <div className="doseRow">
      {DOSES.map(d => (
        <button key={d} className={'chip' + (dose === d ? ' on' : '')} aria-pressed={dose === d} onClick={() => chooseDose(d)}>
          {english ? englishCoffeeGrams(d) : `${d} г`}
        </button>
      ))}
      <span className="doseOwn">
        <NumField value={dose} onValue={chooseDose} decimal label={english ? 'Custom dose, g' : 'Своя доза, г'} placeholder={english ? 'custom' : 'своя'} />
        <span className="unit">{english ? 'g' : 'г'}</span>
      </span>
    </div>
    {dose !== null && !doseOk && <div className="small" style={{ color: '#ff6961', marginTop: 0 }}>{english ? 'Enter a dose from 1 to 500 g' : 'Доза от 1 до 500 г'}</div>}
  </>)
  const moccamasterControls = method === 'moccamaster' && (
    <fieldset className="brew-mode" disabled={busyAI} lang="ru">
      <legend>Режим Moccamaster</legend>
      <p className="small">Для обычного запуска оставь штатный цикл. При ручном режиме часть воды из рецепта сначала идёт на смачивание кофе.</p>
      <div><label><input type="radio" name={moccamasterModeGroup}
        checked={moccamasterMode === 'manual-prewet'} onChange={() => chooseMoccamasterMode('manual-prewet')} />
        {' '}С ручным предсмачиванием</label></div>
      <div><label><input type="radio" name={moccamasterModeGroup}
        checked={moccamasterMode === 'standard'} onChange={() => chooseMoccamasterMode('standard')} />
        {' '}Штатный цикл без предсмачивания</label></div>
    </fieldset>
  )

  const namedWaterControls = (
    <div className="bean-plan-context">
      {(!!waterChoices?.length || planWater) && <><label htmlFor={fieldId + '-plan-water'}>{english ? 'Planned water' : 'Плановая вода'}</label>
      <select id={fieldId + '-plan-water'} value={waterChoice ? 'profile:' + waterChoice.id : planWater ? 'saved' : ''}
        onChange={event => choosePlanWater(event.target.value)} aria-describedby={fieldId + '-plan-water-help'}>
        <option value="">{english ? 'Not selected' : 'Не выбрана'}</option>
        {planWater && !waterChoice && <option value="saved">{english ? 'Saved composition' : 'Сохранённый состав'}</option>}
        {waterChoices?.map(item => <option key={item.id} value={'profile:' + item.id}>{item.name}</option>)}
      </select></>}
      <p className="small" id={fieldId + '-plan-water-help'}>
        {waterChoices === null && (english ? 'Water profiles could not be read. ' : 'Не удалось прочитать профили воды. ')}
        {planWater ? describeWater(planWater) + (english
          ? '. Recorded; no automatic adjustment.'
          : '. Вода сохранится для повтора. Расчёт не изменится.')
          : (english ? 'Optional. Save the water you intend to use for repeat brews. It does not change the recipe.' : 'Воду можно записать для повтора чашки. На расчёт рецепта она не влияет.')}
      </p>
      {waterChoices && <AddPlanWater choices={waterChoices} en={english} onSave={(choices,item) => {
        setWaterChoices(choices)
        choosePlanWater('profile:' + item.id, choices)
      }}/>}
    </div>
  )
  const grindControls = rec && (
    <div className="bean-plan-context">
      <PlanGrinder current={profile.grinder} personal={personalProfile.grinder} en={english} onPick={grinder => {
        invalidateRecognition()
        setManualGrind(undefined)
        setRecipeModel(grinder === personalProfile.grinder ? undefined : grinder)
      }}/>
      {profile.grinder && <>
        <label htmlFor={fieldId + '-plan-grind'}>{english ? 'Grind setting' : 'Настройка помола'}</label>
        <input id={fieldId + '-plan-grind'} maxLength={80} value={ownGrind ?? calibratedSetting ?? ''}
          onChange={event => { invalidateRecognition(); setManualGrind({ key: grindKey, setting: event.target.value }) }}
          aria-describedby={fieldId + '-plan-grind-help'} placeholder={profile.grinder.id === 'eureka-drogheria'
            ? (english ? 'Dial divisions' : 'Деления шкалы')
            : (english ? 'Value on your dial' : 'Значение на твоей шкале')} />
        <p className="small" id={fieldId + '-plan-grind-help'}>
          {ownGrind !== undefined
            ? (english ? 'Only this recipe.' : 'Только этот рецепт.')
            : calibratedSetting
              ? (english ? 'From your calibration.' : 'Из твоей калибровки.')
              : (english ? 'No confirmed setting yet.' : 'Введи проверенное значение или оставь пустым.')}

          {profile.grinder.id === 'eureka-drogheria' && (english ? ' No verified conversion for this dial.' : ' Укажи деления Drogheria. Перевод из кликов не подтверждён.')}
          {!calibratedSetting && profile.grinder.id !== 'eureka-drogheria' && isApproximateSetting(profile.calibration[rec.size]) && <> {english ? 'Unverified reference:' : 'Непроверенный ориентир:'} {profile.calibration[rec.size]}.</>}
        </p>
      </>}
    </div>
  )

  if (onStarterBrew) {
    const elevation = formatBeanElevation(bean.elevationM)
    const lotFacts = [
      bean.origin,
      bean.process && (english ? englishProcessLabels[bean.process as keyof typeof englishProcessLabels] ?? bean.process : beanProcessLabel(bean.process)),
      typeof bean.variety === 'string' ? bean.variety : '',
      elevation && elevation + (english ? ' m' : ' м'),
    ].filter(Boolean).join(' · ')
    const rationale = method === 'moccamaster'
      ? 'Выбран режим капельной кофеварки: объём воды и помол рассчитаны для неё.'
      : bean.roastLevel === 'dark'
      ? 'Для тёмной обжарки рецепт предлагает воду прохладнее и помол крупнее, чтобы не усиливать горечь.'
      : bean.roastLevel === 'light'
        ? 'Для светлой обжарки рецепт предлагает воду горячее и помол мельче, чтобы помочь экстракции.'
        : 'Базовые настройки для выбранного способа. После первой чашки их можно подстроить по вкусу.'
    const starterTitle = english && method === 'v60' ? 'Starting recipe' : 'Стартовый рецепт'
    const starterOrigin = rec && ready
      ? planOriginFor(method, dose, method === 'v60' ? v60Reason(bean, rec, locale) : rationale)
      : undefined
    const openStarter = (destination: 'timer' | 'edit') => {
      if (!rec || !ready || !starterOrigin) return
      const plan = {
        ...recipeFromBean(bean, method, rec, recipeGrind(rec), dose),
        ...planContext,
        planOrigin: starterOrigin,
      }
      if (destination === 'edit') onMakeRecipe(method === 'v60' ? { ...plan, title: `${english ? 'My V60' : 'Мой V60'} · ${bean.name}` } : plan)
      else onStarterBrew(plan)
    }
    const starterCard = rec && ready && (
        <StarterPlanSurface title={starterTitle} locale={method === 'v60' ? locale : 'ru'}
          subtitle={english ? 'Starting guide' : 'Базовый план · ориентир'}
          facts={english && method === 'v60' ? englishPlanFacts(dose, Math.round(dose * rec.ratio), rec.temp) : `${dose} г кофе · ${Math.round(dose * rec.ratio)} г воды · ${method === 'moccamaster' ? 'автонагрев' : rec.temp + ' °C'}`}
          grind={<>{english && method === 'v60' ? 'Grind: ' : 'Помол: '}{mySetting && <>{mySetting} · </>}{english && method === 'v60' ? englishGrindSizes[rec.size] : SIZE_LABEL[rec.size]}</>}
          water={planWater ? describeWater(planWater) : undefined}
          mode={method === 'moccamaster' ? (moccamasterMode === 'standard' ? 'Штатный цикл' : 'С ручным предсмачиванием') : undefined}
          primaryDisabled={recipeBlocked} onBrew={() => openStarter('timer')}
          onEdit={method === 'v60' || method === 'moccamaster' || method === 'hario-switch' ? () => openStarter('edit') : undefined}>
          {grindControls}
          {method === 'moccamaster' && <p className="small">
            Ориентир помола: крупный песок или морская соль · <a href={BREW_KNOWLEDGE.moccamaster.sources[0].url} target="_blank" rel="noreferrer">Moccamaster USA</a>.
          </p>}
          <details>
            <summary>{english && method === 'v60' ? 'About this recipe' : study ? 'Почему такой рецепт' : 'Подробнее о рецепте'}</summary>
          {starterOrigin && <p className="small"><b>{english ? 'Where this recipe comes from?' : 'Откуда рецепт?'}</b>{' '}
            {starterOrigin.source} · {english ? 'used' : 'учтено'}: {starterOrigin.considered.join(' · ')}.
          </p>}
          {method === 'v60'
            ? <p><b>{english ? 'Why this recipe?' : 'Почему этот план?'}</b> {v60Reason(bean, rec, locale)}</p>
            : <p><b>Почему так:</b> {rationale}</p>}
            <p className="small">{english && method === 'v60'
              ? 'BrewMate’s starting settings are a guide, not a measurement or a standard. Hario UK suggests a ratio of 1:15–1:17, water at 92–94 °C, and a 30–45 s bloom. That guidance does not verify every BrewMate step or its total brew time.'
              : `${PRESET_DISCLAIMER} ${PRESET_EVIDENCE[method].boundary}`}</p>
            <p className="small">{study ? (english && method === 'v60'
              ? 'Origin and processing describe the lot, not its required grind or temperature.'
              : 'Происхождение и обработка описывают зерно, но не определяют помол или температуру.')
              : english && method === 'v60'
              ? 'Method, dose, roast level, and sometimes roast date affect the plan. Origin, variety, processing, and elevation describe the lot; they do not automatically set the temperature or grind.'
              : 'Что меняет план: способ, доза, обжарка и, для некоторых методов, её дата. Происхождение, разновидность, обработка и высота описывают лот: по ним не назначаем градусы или помол автоматически.'}</p>
            {rec.tips.map((tip, index) => <p className="small" key={index} lang="ru">{tip}</p>)}
            {method === 'moccamaster' && <p className="small"><a href="https://us.moccamaster.com/blogs/blog/the-science-behind-the-perfect-cup-of-coffee" target="_blank" rel="noreferrer">Про нагрев воды · Moccamaster USA</a></p>}
            {PRESET_EVIDENCE[method].source && <p className="small"><a href={PRESET_EVIDENCE[method].source?.url} target="_blank" rel="noreferrer">{english && method === 'v60' ? 'Hario UK V60 guide' : PRESET_EVIDENCE[method].source?.label}</a></p>}
          </details>
        </StarterPlanSurface>
    )
    const contextControls = study ? <section className="study-plan-inputs" aria-label={english ? 'Adjust recipe' : 'Настроить рецепт'}>
      <div className="study-plan-dose">
        <h2>{english ? 'Coffee dose' : 'Доза кофе'}</h2>
        {doseControls}
      </div>
      {moccamasterControls}
      {namedWaterControls}
    </section> : <>
      {namedWaterControls}
      <details><summary>{english ? `Coffee dose · ${doseOk ? englishCoffeeGrams(dose) : 'set a dose'}` : `Доза кофе · ${doseOk ? `${dose} г` : 'указать'}`}{method === 'moccamaster' ? (english ? ' and mode' : ' и режим') : ''}</summary>{doseControls}{moccamasterControls}</details>
    </>
    return <div className="beanEditor starter-recipe clean-starter-page" lang={locale}>
      <button type="button" className="back" onClick={onBack}>{starterFromLibrary ? (english ? '← Beans' : '← Зерно') : (english ? '← Today' : '← Сегодня')}</button>
      <header className="clean-starter-passport">
        <p className="small">{english ? 'Coffee for this brew' : 'Зерно для чашки'}</p>
        <h1 tabIndex={-1} ref={heading => { if (heading && document.activeElement === document.body) heading.focus() }}>{bean.name}</h1>
        {lotFacts && <p className="small">{lotFacts}</p>}
      </header>
      <label>{english ? 'Brew method' : 'Способ заваривания'}<select value={method ?? ''} onChange={e => {
        const value = e.target.value as MethodKey
        if (Object.hasOwn(METHODS, value)) chooseMethod(value)
        else if (method) chooseMethod(method)
      }}>
        <option value="">{english ? 'Choose a method' : 'Выбрать способ'}</option>
        {(Object.keys(METHODS) as MethodKey[]).map(key => <option key={key} value={key}>{english ? englishMethods[key] : METHODS[key].label}</option>)}
      </select></label>
      {method && <>
        {sourceCard && !study && contextControls}
        {sourceCard}
        {sourceCard && study && contextControls}
        {otherDoseHint}
        {sourceCard ? <details><summary>{english ? 'View the starting recipe' : 'Посмотреть стартовый рецепт'}</summary>{starterCard}</details> : starterCard}
        {!sourceCard && <section className="clean-starter-context" aria-label={english ? 'Recipe settings' : 'Настройки рецепта'}>{contextControls}</section>}
      </>}
      <button type="button" className="btn secondary" onClick={() => { focusPassport.current = true; setPassportOpen(true); onOpenFull?.() }}>{english ? 'All coffee details' : 'Все настройки зерна'}</button>
    </div>
  }

  const mainOrigin = rec && ready
    ? planOriginFor(method, dose, method === 'v60'
      ? v60Reason(bean, rec, 'ru')
      : 'Базовый план BrewMate для выбранного метода и дозы.')
    : undefined

  const PassportFrame = study ? 'div' : Fragment
  const identity = [bean.origin?.trim(), bean.process && beanProcessLabel(bean.process), bean.roastLevel && LEVEL_LABEL[bean.roastLevel],
    bean.roastDate && (days !== null ? `Обжарке ${days} дн.` : 'Проверь дату обжарки')].filter(Boolean).join(' · ')
  return (
    <div className="beanEditor bean-brew-first">
      <div className="beanActions">
        <button type="button" className="back" onClick={onBack}>← Зерно</button>
        <button type="button" className="btn beanDone" disabled={recipeBlocked} onClick={onBack}>Готово</button>
      </div>
      <PassportFrame {...(study ? {className:'study-passport'} : {})}>
      {study && <div className="study-ticket-label"><span>Паспорт зерна</span><span>{bean.roastDate ? 'Обж. ' + bean.roastDate : 'Дата не указана'}</span></div>}
      <h1>{bean.name || 'Новое зерно'}</h1>
      <p className="small" role="status">
        {recipeBlocked ? 'Изменения ещё не сохранены.' : 'Автосохранение на устройстве.'}
      </p>

      {identity && <p className="small bean-identity">{identity}</p>}
      <details className="bean-passport compact-explainer" open={passportOpen} onToggle={event => setPassportOpen(event.currentTarget.open)}>
        <summary ref={passportSummary}>Данные зерна · редактировать</summary>
        <section aria-label="Данные зерна">
      <div className="row"><label htmlFor={fieldId + "-name"}>Название</label>
        <input id={fieldId + "-name"} value={bean.name} onChange={e => set({ name: e.target.value })} placeholder="Эфиопия Иргачефф" /></div>

      <div className="row"><label htmlFor={fieldId + "-origin"}>Регион</label>
        <input id={fieldId + "-origin"} value={bean.origin ?? ''} onChange={e => set({ origin: e.target.value })} placeholder="Yirgacheffe" /></div>

      <div className="row"><label htmlFor={fieldId + "-process"}>Обработка</label>
        <select id={fieldId + "-process"} value={bean.process ?? ''} onChange={e => set({ process: e.target.value || undefined })}>
          <option value="">Не указана</option>
          {bean.process && !BEAN_PROCESSES.some(([key]) => key === bean.process) && <option value={bean.process}>{bean.process}</option>}
          {BEAN_PROCESSES.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
        </select>
      </div>
      <div className="row"><label htmlFor={fieldId + "-variety"}>Разновидность</label>
        <input id={fieldId + "-variety"} value={typeof bean.variety === 'string' ? bean.variety : ''} maxLength={140}
          list={fieldId + "-variety-options"} onChange={e => set({ variety: e.target.value || undefined })} />
        <VarietalOptions id={fieldId + "-variety-options"} />
      </div>
      <BeanElevationField value={elevationText} onChange={value => { invalidateRecognition(); setElevationText(value); setElevationError(false) }}
        onBlur={() => {
          const elevation = parseBeanElevation(elevationText)
          if (elevationText.trim() && !elevation) { setElevationError(true); return }
          const formatted = formatBeanElevation(elevation)
          if (formatted !== formatBeanElevation(bean.elevationM)) set({ elevationM: elevation })
          setElevationText(formatted)
        }} invalid={elevationError} />
      <BeanGlossary facts={{ ...bean, elevationM: parseBeanElevation(elevationText) }} />
      {lotReference && <details className="bean-glossary" lang="ru">
        <summary>Что известно о лоте</summary>
        <dl>
          {lotReference.facts.map(fact => <div key={fact.key}>
            <dt>{fact.label}</dt>
            <dd>{fact.value} <span className="small">· {fact.origin === 'roaster' ? 'Обжарщик' : fact.origin === 'label' ? 'Этикетка' : 'Твоя запись'}</span></dd>
          </div>)}
          <div><dt>Приготовление</dt>
            <dd>{lotReference.brewing} <span className="small">· Обжарщик</span></dd></div>
        </dl>
        {ownLotFacts.length > 0 && <>
          <p className="small"><b>Из твоей записи</b></p>
          <dl>
            {ownLotFacts.map(fact => <div key={fact.label}>
              <dt>{fact.label}</dt>
              <dd>{fact.value} <span className="small">· Этикетка/твоя правка</span></dd>
            </div>)}
          </dl>
        </>}
        <p className="small"><a href={lotReference.source.url} target="_blank" rel="noopener noreferrer">Открыть карточку лота</a>
          {' '}· получено {lotReference.source.fetchedAt}</p>
        <p className="small">{lotReference.notes.join(' ')}</p>
        <p className="small">{method === 'hario-switch'
          ? 'Рецепта Hario Switch на странице лота нет. Пока нет проверенного рецепта обжарщика, будет предложен базовый рецепт BrewMate.'
          : 'Страница лота описывает кофе, а не числа рецепта: дозу, температуру и помол она не задаёт.'}</p>
      </details>}

      <div className="row"><label htmlFor={fieldId + "-date"}>Дата обжарки</label>
        <input id={fieldId + "-date"} type="date" value={bean.roastDate ?? ''}
          aria-describedby={fieldId + "-date-status"} onChange={e => set({ roastDate: e.target.value || undefined })} /></div>
      <p className="small" id={fieldId + "-date-status"}>
        {!bean.roastDate ? 'Дата не указана. Оставь пустой, если не знаешь.' : days !== null ? `Обжарке: ${days} дн.` : 'Проверь дату обжарки.'}
      </p>

        <div className="row" role="group" aria-label="Степень обжарки" style={{ marginTop: 10, flexWrap: 'wrap' }}>
          <span>Обжарка</span>
          {(['light', 'medium', 'dark'] as RoastLevel[]).map(l => (
            <button key={l} className={'chip' + (bean.roastLevel === l ? ' on' : '')}
              aria-pressed={bean.roastLevel === l}
              onClick={() => set({ roastLevel: bean.roastLevel === l ? undefined : l })}>{LEVEL_LABEL[l]}</button>
          ))}
        </div>
      <details className="beanNotes">
        <summary>{bean.notes ? 'Заметки · есть запись' : 'Заметки · необязательно'}</summary>
        <label htmlFor={fieldId + "-notes"} className="small">Заметки о зерне</label>
        <textarea id={fieldId + "-notes"} value={bean.notes ?? ''} onChange={e => set({ notes: e.target.value })}
          placeholder="Дескрипторы, впечатления…" />
      </details>
        </section>
      </details>
      </PassportFrame>

      <section className="bean-brew-selection" aria-labelledby={brewTitle}>
        <h2 id={brewTitle}>{study ? 'Заваривание' : 'Рецепт для этого зерна'}</h2>
        {passportOpen && <p className="small">Для сохранения зерна выбирать метод и дозу не нужно.</p>}
      {study ? <label className="study-method">Метод заваривания
            <select className="select" value={method ?? ''} onChange={event => {
              const next = event.target.value as MethodKey | ''
              if (next) chooseMethod(next)
              else if (method) chooseMethod(method)
            }}>
              <option value="">Не выбран</option>
              {(Object.keys(METHODS) as MethodKey[]).map(m => <option value={m} key={m}>{METHODS[m].label}</option>)}
            </select>
          </label>
        : <><div className="small">Метод заваривания</div>{methodChips}</>}
      {study ? <div className="study-dose">
        <span>Доза кофе, г</span>
        <NumField value={dose} onValue={chooseDose} decimal label="Своя доза, г" placeholder="г" />
        <details><summary>Частые дозы</summary>
          <div className="doseRow">{DOSES.map(d => <button key={d} type="button" className={'chip' + (dose === d ? ' on' : '')} aria-pressed={dose === d} onClick={() => chooseDose(d)}>{d} г</button>)}</div>
        </details>
        {dose !== null && !doseOk && <p className="small" role="alert">Доза от 1 до 500 г</p>}
      </div> : <><div className="small">Доза кофе</div>{doseControls}</>}
      {moccamasterControls}
      <details className="bean-brew-context compact-explainer">
        <summary>Вода и кофемолка
          <span className="small"> · {[planWater?.name ?? (water ? WATER_PROFILES[water].label : 'вода не выбрана'), grinderName ?? 'кофемолка не выбрана'].join(' · ')}</span>
        </summary>
        <div className="small">Вода (по желанию)</div>
      {namedWaterControls}
      {!planWater && <>
      <div className="beanChoices" role="group" aria-label="Вода">
        {(Object.keys(WATER_PROFILES) as WaterKey[]).map(w => (
          <button key={w} className={'chip' + (water === w ? ' on' : '')} aria-pressed={water === w} onClick={() => chooseWater(w)}>
            {WATER_PROFILES[w].label}
          </button>
        ))}
      </div>
      {water && <div className="small" style={{ marginTop: 0 }}>{WATER_PROFILES[water].sub}</div>}
      </>}
      <div className="small">Кофемолка</div>
      <button type="button" className="card beanGrinder" onClick={onOpenGrinder}>
        <span>🔧 Личный профиль кофемолки</span>
      </button>
      {grinderName && <p className="small">Настройка берётся из твоей калибровки, если она есть.</p>}
      {grindControls}
      </details>
      {sourceCard}
      {otherDoseHint}

      {rec && ready ? (
        <section className="card compact-brew-card" aria-label="Стартовый план">
          <h3>{METHODS[method].label} · {dose} г кофе</h3>
          <p className="small">Базовый план · ориентир</p>
          <div className="recBig">
            <div>
              <div className={'recVal sm'}>{mySetting ?? SIZE_LABEL[rec.size]}</div>
              <div className="small">
                {mySetting ? (ownGrind === undefined ? 'из калибровки' : 'твоя настройка') : 'помол'}
                {!mySetting && rec.nudge ? ` (${nudgeText(rec.nudge)})` : ''}
              </div>
            </div>
            <div><div className="recVal">{method === 'moccamaster' ? 'Авто' : <>{rec.temp}<span className="u">°C</span></>}</div><div className="small">{method === 'moccamaster' ? 'нагрев воды' : 'вода'}</div></div>
            <div>
              <div className="recVal">{Math.round(dose * rec.ratio)}<span className="u"> г</span></div>
              <div className="small">воды · 1:{rec.ratio}</div>
            </div>
          </div>
          {recipeBlocked && <p className="small">Чтобы создать рецепт, сохрани или отмени правку зерна.</p>}
          <button className={sourceCard && study ? 'btn secondary' : 'btn'} disabled={recipeBlocked} onClick={() => onMakeRecipe({
            ...recipeFromBean(bean, method, rec, recipeGrind(rec), dose,
              water ? waterTdsBandFromKey(water) : undefined),
            ...planContext,
            ...(mainOrigin ? { planOrigin: mainOrigin } : {}),
          })}>
            Создать рецепт
          </button>
          <details className="beanNotes compact-explainer"><summary>Почему такой план</summary>
          {mainOrigin && <p className="small">
            <b>Откуда рецепт?</b> {mainOrigin.source}. {mainOrigin.reason}{' '}
            Учтено: {mainOrigin.considered.join(' · ')}.
            {lotReference && <> «{lotReference.brewing}» — назначение обжарщика, не степень обжарки.</>}
          </p>}
          <p className="small">{PRESET_DISCLAIMER} {PRESET_ADJUSTMENT_LIMIT}</p>
          {planWater && <p className="small">Плановая вода · {describeWater(planWater)}. Состав не меняет параметры автоматически.</p>}
          <div className="tip">
            <div>{PRESET_EVIDENCE[method].boundary}</div>
            {PRESET_EVIDENCE[method].source && (
              <div><a href={PRESET_EVIDENCE[method].source?.url} target="_blank" rel="noreferrer">{PRESET_EVIDENCE[method].source?.label}</a></div>
            )}
          </div>
          {rec.tips.map((t, i) => <div className="tip" key={i}>• {t}</div>)}
          <details className="compact-explainer">
            <summary>Принципы и дополнительные источники</summary>
            <div className="tip">
            {BREWING_PRINCIPLES.map(principle => (
              <div key={principle.id}>
                {principle.rule}
                {principle.sources.map(source => (
                  <div key={source.url}><a href={source.url} target="_blank" rel="noreferrer">{source.publisher}: {source.title}</a></div>
                ))}
              </div>
            ))}
          </div>
          {method === 'moccamaster' && (
            <div className="tip">
              <b>Источники профиля Moccamaster:</b>
              {BREW_KNOWLEDGE.moccamaster.sources.filter(source => source.url !== PRESET_EVIDENCE[method].source?.url).map(source => (
                <div key={source.url}><a href={source.url} target="_blank" rel="noreferrer">{source.publisher}: {source.title}</a></div>
              ))}
            </div>
          )}
          </details>
          <button type="button" className="linkBtn" onClick={onOpenGrindHelp}>Проверить помол по фото</button>
          </details>
          {savedDialIn && (
            <div className="card" style={{ display: 'block', cursor: 'default', marginTop: 12 }}>
              <b>Сохранённый профиль · {METHODS[method!].label}</b>
              <div className="small">
                {savedDialIn.positiveTrials}/{savedDialIn.totalTrials} положительных проб · зерно: {savedDialIn.beanName ?? savedDialIn.beanId ?? 'не указано'} · обжарка: {savedDialIn.roastDate ?? 'не указана'} · вода: {savedDialIn.waterTdsBand ? WATER_TDS_BAND_LABEL[savedDialIn.waterTdsBand] : 'категория TDS не выбрана'}.
              </div>
              <div>
                {savedDialIn.doseG} г / {savedDialIn.waterG} г · {savedDialIn.tempC} °C
                {savedDialIn.grindSize ? ` · ${SIZE_LABEL[savedDialIn.grindSize] ?? savedDialIn.grindSize}` : ''}
                {savedDialIn.grinderSetting ? ` · ${savedDialIn.grinderSetting}` : ''}
              </div>
              {strictLotMethod ? (
                <div className="small">Сохранённый профиль — только ориентир. Он не подтверждает конкретную кофемолку, воду чашки и режим заваривания. Для повтора открой сопоставимую чашку в журнале.</div>
              ) : applicableDialIn ? (
                <button className="btn" disabled={recipeBlocked} onClick={() => {
                  const scale = doseOk && dose !== null ? dose / applicableDialIn.doseG : 1
                  onMakeRecipe({
                    id: uid(),
                    title: `${bean.name || 'Зерно'} · личный подтверждённый профиль`,
                    method: applicableDialIn.method,
                    beanId: bean.id,
                    beanRoastDate: bean.roastDate,
                    waterTdsBand: applicableDialIn.waterTdsBand,
                    doseG: doseOk && dose !== null ? dose : applicableDialIn.doseG,
                    waterG: Math.round(applicableDialIn.waterG * scale),
                    tempC: applicableDialIn.tempC,
                    grind: profile.grinder ? {
                      grinder: profile.grinder,
                      size: applicableDialIn.grindSize as GrindSize | undefined,
                      setting: applicableDialIn.grinderSetting,
                    } : undefined,
                    steps: applicableDialIn.steps.map(step => ({ ...step, pourTo: Math.round(step.pourTo * scale) })),
                    createdAt: Date.now(),
                    updatedAt: Date.now(),
                  })
                }}>Использовать этот профиль для рецепта</button>
              ) : (
                <div className="small">Профиль сохранён для другой партии или даты обжарки. Он не будет автоматически применён к этому зерну.</div>
              )}
              {sourceTrial?.trial ? (
                <a className="btn secondary" href={formatRoute({ name: 'entry', id: sourceTrial.id })}>Открыть пробу в журнале</a>
              ) : (
                <div className="small">Проба, по которой сохранён профиль, недоступна на этом устройстве.</div>
              )}
              <div className="small">Профиль хранится отдельно от ручной калибровки и не переносит настройку на другие кофемолки.</div>
            </div>
          )}

          {historyEvidence && historyEvidence.brews > 0 && (
            <div className="card" style={{ display: 'block', cursor: 'default', marginTop: 12 }}>
              <b>Данные твоих завариваний</b>
              <div className="small">
                Сопоставимых чашек: {historyEvidence.brews}
                {historyEvidence.roastDate ? ` · обжарка ${historyEvidence.roastDate}` : ' · дата обжарки не указана'}.
                Учитываются только то же зерно, метод, кофемолка, дата обжарки и выбранная категория TDS (либо отсутствие выбора).
              </div>
              <div>
                {historyEvidence.meanRatio !== undefined ? `Среднее соотношение: 1:${historyEvidence.meanRatio}` : ''}
                {historyEvidence.ratioRange ? ` (наблюдалось 1:${historyEvidence.ratioRange[0].toFixed(1)}–1:${historyEvidence.ratioRange[1].toFixed(1)})` : ''}
                {historyEvidence.medianTempC !== undefined ? ` · медианная температура: ${historyEvidence.medianTempC} °C` : ''}
                {historyEvidence.tempRange ? ` (диапазон ${historyEvidence.tempRange[0]}–${historyEvidence.tempRange[1]} °C)` : ''}
              </div>
              <div className="small">
                <b>{historyEvidence.confidence === 'repeatable' ? 'Повторяющийся положительный сигнал' : historyEvidence.confidence === 'early-signal' ? 'Предварительный сигнал' : 'Пока нет надёжного сигнала'}</b>
                {' · '}{historyEvidence.confidenceNote}
              </div>
              <div className="small">
                {historyEvidence.ratedBrews
                  ? `Средняя оценка: ${historyEvidence.meanRating}/5 по ${historyEvidence.ratedBrews} чашкам`
                  : 'Оценки чашек пока не записаны'}
                {` · отмечен баланс: ${historyEvidence.balancedBrews}`}
              </div>
              {historyEvidence.grindSizes.length > 0 && (
                <div className="small">Уровни помола в истории: {historyEvidence.grindSizes.map(size => SIZE_LABEL[size as keyof typeof SIZE_LABEL] ?? size).join(', ')}. Это записи шкалы крупности, а не конвертация кликов между кофемолками.</div>
              )}
            </div>
          )}

          {historicalRecipe && (
            <div className="tip" style={{ marginTop: 10 }}>
              <b>Есть удачная чашка из истории</b>
              <div>Для этого зерна и метода есть запись с оценкой не ниже 4/5 и отмеченным балансом. Можно использовать её как альтернативную стартовую точку.</div>
              <div className="small">Сохраняются температура и настройка помола из той чашки; доза и вода масштабируются пропорционально. Проверь, что помол по-прежнему подходит текущей партии.</div>
              <button className="btn secondary" disabled={recipeBlocked} onClick={() => onMakeRecipe(historicalRecipe)}>Использовать исторический рецепт</button>
            </div>
          )}
        </section>
      ) : (
        <div className="small">Выбери метод и дозу — покажу помол, температуру и воду.</div>
      )}

      {!sameLot && previousV60 && previousV60.id !== otherDose?.log.id && !/\p{Surrogate}/u.test(previousV60.id) &&
        <section aria-label="Удачная чашка V60">
          <h2>Удачная чашка V60</h2>
          <p style={{ overflowWrap: 'anywhere' }}>{previousV60.label}</p>
          <p className="small">{Number.isFinite(previousV60.startedAt) && previousV60.startedAt > 0
            ? new Date(previousV60.startedAt).toLocaleString('ru-RU', { dateStyle: 'medium', timeStyle: 'short' })
            : 'Дата заваривания неизвестна'}</p>
          <a className="btn secondary" href={formatRoute({ name: 'entry', id: previousV60.id })}>Открыть чашку и её план</a>
          <a href={formatRoute({ name: 'entry', id: previousV60.id, intent: 'dose-trial' })}>Изменить один параметр</a>
        </section>}

      <div className="small">Фото (по желанию)</div>
      <div className="card" style={{ display: 'block', cursor: 'default' }}>
        <input ref={fileRef} type="file" accept="image/*" capture="environment" hidden
          onChange={e => { const f = e.target.files?.[0]; if (f) onPhoto(f); e.currentTarget.value = '' }} />
        <input ref={pkgRef} type="file" accept="image/*" capture="environment" hidden
          onChange={e => { const f = e.target.files?.[0]; if (f) onPackage(f); e.currentTarget.value = '' }} />
        <button className={study ? "btn secondary" : "btn"} style={{ marginTop: 0 }} disabled={busyAI || !ready || recipeBlocked} onClick={() => pkgRef.current?.click()}>
          {busyAI ? '🤖 Думаю…' : '🤖 Фото пачки → AI-рецепт'}
        </button>
        <div className="small" style={{ margin: '6px 0 0' }}>
          {ready
            ? `Рецепт будет под: ${METHODS[method].label}, ${dose} г кофе${water ? `, вода: ${WATER_PROFILES[water].label.replace(/^\S+\s/, '').toLowerCase()}` : ''}.`
            : 'Сначала выбери метод и дозу — рецепт по фото пачки собирается именно под них.'}
        </div>
        <button className="btn secondary" disabled={recipeBlocked} onClick={() => fileRef.current?.click()}>
          {busy ? 'Анализирую…' : '📷 Оценить обжарку по фото'}
        </button>
        {bean.agtron !== undefined && (
          <>
            <div className="row" style={{ marginTop: 10 }}>
              {bean.photoColor && <span className="swatch" style={{ background: bean.photoColor }} />}
              <span className="swatchLabel">Оценка обжарки по фото</span>
            </div>
            <div className="small" role="note" style={{ margin: '6px 0 0' }}>
              Это приблизительная визуальная оценка, не является измерением Agtron. На результат влияют освещение, фон и камера.
            </div>
          </>
        )}
        <div className="small" style={{ margin: '8px 0 0' }}>
          {aiCfg
            ? `AI — свой ключ: ${aiCfg.provider} · ${aiCfg.model}`
            : 'AI по фото пачки — через сервер BrewMate, с дневным лимитом запросов.'}{' '}
          <button type="button" className="linkBtn" onClick={onOpenAI}>
            {aiCfg ? 'изменить' : 'настроить AI'}
          </button>
        </div>
      </div>

      {err && <div className="small" style={{ color: '#ff6961' }}>{err}</div>}
      {(errKind === 'limit_user' || errKind === 'limit_global') && (
        <button className="btn secondary" onClick={onOpenAI}>🔑 Добавить свой ключ</button>
      )}

      {aiResult && (
        <div className="card aiResult" style={{ display: 'block', cursor: 'default' }}>
          <div style={{ fontWeight: 600 }}>🤖 Пачка распознана</div>
          <div className="meta">
            {[aiResult.bean.name, aiResult.bean.origin, aiResult.bean.process ? beanProcessLabel(aiResult.bean.process) : undefined,
              aiResult.bean.roastLevel && LEVEL_LABEL[aiResult.bean.roastLevel]].filter(Boolean).join(' · ') || 'данные с пачки не нашлись'}
            {' — записано в карточку зерна выше'}
          </div>
          <div style={{ marginTop: 10 }}>Рецепт: <b>{aiResult.recipe.title}</b></div>
          {aiResult.recipe.waterPlan && <p className="small">Плановая вода · {describeWater(aiResult.recipe.waterPlan)}</p>}
          <div className="meta">
            {aiResult.recipe.doseG} г кофе · {aiResult.recipe.waterG} г воды · {aiResult.recipe.method === 'moccamaster' ? 'автонагрев' : `${aiResult.recipe.tempC}°C`}
            {aiResult.recipe.grind?.size ? ` · помол: ${SIZE_LABEL[aiResult.recipe.grind.size]}` : ''}
            {aiResult.recipe.grind?.setting ? ` (${aiResult.recipe.grind.setting})` : ''}
            {` · шагов: ${aiResult.recipe.steps.length}`}
          </div>
          <div className="small" style={{ marginTop: 8 }}>
            Расчётные числа здесь берёт тот же локальный движок, что и в стартовом плане: AI помогает распознать данные пачки, но не угадывает клики или параметры заваривания. Так сохраняется единая логика рекомендаций.
          </div>
          <button className="btn" disabled={recipeBlocked} onClick={() => onMakeRecipe(aiResult.recipe)}>Открыть рецепт →</button>
          <button className="btn secondary" onClick={() => setAiResult(null)}>Не нужен</button>
        </div>
      )}

      </section>

    </div>
  )
}
