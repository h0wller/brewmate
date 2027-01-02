import {readMoccaSweetnessHistory,verifyMoccaSweetnessHistory,saveMoccaSweetness} from './brewlog/moccamasterSweetnessStorage'
import {readSwitchSweetnessHistory,verifySwitchSweetnessHistory,saveSwitchSweetness} from './brewlog/switchSweetnessStorage'
import { evidenceForContextClaim } from '../experiments/enso-knowledge/knowledgeCore'
import { Fragment, useEffect, useId, useMemo, useRef, useState, type ReactNode, type SyntheticEvent } from 'react'
import type { BrewLog, Recipe } from './types'
import { planValue, repeatPlanFromLog, type RepeatPlan } from './brewlog/repeatPlan'
import { GRINDER_KEY, loadProfile, grindFor } from './grinders/profile'
import { grinderLabel, migrateGrind, sameGrinderProfile } from './grinders/grind'
import { canAdjustGrind, canOpenGuidedTrial, sameSettingOnProfile, type TrialField, decisions, makeTrial, validChange, linkSource, readDecision, saveDecision, trialSource, unfinishedTrials, proposeTasteTrial, proposeInCupTasteTrial, improveFromTaste, tasteImprovements, type Decision, type TasteAnswers, type TasteClarify, type TasteImprove, type TasteFlow, assessTasteTiming, pourTrialDirection, proposeSwitchTimingRepeat, switchDelayChoices, type SwitchDelayPhase, unconfirmedMoccamasterDuration, proposeMoccamasterTimingRepeat, moccamasterDelayChoices, type MoccamasterDelayPhase, hasSlowSharpAcidity, hasFastBitterFlow, hasBodyStrengthConflict, assessBodyStrengthGate, bodyStrengthQuestion, bodyStrengthChoices, type BodyStrengthChoice } from './brewlog/cupDecision'
import { compareCups } from './brewlog/compare'
import { assessWaterTrial, sameWaterRecord, waterTrialMessage, missingRecordedVolumeTds } from './brewlog/waterTrial'
import { describeWater, loadWaterProfiles, waterSnapshot } from './water/profiles'
import { ExtractionComparison } from './extraction/ExtractionComparison'
import { SavedExtractionComparison } from './extraction/SavedExtractionComparison'
import { canRepeatStoredPlan, loadRecipeListSnapshot, readJournalForBackup, readStoredDeleted, uid } from './storage'
import { dryTemperatureReview, strengthDoseReview, sweetnessTemperatureReview, temperatureReview } from './brewlog/temperatureReview'
import { actualCupWater } from './brewlog/actualWater'
import { switchSweetnessReview } from './brewlog/switchSweetnessReview'
import { moccamasterStrengthReview, moccamasterSweetnessDoseReview, switchStrengthReview } from './brewlog/moccamasterStrengthReview'
import { readMoccaStrengthHistory, verifyMoccaStrengthHistory, saveMoccaStrengthOutcome } from './brewlog/moccamasterStrengthOutcomeStorage'
import { exactSweetnessPlan } from './brewlog/sweetnessOutcome'
import { readSweetnessHistory, verifySweetnessHistory, saveSweetnessOutcome } from './brewlog/sweetnessOutcomeStorage'
import { readSwitchStrengthHistory, verifySwitchStrengthHistory, saveSwitchStrengthOutcome } from './brewlog/switchStrengthOutcomeStorage'
import { captureOutcomeSnapshot, freshOutcomeComparison } from './brewlog/backupTemperatureOutcomes'
import { historicalDryTemperatureOutcome, historicalTemperatureOutcome, outcomeAnchor, saveDryTemperatureOutcome, saveTemperatureOutcome, readStrengthHistory, verifyStrengthHistory, saveStrengthOutcome } from './brewlog/temperatureOutcomeStorage'
import type { DryTemperatureOutcome, TemperatureOutcome } from './brewlog/temperatureOutcome'
import { freshStrengthOutcome } from './brewlog/strengthOutcome'
import { triedCups, triedWitness } from './brewlog/triedTrials'
import { fmtDate } from './brewlog/format'
import { fmt } from './useBrewTimer'
import { analyzeBrewEvidence, type BrewOperatorObservation, type BrewMeasurementEvidence } from './brewlog/brewEvidence'
import { BREW_OBSERVATION_PREFIX, brewObservationKey, readBrewObservation, saveBrewObservation } from './brewlog/brewObservation'
import { canUseJournalMutation, withJournalMutation } from './journalMutation'
import { captureTemperatureMemory, readTemperatureMemory, temperatureMemoryStillCurrent, verifyTemperatureMemory, type TemperatureMemory } from './brewlog/temperatureOutcomeMemory'
import { proposeV60PourExperiment, type PourExperimentDirection } from './brewlog/v60PourExperiment'
import { EXTRACTION_RECORDS_KEY, readStoredExtractionSnapshot } from './extraction/storedHistoryReader'
import { EXTRACTION_HISTORY_CHANGED } from './extraction/history'
import { matchesExtractionRecordCup } from './extraction/records'
import { readExtractionMeasurement } from './extraction/measurement'
import { repeatDoseContext, planDosesComparable, type RepeatDoseContext } from './brewlog/repeatDose'
import { navigate } from './useRoute'
import { SwitchTrialPreview } from './SwitchTrialPreview'
import { hasUserReportedBrewLogField, hasV60SweetnessWaterSelection } from './brewlog/provenance'
import { TASTE_LABEL } from './brewlog/taste'
import { findGrinder } from './grinders/catalog'
import { getGrinderScale } from './grinders/presets'
import { LivingEnsoCue } from './companion/LivingEnsoCue'
import { loadSkillLevel, showHints } from './companion/level'
import { CupComparisonSummary } from './CupComparisonSummary'
import './cupDecision.css'

export type ResumeTrial = { recipes: Recipe[]; open: (id: string) => boolean }

const staleTrialError = 'Исходная чашка изменилась или удалена. Обновите журнал перед новой пробой.'
const observationFields = ['finish','flow','pourCount','pouringDurationS'] as const
const unavailableDryReview={kind:'unavailable'} as const
// Do not change the protected historical witness or backup. This is a live
// eligibility check against the latest exact-cup measurement snapshot.
function comparableDoseReview<T extends {kind:string;source?:BrewLog}>(candidate:T|undefined,
  snapshot:ReturnType<typeof readStoredExtractionSnapshot>|undefined, log:BrewLog) {
  return candidate?.source&&(!snapshot||!planDosesComparable(snapshot,candidate.source,log))
    ? unavailableDryReview : candidate
}


// Read-only comparison: the same protected exact-pair witness as the writer.
// Confirming or choosing does not record any result or observation.
function dryComparisonMatches(source:BrewLog,child:BrewLog,observation:BrewOperatorObservation,witness:string):boolean {
  if(observation.flow!=='normal'||(observation.finish&&observation.finish!=='with-timer'))return false
  try {
    return freshOutcomeComparison({source:outcomeAnchor(source),child:outcomeAnchor(child),goal:'astringent'},
      {flow:'normal',finish:observation.finish??null,pourCount:observation.pourCount??null,pouringDurationS:observation.pouringDurationS??null},
      captureOutcomeSnapshot(localStorage))?.confirmation===witness
  }catch{return false}
}

const emptyObservation: BrewOperatorObservation = {}
const sameObservation = (a: BrewOperatorObservation, b: BrewOperatorObservation) =>
  observationFields.every(field => a[field] === b[field])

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
function InCupTasteOption({ answers, method, measurement }: { answers: TasteAnswers; method: string; measurement?: BrewMeasurementEvidence }) {
  const [intense, setIntense] = useState(false)
  const [cupAvailable, setCupAvailable] = useState(false)
  const proposal = proposeInCupTasteTrial(answers, intense, cupAvailable, method)
  if (!proposal) return null
  const asksIntensity = proposeInCupTasteTrial(answers, undefined, undefined, method)?.kind === 'confirm-intensity'
  const machineDry = method === 'moccamaster' && answers.improve === 'astringent'
  const dryEvidence = machineDry ? evidenceForContextClaim('EC-TDS-01', 'moccamaster') : null
  return <div>
    {asksIntensity && <button type="button" className={'chip' + (intense ? ' on' : '')}
      aria-pressed={intense} onClick={() => { setIntense(!intense); setCupAvailable(false) }}>Вся чашка слишком интенсивная</button>}
    {proposal.kind !== 'confirm-intensity' && <details className="compact-explainer" onToggle={event => setCupAvailable(event.currentTarget.open)}>
      <summary>Проверить прямо сейчас · если чашка ещё есть</summary>
      {proposal.kind === 'in-cup' && <><p className="small"><b>Enso:</b> {proposal.beverageG} г готового напитка + {proposal.addedWaterG} г той же воды.
        Сравни {proposal.compare} с неразбавленной порцией при похожей температуре. Рецепт и замеры не меняются.</p>
        {machineDry && <><p className="small">Это проба концентрации, не диагноз сухости. Уже состоявшаяся экстракция не меняется.</p>
          {measurement?.status === 'recorded' ? <p className="small">Записанный TDS {measurement.tdsPercent.toLocaleString('ru-RU',{maximumFractionDigits:2})}% · после разбавления примерно {(measurement.tdsPercent*proposal.beverageG/(proposal.beverageG+proposal.addedWaterG)).toLocaleString('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2})}% (расчёт без учёта минералов воды, не замер).</p>
            : <p className="small">{measurement?.status === 'choose-record' ? 'Несколько замеров: не выбираю автоматически.' : 'Нет единственного подтверждённого замера.'} TDS разбавленной порции не рассчитываю.</p>}
          {dryEvidence && <details className="compact-explainer"><summary>Почему так?</summary><p className="small">{dryEvidence.claim.finding} {dryEvidence.claim.limits} 15 г воды — отдельная проба BrewMate, не установленная исследованием дозировка.</p>{Object.values(dryEvidence.sources).map(source=><p key={source.url}><a href={source.url} target="_blank" rel="noopener noreferrer">{source.authors} · {source.title}</a></p>)}</details>}
        </>}
      </>}

    </details>}
  </div>
}

// An optional observation of the same drink, not a comparison of recipes.
// Closing or changing the cup/goal discards the temporary answer.
function DryCoolingCheck({preserveStrength}:{preserveStrength:boolean}) {
  const [answer,setAnswer]=useState('')
  const choiceId=useId()
  const finding=answer==='less'?'Сухость ощущается меньше.':answer==='more'?'Сухость ощущается сильнее.':
    answer==='same'?'Заметной разницы нет.':answer==='different'?'Это разные чашки; влияние остывания отдельно не подтверждено.':'Сравнение не подтверждено.'
  return <details className="compact-explainer">
    <summary onClick={()=>setAnswer('')}>Сравнить сухость при остывании</summary>
    <p className="small">Попробуй одну и ту же чашку тёплой и после остывания, без добавления воды. {preserveStrength?'Крепость понравилась — оставь её как есть.':''} Это проба без записи.</p>
    <label htmlFor={choiceId}>Сухость в той же чашке после остывания</label>
    <select id={choiceId} className="select" value={answer} onChange={event=>setAnswer(event.target.value)}>
      <option value="">Не сравнено</option>
      <option value="less">Стала меньше</option>
      <option value="same">Так же</option>
      <option value="more">Стала сильнее</option>
      <option value="unknown">Не знаю</option>
      <option value="different">Это разные чашки</option>
    </select>
    <p className="small" role="status">{answer&&<>{finding} {answer!=='unknown'&&answer!=='different'?'Восприятие может меняться при остывании; это не доказывает причину сухости. ':''}Не меняй рецепт по одному этому наблюдению. Если нужна новая проба, сравни две чашки при похожей температуре.</>}</p>
  </details>
}

export function CupDecision({ log, history, plan, preflight, onMakeTrial, onSave, onDecisionChange, resumeTrial, doseTrialIntent = false, feedback }: {
  log: BrewLog
  history: BrewLog[]
  plan: RepeatPlan
  doseTrialIntent?: boolean
  resumeTrial?: ResumeTrial
  preflight: () => string | undefined
  onMakeTrial: (recipe: Recipe) => boolean | void
  onSave: (cup?: BrewLog) => void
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
  const [field, setField] = useState<Exclude<TrialField, 'doseOnlyG' | 'pourSteps'> | ''>(chooseField ? '' : 'doseG')
  const [grinder, setGrinder] = useState(() => loadProfile().grinder)
  const grindAvailable = canAdjustGrind(plan, grinder)
  const temperature = field === 'tempC'
  const [draft, setDraft] = useState('')
  const [waterProfiles, setWaterProfiles] = useState<ReturnType<typeof loadWaterProfiles> | null>(null)
  const waterSelectId = useId()
  const doseControlLabel = useId()
  const sourceWater = log.method === 'moccamaster' ? actualCupWater(log) : waterSnapshot(log.waterSnapshot)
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
  const [bodyStrengthPick,setBodyStrengthPick]=useState<{witness:string;goal:'too-weak';raw:string|null|undefined;answers:BrewOperatorObservation;choice:BodyStrengthChoice}>()
  const proposalAnchor = useRef<HTMLDivElement>(null)
  const questionAnchor = useRef<HTMLDivElement>(null)
  const evidenceAnchor = useRef<HTMLDivElement>(null)
  const bodyCueAnchor = useRef<HTMLFieldSetElement>(null)
  const memoryCueAnchor = useRef<HTMLElement>(null)
  const [confirmedSameGrinder, setConfirmedSameGrinder] = useState(false)
  // Answers refer to this exact anchored source revision, not merely its route id.
  const observationWitness = useMemo(() => triedWitness([log]), [log])
  const observationKey = plan.method === 'v60' ? brewObservationKey(log) : undefined
  const [observationRevision,setObservationRevision] = useState(0)
  // The revision belongs to this external-storage read snapshot; a key
  // event or confirmed write must reread even if the displayed log is unchanged.
  const storedObservation = useMemo(() => ({
    revision:observationRevision, value:plan.method === 'v60' ? readBrewObservation(log) : undefined,
  }), [log,plan.method,observationRevision]).value
  const savedAnswers = storedObservation?.kind === 'saved' ? storedObservation.record.answers ?? emptyObservation : emptyObservation
  const savedRaw = storedObservation?.kind === 'unavailable' ? undefined : storedObservation?.raw
  const [observed, setObserved] = useState<{witness:string; raw?:string|null; value:BrewOperatorObservation}>()
  const currentDraft = observed?.witness === observationWitness ? observed : undefined
  const staleObservationDraft = !!currentDraft && currentDraft.raw !== savedRaw
  // A new stored report supersedes the stale draft immediately. The old draft
  // is never read by Enso or committed on behalf of the other tab.
  const observation = currentDraft && !staleObservationDraft ? currentDraft.value : savedAnswers
  const currentObservationWitness = useRef(observationWitness)
  currentObservationWitness.current = observationWitness
  const observationSaving = useRef<string|undefined>(undefined)
  const [savingObservationWitness,setSavingObservationWitness] = useState<string>()
  const observationBusy = savingObservationWitness === observationWitness
  const [observationMessage,setObservationMessage] = useState<{witness:string;text:string}>()
  const observationHelpId = useId()
  const canWriteObservation = savedRaw !== undefined && canUseJournalMutation()
  const observationDirty = !sameObservation(observation,savedAnswers)
  const hasObservationAnswers = observationFields.some(field=>observation[field] !== undefined)
  const updateObservation = (patch: Partial<BrewOperatorObservation>) => {
    if(observationSaving.current === observationWitness) return
    setObservationMessage(undefined)
    setBodyStrengthPick(undefined)
    setObserved(previous => ({
      witness:observationWitness,raw:savedRaw,
      value:{...(previous?.witness === observationWitness && previous.raw === savedRaw ? previous.value : savedAnswers),...patch},
    }))
  }
  const flow: TasteFlow | undefined = observation.finish === 'timer-left-running' ? 'timer-left-running' : observation.flow
  const setFlow = (value: TasteFlow | undefined) => {
    if (value === 'timer-left-running') updateObservation({finish:value,flow:undefined})
    else updateObservation({flow:value, ...(observation.finish === 'timer-left-running' ? {finish:undefined} : {})})
  }
  const [measurementPick,setMeasurementPick] = useState<{witness:string;id:string}>()
  const [experimentPick,setExperimentPick] = useState<{witness:string;field:'pourSteps'|'tempC';value:PourExperimentDirection|number}>()
  const [measurementRevision,setMeasurementRevision] = useState(0)
  const [outcomeRevision,setOutcomeRevision] = useState(0)
  const historicalOutcome = useMemo(()=>({revision:[measurementRevision,outcomeRevision],value:log.method==='v60'?historicalTemperatureOutcome(outcomeAnchor(log)):undefined}),[log,measurementRevision,outcomeRevision]).value
  const historicalDryOutcome=useMemo(()=>({revision:[measurementRevision,outcomeRevision],value:log.method==='v60'?historicalDryTemperatureOutcome(outcomeAnchor(log)):undefined}),[log,measurementRevision,outcomeRevision]).value
  const strengthHistoryRead=useMemo(()=>({revision:[measurementRevision,outcomeRevision,observationRevision],
    value:log.method==='v60'?readStrengthHistory(outcomeAnchor(log)):undefined}),[log,measurementRevision,outcomeRevision,observationRevision]).value
  const [strengthHistoryVerified,setStrengthHistoryVerified]=useState<{candidate:typeof strengthHistoryRead;valid:boolean}>()
  useEffect(()=>{
    if(strengthHistoryRead?.kind!=='candidate')return
    let cancelled=false
    void verifyStrengthHistory(strengthHistoryRead).then(valid=>{if(!cancelled)setStrengthHistoryVerified({candidate:strengthHistoryRead,valid})})
    return ()=>{cancelled=true}
  },[strengthHistoryRead])
  const historicalStrengthOutcome=strengthHistoryRead?.kind==='candidate'&&strengthHistoryVerified?.candidate===strengthHistoryRead&&strengthHistoryVerified.valid
    ?strengthHistoryRead.record:undefined
  const hasStrengthHistory=!!strengthHistoryRead&&strengthHistoryRead.kind!=='none'
  const strengthHistoryChecking=strengthHistoryRead?.kind==='candidate'&&strengthHistoryVerified?.candidate!==strengthHistoryRead
  const moccaHistoryRead=useMemo(()=>({revision:[measurementRevision,outcomeRevision],value:log.method==='moccamaster'?readMoccaStrengthHistory(outcomeAnchor(log)):undefined}),[log,measurementRevision,outcomeRevision]).value
  const [moccaHistoryVerified,setMoccaHistoryVerified]=useState<{candidate:typeof moccaHistoryRead;valid:boolean}>()
  useEffect(()=>{
    if(moccaHistoryRead?.kind!=='candidate')return
    let cancelled=false
    void verifyMoccaStrengthHistory(moccaHistoryRead).then(valid=>{if(!cancelled)setMoccaHistoryVerified({candidate:moccaHistoryRead,valid})})
    return ()=>{cancelled=true}
  },[moccaHistoryRead])
  const historicalMoccaOutcome=moccaHistoryRead?.kind==='candidate'&&moccaHistoryVerified?.candidate===moccaHistoryRead&&moccaHistoryVerified.valid?moccaHistoryRead.record:undefined
  const hasMoccaHistory=!!moccaHistoryRead&&moccaHistoryRead.kind!=='none'
  const moccaHistoryChecking=moccaHistoryRead?.kind==='candidate'&&moccaHistoryVerified?.candidate!==moccaHistoryRead
  const switchHistoryRead=useMemo(()=>({revision:[measurementRevision,outcomeRevision],value:log.method==='hario-switch'?readSwitchStrengthHistory(outcomeAnchor(log)):undefined}),[log,measurementRevision,outcomeRevision]).value
  const [switchHistoryVerified,setSwitchHistoryVerified]=useState<{candidate:typeof switchHistoryRead;valid:boolean}>()
  useEffect(()=>{
    if(switchHistoryRead?.kind!=='candidate')return
    let cancelled=false
    void verifySwitchStrengthHistory(switchHistoryRead).then(valid=>{if(!cancelled)setSwitchHistoryVerified({candidate:switchHistoryRead,valid})})
    return ()=>{cancelled=true}
  },[switchHistoryRead])
  const historicalSwitchOutcome=switchHistoryRead?.kind==='candidate'&&switchHistoryVerified?.candidate===switchHistoryRead&&switchHistoryVerified.valid?switchHistoryRead.record:undefined
  const hasSwitchHistory=!!switchHistoryRead&&switchHistoryRead.kind!=='none'
  const switchHistoryChecking=switchHistoryRead?.kind==='candidate'&&switchHistoryVerified?.candidate!==switchHistoryRead

  const switchSweetnessHistoryRead=useMemo(()=>({revision:[measurementRevision,outcomeRevision,observationRevision],value:log.method==='hario-switch'?readSwitchSweetnessHistory(outcomeAnchor(log)):undefined}),[log,measurementRevision,outcomeRevision,observationRevision]).value
  const [switchSweetnessHistoryVerified,setSwitchSweetnessHistoryVerified]=useState<{candidate:typeof switchSweetnessHistoryRead;valid:boolean}>()
  useEffect(()=>{
    if(switchSweetnessHistoryRead?.kind!=='candidate')return
    let cancelled=false
    void verifySwitchSweetnessHistory(switchSweetnessHistoryRead).then(valid=>{if(!cancelled)setSwitchSweetnessHistoryVerified({candidate:switchSweetnessHistoryRead,valid})})
    return ()=>{cancelled=true}
  },[switchSweetnessHistoryRead])
  const historicalSwitchSweetnessOutcome=switchSweetnessHistoryRead?.kind==='candidate'&&switchSweetnessHistoryVerified?.candidate===switchSweetnessHistoryRead&&switchSweetnessHistoryVerified.valid?switchSweetnessHistoryRead.record:undefined
  const hasSwitchSweetnessHistory=!!switchSweetnessHistoryRead&&switchSweetnessHistoryRead.kind!=='none'
  const switchSweetnessHistoryChecking=switchSweetnessHistoryRead?.kind==='candidate'&&switchSweetnessHistoryVerified?.candidate!==switchSweetnessHistoryRead
  const moccaSweetnessHistoryRead=useMemo(()=>({revision:[measurementRevision,outcomeRevision,observationRevision],value:log.method==='moccamaster'?readMoccaSweetnessHistory(outcomeAnchor(log)):undefined}),[log,measurementRevision,outcomeRevision,observationRevision]).value
  const [moccaSweetnessHistoryVerified,setMoccaSweetnessHistoryVerified]=useState<{candidate:typeof moccaSweetnessHistoryRead;valid:boolean}>()
  useEffect(()=>{
    if(moccaSweetnessHistoryRead?.kind!=='candidate')return
    let cancelled=false
    void verifyMoccaSweetnessHistory(moccaSweetnessHistoryRead).then(valid=>{if(!cancelled)setMoccaSweetnessHistoryVerified({candidate:moccaSweetnessHistoryRead,valid})})
    return ()=>{cancelled=true}
  },[moccaSweetnessHistoryRead])
  const historicalMoccaSweetnessOutcome=moccaSweetnessHistoryRead?.kind==='candidate'&&moccaSweetnessHistoryVerified?.candidate===moccaSweetnessHistoryRead&&moccaSweetnessHistoryVerified.valid?moccaSweetnessHistoryRead.record:undefined
  const hasMoccaSweetnessHistory=!!moccaSweetnessHistoryRead&&moccaSweetnessHistoryRead.kind!=='none'
  const moccaSweetnessHistoryChecking=moccaSweetnessHistoryRead?.kind==='candidate'&&moccaSweetnessHistoryVerified?.candidate!==moccaSweetnessHistoryRead
  const sweetnessHistoryRead=useMemo(()=>({revision:[measurementRevision,outcomeRevision,observationRevision],value:log.method==='v60'?readSweetnessHistory(outcomeAnchor(log)):undefined}),[log,measurementRevision,outcomeRevision,observationRevision]).value
  const [sweetnessHistoryVerified,setSweetnessHistoryVerified]=useState<{candidate:typeof sweetnessHistoryRead;valid:boolean}>()
  useEffect(()=>{
    if(sweetnessHistoryRead?.kind!=='candidate')return
    let cancelled=false
    void verifySweetnessHistory(sweetnessHistoryRead).then(valid=>{if(!cancelled)setSweetnessHistoryVerified({candidate:sweetnessHistoryRead,valid})})
    return ()=>{cancelled=true}
  },[sweetnessHistoryRead])
  const historicalSweetnessOutcome=sweetnessHistoryRead?.kind==='candidate'&&sweetnessHistoryVerified?.candidate===sweetnessHistoryRead&&sweetnessHistoryVerified.valid?sweetnessHistoryRead.record:undefined
  const hasSweetnessHistory=!!sweetnessHistoryRead&&sweetnessHistoryRead.kind!=='none'
  const sweetnessHistoryChecking=sweetnessHistoryRead?.kind==='candidate'&&sweetnessHistoryVerified?.candidate!==sweetnessHistoryRead

  useEffect(() => {
    const refresh = () => setMeasurementRevision(previous => previous + 1)
    const storageChanged = (event:StorageEvent) => {
      if(event.key === null || event.key === 'brewmate.logs.v1' || event.key === 'brewmate.deleted.v1') {
        setObserved(undefined)
        setBodyStrengthPick(undefined)
        setObservationMessage(undefined)
        setObservationRevision(previous=>previous+1)
        setExperimentPick(undefined)
        setMeasurementPick(undefined)
        refresh()
      } else if(observationKey && event.key === observationKey) {
        setBodyStrengthPick(undefined)
        setObservationMessage(undefined)
        setObservationRevision(previous=>previous+1)
        setExperimentPick(undefined)
        setGuidedGrind('')
        setConfirmedSameGrinder(false)
      } else if (event.key.startsWith('brewmate.temperature-outcome.') || event.key === EXTRACTION_RECORDS_KEY || ['brewmate.recipes.v1','brewmate.beans.v1','brewmate.water-profiles.v1'].includes(event.key) || ((log.method==='moccamaster'||log.method==='hario-switch')&&(event.key===GRINDER_KEY||event.key.startsWith('brewmate.trial-source.v1.')||event.key.startsWith('brewmate.decision.v1.'))) || (observationKey && (
        event.key === GRINDER_KEY || event.key.startsWith(BREW_OBSERVATION_PREFIX) ||
        event.key.startsWith('brewmate.trial-source.v1.') || event.key.startsWith('brewmate.decision.v1.')
      ))) refresh()
    }
    window.addEventListener(EXTRACTION_HISTORY_CHANGED,refresh)
    window.addEventListener('storage',storageChanged)
    return () => { window.removeEventListener(EXTRACTION_HISTORY_CHANGED,refresh);window.removeEventListener('storage',storageChanged) }
  },[observationKey,log.method])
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
  const evidenceInputs = useMemo(() => {
    let evidenceHistory: BrewLog[] = []
    let historyReadable = false
    try { const entries=readJournalForBackup().entries; if(entries) { evidenceHistory=liveCups(entries);historyReadable=true } } catch { /* do not infer missing history */ }
    try {
      const snapshot=readStoredExtractionSnapshot()
      return { history:evidenceHistory, historyReadable, snapshot, records:(snapshot.records ?? []).filter(record=>!snapshot.staged.has(record.id)), doseContext:repeatDoseContext(log,snapshot), measurementError:false }
    } catch { return {history:evidenceHistory,historyReadable,snapshot:undefined,records:[],doseContext:{kind:'none'} as RepeatDoseContext,measurementError:true} }
  },[history,log,measurementRevision])
  const doseContext = evidenceInputs.doseContext
  const doseMismatch = doseContext.kind !== 'none'
  const actualSource = evidenceInputs.history.filter(row=>row.id === log.id && row.createdAt === log.createdAt && row.startedAt === log.startedAt)
  const sourceChanged = evidenceInputs.historyReadable && (actualSource.length !== 1 || triedWitness(actualSource.map(migrateGrind)) !== observationWitness)
  useEffect(()=>{if(sourceChanged)setBodyStrengthPick(undefined)},[sourceChanged])
  async function commitObservation(clear = false) {
    if(!canWriteObservation || savedRaw === undefined || staleObservationDraft || sourceChanged ||
      observationSaving.current === observationWitness || (clear ? storedObservation?.kind !== 'saved' : !observationDirty || !hasObservationAnswers)) return
    // Recheck the full displayed cup at the action boundary. The sidecar API
    // separately verifies the live anchor, source/marker and exact raw report.
    try {
      const current = readJournalForBackup().entries
      const matches = current && liveCups(current).filter(row=>row.id === log.id && row.createdAt === log.createdAt && row.startedAt === log.startedAt)
      if(!matches || matches.length !== 1 || triedWitness(matches.map(migrateGrind)) !== observationWitness) throw new Error()
    } catch {
      setObservationMessage({witness:observationWitness,text:'Исходная чашка изменилась или удалена. Ответы не сохранены.'})
      setMeasurementRevision(previous=>previous+1)
      setObservationRevision(previous=>previous+1)
      return
    }
    const witness = observationWitness
    observationSaving.current = witness
    setSavingObservationWitness(witness)
    setObservationMessage(undefined)
    const result = await saveBrewObservation(log,savedRaw,clear ? null : observation)
    if(observationSaving.current === witness) observationSaving.current = undefined
    setSavingObservationWitness(previous=>previous === witness ? undefined : previous)
    if(currentObservationWitness.current !== witness) return
    setObservationRevision(previous=>previous+1)
    if(result.kind === 'saved' || result.kind === 'cleared') {
      setBodyStrengthPick(undefined)
      setObserved(undefined)
      if(clear) { setExperimentPick(undefined);setGuidedGrind('');setConfirmedSameGrinder(false) }
      setObservationMessage({witness,text:result.kind === 'cleared' ? 'Ответы очищены.' : 'Ответы сохранены.'})
    } else {
      setObservationMessage({witness,text:result.kind === 'unavailable' ? result.reason : 'Сохранение ответа не подтверждено.'})
    }
  }
  const observationStatus = staleObservationDraft ? 'Ответы изменились в другой вкладке. Несохранённые ответы не используются.'
    : observationMessage?.witness === observationWitness ? observationMessage.text
    : storedObservation?.kind === 'unavailable' ? storedObservation.reason
    : observationDirty ? 'Есть несохранённые ответы.'
    : storedObservation?.kind === 'saved' ? 'Ответы сохранены.'
    : storedObservation?.kind === 'cleared' ? 'Ответы очищены.' : 'Ответы пока не сохранены.'
  // Storage notifications may not have reached this tab when a visible
  // guided action is clicked. Re-read the same observation witness then,
  // rather than creating a trial from a superseded set of answers.
  function observationStillCurrent() {
    if(plan.method !== 'v60') return true
    const fresh = readBrewObservation(log)
    const raw = fresh.kind === 'unavailable' ? undefined : fresh.raw
    if(raw === savedRaw) return true
    setBodyStrengthPick(undefined)
    setObservationRevision(previous=>previous+1)
    setExperimentPick(undefined)
    setGuidedGrind('')
    setConfirmedSameGrinder(false)
    setObservationMessage({witness:observationWitness,text:'Ответы изменились. Проверь наблюдение перед пробой.'})
    return false
  }
  const selectedMeasurement = measurementPick?.witness === observationWitness ? measurementPick.id : undefined
  const evidence = useMemo(() => analyzeBrewEvidence(log,{history:evidenceInputs.history,extractionRecords:evidenceInputs.records,
    measurementRecordId:selectedMeasurement,observation}),
  [log,evidenceInputs,selectedMeasurement,observation])
  const pourCountMismatch = evidence.pourCountMismatch
  const timing = assessTasteTiming(log, plan, evidence.timer)
  const [switchDelayPick,setSwitchDelayPick] = useState<{witness:string;phase:SwitchDelayPhase}>()
  const switchDelayed = isSwitch && timing.kind === 'overrun'
  const switchPhase = switchDelayed && switchDelayPick?.witness === observationWitness ? switchDelayPick.phase : undefined
  const moccaUnconfirmed = unconfirmedMoccamasterDuration(log,plan,evidence)
  const moccaDelayed = plan.method==='moccamaster'&&timing.kind==='overrun'
  const moccaSlow = moccaDelayed&&flow==='slow'
  const [moccaDelayPick,setMoccaDelayPick] = useState<{witness:string;goal:TasteImprove;phase:MoccamasterDelayPhase}>()
  const moccaPhase = moccaSlow&&moccaDelayPick?.witness===observationWitness&&moccaDelayPick?.goal===effectiveImprove?moccaDelayPick?.phase:undefined
  const tasteAnswers: TasteAnswers = { liked, improve: effectiveImprove, clarify, flow }
  const slowSharpAcid=hasSlowSharpAcidity(plan,tasteAnswers)
  const fastBitterFlow=hasFastBitterFlow(plan,tasteAnswers)
  const bodyConflict=hasBodyStrengthConflict(plan,tasteAnswers)
  const bodyChoice=bodyConflict&&bodyStrengthPick?.witness===observationWitness&&bodyStrengthPick.goal===effectiveImprove&&bodyStrengthPick.raw===savedRaw&&sameObservation(bodyStrengthPick.answers,observation)?bodyStrengthPick.choice:undefined
  const bodySavedDisagreement=bodyConflict&&(analyzeBrewEvidence(log,{observation:savedAnswers}).pourCountMismatch||
    (savedAnswers.flow!==undefined&&savedAnswers.flow!=='normal')||
    (savedAnswers.finish!==undefined&&savedAnswers.finish!=='with-timer'))
  const bodyGate=assessBodyStrengthGate(plan,tasteAnswers,timing,bodyChoice,{
    planVerified:evidence.plan?.source==='recipe-snapshot',observationAvailable:storedObservation?.kind!=='unavailable'&&!staleObservationDraft,
    savedDisagreement:bodySavedDisagreement,methodTimingPriority:!!moccaUnconfirmed,
  })
  // Refusing a guided body action invalidates the ephemeral confirmation,
  // even if the same source/report bytes are later restored. Manual stays manual.
  const invalidateBodyOnReject=(refreshSource=false)=>{
    if(!bodyConflict)return
    setBodyStrengthPick(undefined)
    if(refreshSource)setMeasurementRevision(previous=>previous+1)
  }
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
  // A known stored report cannot be silently replaced or erased by a draft
  // during the dry comparison. Explicitly correct/clear the saved report first.
  const drySavedConflict=observationFields.some(field=>savedAnswers[field]!==undefined&&savedAnswers[field]!==observation[field])
  const rawReview = useMemo(() => {
    if(!guidedOpen||sourceChanged||!effectiveImprove)return undefined
    if(effectiveImprove!=='astringent')return comparableDoseReview(temperatureReview(log,evidenceInputs.history,effectiveImprove,observation),evidenceInputs.snapshot,log)
    const dry=dryTemperatureReview(log,evidenceInputs.history,observation,{read:key=>localStorage.getItem(key),grinder:()=>loadProfile().grinder,observation:readBrewObservation})
    if(dry?.kind==='confirm'&&(storedObservation?.kind==='unavailable'||staleObservationDraft||drySavedConflict||!dryComparisonMatches(dry.source,log,observation,dry.witness)))
      return unavailableDryReview
    return comparableDoseReview(dry,evidenceInputs.snapshot,log)
  },[guidedOpen,sourceChanged,effectiveImprove,log,evidenceInputs.history,observation,storedObservation?.kind,staleObservationDraft,drySavedConflict,evidenceInputs.snapshot])
  // A dry comparison already recognized for this exact cup and goal cannot
  // silently become a generic experiment when its link disappears. A new
  // current guided intent is neutral; an observed loss remains manual-only.
  const dryScope=guidedOpen&&effectiveImprove==='astringent'&&log.method==='v60'?JSON.stringify([log.id,log.createdAt,log.startedAt,effectiveImprove]):undefined
  const [recognizedDry,setRecognizedDry]=useState<string>()
  if(recognizedDry!==dryScope){
    if(dryScope&&rawReview)setRecognizedDry(dryScope)
    else if(recognizedDry!==undefined)setRecognizedDry(undefined)
  }
  // A known historical dry result also prevents a lost link on a fresh
  // reopen from turning back into generic advice. It is not current evidence.
  const strengthScope=guidedOpen&&effectiveImprove==='too-strong'&&log.method==='v60'?JSON.stringify([log.id,log.createdAt,log.startedAt,effectiveImprove]):undefined
  const strengthRead=useMemo(()=>({revision:[measurementRevision,observationRevision],value:strengthScope&&!sourceChanged&&storedObservation?.kind!=='unavailable'&&!staleObservationDraft&&!drySavedConflict
    ? comparableDoseReview(strengthDoseReview(log,evidenceInputs.history,observation),evidenceInputs.snapshot,log) : undefined}),
    [strengthScope,sourceChanged,storedObservation?.kind,staleObservationDraft,drySavedConflict,log,evidenceInputs.history,observation,measurementRevision,observationRevision,evidenceInputs.snapshot]).value
  const [recognizedStrength,setRecognizedStrength]=useState<string>()
  const [rejectedStrength,setRejectedStrength]=useState<string>()
  if(recognizedStrength!==strengthScope){
    if(strengthScope&&strengthRead)setRecognizedStrength(strengthScope)
    else if(recognizedStrength!==undefined)setRecognizedStrength(undefined)
  }
  if(rejectedStrength!==undefined&&rejectedStrength!==strengthScope)setRejectedStrength(undefined)
  const strengthReview=strengthScope&&(rejectedStrength===strengthScope||hasStrengthHistory)?unavailableDryReview:
    strengthRead??(strengthScope&&recognizedStrength===strengthScope?unavailableDryReview:undefined)
  // Legacy unknown actual water permits only a transient comparison.
  // A complete recorded profile enables explicit durable confirmation.
  const moccaStrengthScope=guidedOpen&&improve==='too-strong'&&log.method==='moccamaster'&&
    timing.kind==='ordinary'&&flow!=='timer-left-running'?JSON.stringify([log.id,log.createdAt,log.startedAt,improve]):undefined
  const moccaStrengthRead=useMemo(()=>moccaStrengthScope
    ? sourceChanged||!evidenceInputs.historyReadable?unavailableDryReview:comparableDoseReview(moccamasterStrengthReview(log,evidenceInputs.history),evidenceInputs.snapshot,log)
    : undefined,[moccaStrengthScope,sourceChanged,evidenceInputs.historyReadable,evidenceInputs.history,log,evidenceInputs.snapshot])
  const [recognizedMoccaStrength,setRecognizedMoccaStrength]=useState<string>()
  const [rejectedMoccaStrength,setRejectedMoccaStrength]=useState<string>()
  if(recognizedMoccaStrength!==moccaStrengthScope){
    if(moccaStrengthScope&&moccaStrengthRead)setRecognizedMoccaStrength(moccaStrengthScope)
    else if(recognizedMoccaStrength!==undefined)setRecognizedMoccaStrength(undefined)
  }
  if(rejectedMoccaStrength!==undefined&&rejectedMoccaStrength!==moccaStrengthScope)setRejectedMoccaStrength(undefined)
  const moccaReview=moccaStrengthScope&&(rejectedMoccaStrength===moccaStrengthScope||hasMoccaHistory)?unavailableDryReview:
    moccaStrengthRead??(moccaStrengthScope&&recognizedMoccaStrength===moccaStrengthScope?unavailableDryReview:undefined)
  // Switch V5 is a distinct goal scope; legacy unknown water stays transient.
  const switchStrengthScope=guidedOpen&&effectiveImprove==='too-strong'&&log.method==='hario-switch'&&
    timing.kind!=='overrun'&&flow!=='timer-left-running'?JSON.stringify([log.id,log.createdAt,log.startedAt,effectiveImprove]):undefined
  const switchStrengthRead=useMemo(()=>({revision:measurementRevision,value:switchStrengthScope
    ? sourceChanged||!evidenceInputs.historyReadable?unavailableDryReview:comparableDoseReview(switchStrengthReview(log,evidenceInputs.history),evidenceInputs.snapshot,log)
    : undefined}),[switchStrengthScope,sourceChanged,evidenceInputs.historyReadable,evidenceInputs.history,log,measurementRevision,evidenceInputs.snapshot]).value
  const [recognizedSwitchStrength,setRecognizedSwitchStrength]=useState<string>()
  const [rejectedSwitchStrength,setRejectedSwitchStrength]=useState<string>()
  if(switchStrengthScope&&switchStrengthRead&&recognizedSwitchStrength!==switchStrengthScope)
    setRecognizedSwitchStrength(switchStrengthScope)
  if(rejectedSwitchStrength!==undefined&&rejectedSwitchStrength!==switchStrengthScope)setRejectedSwitchStrength(undefined)
  const switchReview=switchStrengthScope&&(rejectedSwitchStrength===switchStrengthScope||hasSwitchHistory)?unavailableDryReview:
    switchStrengthRead??(switchStrengthScope&&recognizedSwitchStrength===switchStrengthScope?unavailableDryReview:undefined)
  const strengthReviewActive=!!strengthReview||!!moccaReview||!!switchReview
  const sweetnessScope=guidedOpen&&effectiveImprove==='low-sweetness'&&(log.method==='v60'||log.method==='moccamaster'||log.method==='hario-switch'&&timing.kind==='ordinary'&&(!flow||flow==='normal'))?JSON.stringify([log.id,log.createdAt,log.startedAt,effectiveImprove]):undefined
  const sweetnessRead=useMemo(()=>({revision:[measurementRevision,observationRevision],value:sweetnessScope&&!sourceChanged&&storedObservation?.kind!=='unavailable'&&!staleObservationDraft&&!drySavedConflict
    ? comparableDoseReview(log.method==='moccamaster'?(flow!==undefined&&flow!=='normal'?unavailableDryReview:moccamasterSweetnessDoseReview(log,evidenceInputs.history)):log.method==='hario-switch'?switchSweetnessReview(log,evidenceInputs.history):sweetnessTemperatureReview(log,evidenceInputs.history,observation),evidenceInputs.snapshot,log) : undefined}),
    [sweetnessScope,sourceChanged,storedObservation?.kind,staleObservationDraft,drySavedConflict,log,evidenceInputs.history,observation,flow,measurementRevision,observationRevision,evidenceInputs.snapshot]).value
  const [recognizedSweetness,setRecognizedSweetness]=useState<string>()
  const [rejectedSweetness,setRejectedSweetness]=useState<string>()
  if(recognizedSweetness!==sweetnessScope){
    if(sweetnessScope&&sweetnessRead)setRecognizedSweetness(sweetnessScope)
    else if(recognizedSweetness!==undefined)setRecognizedSweetness(undefined)
  }
  if(rejectedSweetness!==undefined&&rejectedSweetness!==sweetnessScope)setRejectedSweetness(undefined)
  const sweetnessReview=sweetnessScope&&(rejectedSweetness===sweetnessScope||hasSweetnessHistory||hasSwitchSweetnessHistory||hasMoccaSweetnessHistory)?unavailableDryReview:
    sweetnessRead??(sweetnessScope&&recognizedSweetness===sweetnessScope?unavailableDryReview:undefined)
  const sweetnessReviewActive=!!sweetnessReview
  const review=sweetnessReview??strengthReview??moccaReview??switchReview??rawReview??(dryScope&&(recognizedDry===dryScope||historicalDryOutcome)?unavailableDryReview:undefined)
  const dryReviewActive=effectiveImprove==='astringent'&&!!review
  const experiment = !sweetnessReviewActive && !strengthReviewActive && !dryReviewActive && !slowSharpAcid && !fastBitterFlow && !pourCountMismatch && experimentPick?.witness === observationWitness ? experimentPick : undefined
  // A linked result cannot supersede the current cup's unresolved timing.
  // In this narrow outcome path repeat the child plan, not the older plan.
  const reviewTimingPriority = !!review && (timing.kind !== 'ordinary' || flow === 'timer-left-running')
  const currentOutcomeWitness=useRef<string|undefined>(undefined)
  currentOutcomeWitness.current=!doseMismatch&&effectiveImprove==='bitter'&&!pourCountMismatch&&!reviewTimingPriority&&review?.kind==='confirm'&&storedObservation?.kind!=='unavailable'&&!staleObservationDraft?review.witness:undefined
  const currentStrengthWitness=useRef<string|undefined>(undefined)
  currentStrengthWitness.current=!doseMismatch&&strengthScope&&!pourCountMismatch&&!reviewTimingPriority&&strengthReview?.kind==='confirm'&&
    storedObservation?.kind!=='unavailable'&&!staleObservationDraft&&!drySavedConflict?strengthReview.witness:undefined
  const currentMoccaWitness=useRef<string|undefined>(undefined)
  currentMoccaWitness.current=!doseMismatch&&moccaStrengthScope&&!sourceChanged&&!reviewTimingPriority&&moccaReview?.kind==='confirm'&&moccaReview.actualWaterRecorded?moccaReview.witness:undefined
  const currentSwitchWitness=useRef<string|undefined>(undefined)
  currentSwitchWitness.current=!doseMismatch&&switchStrengthScope&&!sourceChanged&&!reviewTimingPriority&&switchReview?.kind==='confirm'&&switchReview.durableWaterRecorded&&switchReview.exactSettingRecorded?switchReview.witness:undefined
  const durableSweetness=log.method==='v60'&&sweetnessReview?.kind==='confirm'&&!!exactSweetnessPlan(sweetnessReview.source)&&!!exactSweetnessPlan(log)
  const currentSweetnessWitness=useRef<string|undefined>(undefined)
  currentSweetnessWitness.current=!doseMismatch&&sweetnessScope&&!sourceChanged&&!pourCountMismatch&&!reviewTimingPriority&&durableSweetness&&sweetnessReview?.kind==='confirm'?sweetnessReview.witness:undefined
  const currentDryWitness=useRef<string|undefined>(undefined)
  currentDryWitness.current=!doseMismatch&&effectiveImprove==='astringent'&&!pourCountMismatch&&!reviewTimingPriority&&review?.kind==='confirm'&&storedObservation?.kind!=='unavailable'&&!staleObservationDraft&&!drySavedConflict?review.witness:undefined
  // New independently logged repeat only. A remembered result never restores
  // the old confirmation or automatically chooses a temperature.
  const memoryRead = useMemo<{revision:number;goalIntent:typeof improve;value:TemperatureMemory}>(()=>{
    const value=(!guidedOpen||sourceChanged||review||pourCountMismatch||(timing.kind!=='ordinary'&&effectiveImprove!=='astringent'))?{kind:'none'} as const:readTemperatureMemory(log,effectiveImprove,observation)
    return {revision:measurementRevision,goalIntent:improve,value:value.kind!=='none'&&(storedObservation?.kind==='unavailable'||staleObservationDraft)?{kind:'blocked'}:value}
  },
    [guidedOpen,sourceChanged,review,pourCountMismatch,timing.kind,storedObservation,staleObservationDraft,log,effectiveImprove,improve,observation,measurementRevision]).value
  // A memory we already surfaced for this exact cup and goal cannot silently
  // turn back into a generic numerical suggestion when its link/record is
  // lost. A fresh route or explicitly changed goal starts a neutral read.
  const memoryScope=guidedOpen&&(effectiveImprove==='bitter'||effectiveImprove==='astringent'||effectiveImprove==='too-strong'||effectiveImprove==='low-sweetness')&&(log.method==='v60'||(log.method==='moccamaster'||log.method==='hario-switch')&&effectiveImprove==='too-strong'||(log.method==='hario-switch'||log.method==='moccamaster')&&effectiveImprove==='low-sweetness')?JSON.stringify([log.id,log.createdAt,log.startedAt,effectiveImprove]):undefined
  const [recognizedMemory,setRecognizedMemory]=useState<string>()
  if(recognizedMemory!==memoryScope){
    if(memoryRead.kind!=='none'&&memoryScope)setRecognizedMemory(memoryScope)
    else if(recognizedMemory!==undefined)setRecognizedMemory(undefined)
  }
  const memory:TemperatureMemory=memoryRead.kind==='none'&&memoryScope&&recognizedMemory===memoryScope&&!sourceChanged&&!review&&!pourCountMismatch&&(timing.kind==='ordinary'||effectiveImprove==='astringent')
    ? {kind:'blocked'} : memoryRead
  const manualPendingOnly=pourCountMismatch||memory.kind!=='none'||!!moccaUnconfirmed||moccaDelayed||bodyConflict||slowSharpAcid||fastBitterFlow||dryReviewActive||strengthReviewActive||sweetnessReviewActive
  type Candidate=Extract<TemperatureMemory,{kind:'candidate'}>
  const memoryCandidate = memory.kind==='candidate'?memory:undefined
  const [memoryVerified,setMemoryVerified] = useState<{candidate:Candidate;eligible:boolean}>()
  const [memoryConfirmed,setMemoryConfirmed] = useState<Candidate>()
  const [memoryBusy,setMemoryBusy] = useState(false)
  const memoryPending=useRef(false)
  const memoryCurrent=useRef<Candidate|undefined>(undefined)
  const memoryReady=memoryCandidate&&memoryVerified?.candidate===memoryCandidate&&memoryVerified.eligible?memoryCandidate:undefined
  const memoryDry=memoryReady?.record.version===2
  const memoryMocca=memoryReady?.record.version===4
  const memorySwitch=memoryReady?.record.version===5
  const memorySweetness=memoryReady?.record.version===6
  const memoryStrength=memoryReady?.record.version===3||memoryMocca||memorySwitch
  const memoryNeutral=!!memoryReady&&((memoryDry||memoryStrength)&&(memoryReady.record.result==='same'||memoryReady.record.result==='unknown')||memorySweetness&&memoryReady.record.result!=='better')
  memoryCurrent.current=memoryReady
  useEffect(()=>()=>{memoryCurrent.current=undefined},[])
  useEffect(()=>{
    if(!memoryCandidate)return
    let cancelled=false
    void (async()=>{
      let eligible=false
      try{eligible=await verifyTemperatureMemory(memoryCandidate,crypto.subtle)&&
        temperatureMemoryStillCurrent(memoryCandidate,log,effectiveImprove,observation,captureTemperatureMemory(localStorage))}catch{/* No decision from unverified storage. */}
      if(!cancelled)setMemoryVerified({candidate:memoryCandidate,eligible})
    })()
    return ()=>{cancelled=true}
  },[memoryCandidate,log,effectiveImprove,observation])
  const tasteProposal = guidedOpen && !sourceChanged && (!strengthReviewActive||!!switchReview&&reviewTimingPriority) && !sweetnessReviewActive && memory.kind==='none'
    ? reviewTimingPriority
      ? { kind: 'none' as const, title: 'Сначала повтори исходный план', repeatTiming: true,
          reason: 'Выполнение текущей чашки не подтверждено как сопоставимое. Повтори её план без изменения температуры и других параметров; фактическую воду выбери заново.' }
      : pourCountMismatch && effectiveImprove
        ? { kind: 'none' as const, title: 'Сначала повтори исходный план', repeatTiming: true,
            reason: 'Фактическое число вливаний отличается от плана. Не знаю, почему. Повтори план без изменения дозы, объёма воды, температуры и помола; фактическую воду выбери заново.' }
        : !review ? bodyGate?.kind==='ask'||bodyGate?.kind==='wait' ? undefined
          : bodyGate?.kind==='control' ? {kind:'none' as const,title:'Сначала повтори исходный план',repeatTiming:true,reason:bodyGate.reason}
          : proposeSwitchTimingRepeat(plan,timing,effectiveImprove,switchPhase) ?? proposeMoccamasterTimingRepeat(plan,timing,effectiveImprove,flow,moccaPhase,moccaUnconfirmed) ?? proposeTasteTrial(plan, tasteAnswers, grinder, timing) : undefined
    : undefined
  const source = trialSource(log, history)
  const waterComparisonSource=guidedOpen&&!sourceChanged&&evidenceInputs.historyReadable&&log.method==='v60'&&effectiveImprove==='low-sweetness'
    ?trialSource(log,evidenceInputs.history):undefined
  // Only explain known missing fields on a linked temperature trial.
  // This is not a new equivalence rule nor a retroactive edit to either cup.
  const waterTdsGap=waterComparisonSource?.method==='v60'&&waterComparisonSource.tempC+1===log.tempC&&review?.kind!=='confirm'
    ? [hasV60SweetnessWaterSelection(waterComparisonSource)&&missingRecordedVolumeTds(waterComparisonSource.waterSnapshot),hasV60SweetnessWaterSelection(log)&&missingRecordedVolumeTds(log.waterSnapshot)] : undefined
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
      : f === 'pourSteps' ? pourTrialDirection(plan,repeatPlanFromLog(r)) === v
      : f === 'grind' ? sameSettingOnProfile(r.grind?.setting ?? '', String(v), r.grind?.grinder, plan.grind?.grinder)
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
    const pourDirection=pourTrialDirection(plan,repeatPlanFromLog(recipe))
    if (pourDirection) return pourDirection === 'more' ? 'больше вливаний' : 'меньше вливаний'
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
    setBodyStrengthPick(undefined)
    onDecisionChange?.()
    setError('')
  }

  function currentDoseIsComparable() {
    if (!guidedFirst) return true
    try { return repeatDoseContext(log, readStoredExtractionSnapshot()).kind === 'none' }
    catch { return false }
  }
  function currentDoseSupportsTrial() {
    if (currentDoseIsComparable()) return true
    setMeasurementRevision(previous=>previous+1)
    setError('Проверь фактическую дозу перед новой пробой. Рецепт не создан.')
    return false
  }

  function pairDoseIsComparable(source:BrewLog) {
    try { return planDosesComparable(readStoredExtractionSnapshot(),source,log) }
    catch { return false }
  }
  function pairDoseSupportsReview(source:BrewLog|undefined) {
    if(source&&pairDoseIsComparable(source))return true
    setMeasurementRevision(previous=>previous+1)
    setError('Сравнение изменилось. Проверь фактическую дозу обеих чашек. Результат не записан.')
    return false
  }

  // `seen` lists the earlier cups Enso showed next to its proposal; the manual editor has no override.
  function startTrial(override?: { field: TrialField; value: typeof value; seen: string }) {
    if (preflight()) {if(override)invalidateBodyOnReject();return}
    if (sourceChanged) {if(override)invalidateBodyOnReject(true);setError(staleTrialError);return}
    if (!currentDoseSupportsTrial()) return
    if (override && (pourCountMismatch || !observationStillCurrent() || (bodyConflict&&bodyGate?.kind!=='allow'))) return
    // A guided action displayed before a linked comparison was recognized
    // cannot create a new numerical trial from a changed/opaque link.
    if(override&&moccaStrengthScope){
      try{
        const entries=readJournalForBackup().entries
        if(!entries||moccamasterStrengthReview(log,liveCups(entries)))throw Error()
      }catch{
        setMeasurementRevision(previous=>previous+1)
        setError('Проверь сопоставимость чашек перед новой пробой.')
        return
      }
    }
    if(override&&switchStrengthScope){
      try{
        const entries=readJournalForBackup().entries
        if(!entries||recognizedSwitchStrength===switchStrengthScope||switchStrengthReview(log,liveCups(entries)))throw Error()
      }catch{
        setMeasurementRevision(previous=>previous+1)
        setError('Проверь сопоставимость чашек перед новой пробой.')
        return
      }
    }
    const trialField = override?.field ?? field
    const trialValue = override?.value ?? value
    if (!trialField || duplicateFor(trialField, trialValue)) return
    if (trialField === 'pourSteps' && (!override || evidence.plan?.source !== 'recipe-snapshot')) {
      setError('Исходные шаги не подтверждены. Проба не создана.'); return
    }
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
      if(override)invalidateBodyOnReject(true)
      setError(staleTrialError)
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
        invalidateBodyOnReject(true)
        setError('Не удалось перечитать журнал. Проба не создана.')
        return
      }
      const freshSource = fresh.filter(cup => cup.id === log.id && cup.createdAt === log.createdAt)
      if (freshSource.length !== 1 || !canRepeatStoredPlan(log) || triedWitness(freshSource.map(migrateGrind)) !== triedWitness([log])) {
        invalidateBodyOnReject(true)
        setError('Исходная чашка изменилась. Обновите журнал перед новой пробой.')
        return
      }
      if (trialField === 'pourSteps' && analyzeBrewEvidence(freshSource[0]).plan?.source !== 'recipe-snapshot') {
        setError('Исходные шаги изменились. Проба не создана.'); return
      }
      freshJournal = fresh
      if (triedWitness(triedCups(recipe, freshSource[0], fresh)) !== override.seen) {
        invalidateBodyOnReject(true)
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
      // Study can bypass the usual session draft. Keep the source intent
      // for a veto only, never as proof of the previous goal.
      if(saved&&isSwitch&&trialField==='grind'&&effectiveImprove){
        try{sessionStorage.setItem(tasteKey,JSON.stringify({liked,improve:effectiveImprove,clarify,grindDraft:guidedGrind}))}
        catch{/* Missing intent requires explicit confirmation. */}
      }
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
  const toggleLiked = (value: string) => {
    setBodyStrengthPick(undefined)
    if(value==='strength'&&effectiveImprove==='too-weak'&&plan.method==='v60')setExperimentPick(undefined)
    setLiked(items => items.includes(value) ? items.filter(item => item !== value) : [...items, value])
  }
  const pickImprove = (value: TasteImprove) => {
    if (guidedFirst) focusGoal.current = true
    setImprove(improve === value ? undefined : value)
    setBodyStrengthPick(undefined)
    setMoccaDelayPick(undefined)
    setExperimentPick(undefined)
    setClarify(undefined)
    setGuidedGrind('')
    setConfirmedSameGrinder(false)
    setError('')
  }

  const startNewBaseCup = () => {
    if (preflight()) return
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
          const next = event.target.value as Exclude<TrialField, 'doseOnlyG' | 'pourSteps'>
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

  function resumeExact(id: string, guided = false) {
    if(preflight()){if(guided)invalidateBodyOnReject();return}
    if (guided && !currentDoseSupportsTrial()) return
    if (guided && (pourCountMismatch || !observationStillCurrent() || (bodyConflict&&bodyGate?.kind!=='allow'))) return
    const current = readDecision(log)
    if (!mayResume(current)) {
      setDecision(current)
      setError(current === 'Не повторять'
        ? 'Для этой чашки выбрано «Не повторять». Проба не открыта.'
        : 'Не удалось подтвердить текущий выбор. Обновите журнал перед продолжением.')
      return
    }
    // Storage events are asynchronous (and absent in the writing tab). The
    // original cup's full retained witness must still match at the click.
    try {
      const entries = readJournalForBackup().entries
      const matches = entries && liveCups(entries).filter(row => row.id === log.id && row.createdAt === log.createdAt && row.startedAt === log.startedAt)
      if (!matches || matches.length !== 1 || !canRepeatStoredPlan(log) || triedWitness(matches.map(migrateGrind)) !== observationWitness) {
        if(guided)invalidateBodyOnReject(true)
        setError('Исходная чашка изменилась. Обнови журнал перед продолжением.')
        return
      }
    } catch { if(guided)invalidateBodyOnReject(true);setError('Журнал недоступен. Проба не открыта.'); return }
    if (!resumeTrial?.open(id)) setError('Проба изменилась или уже заварена. Обновите журнал.')
  }
  const answerChange = (yes: boolean) => {
    setWantsChange(yes)
    setBodyStrengthPick(undefined)
    setSwitchDelayPick(undefined)
    setMoccaDelayPick(undefined)
    setExperimentPick(undefined)
    setError('')
    if (yes && guidedFirst && improveFromTaste(recordedTaste)) focusGoal.current = true
    if (yes && decision !== 'Доработать') {
      setImprove(undefined)
      setClarify(undefined)
      setGuidedGrind('')
      setConfirmedSameGrinder(false)
      setObserved(undefined)
      setExperimentPick(undefined)
    }
  }

  function validateDryComparison(confirmation:string):boolean {
    if(!pairDoseSupportsReview(review?.kind==='confirm'?review.source:undefined))return false
    if(effectiveImprove==='astringent'&&review?.kind==='confirm'&&review.witness===confirmation&&!pourCountMismatch&&!reviewTimingPriority&&
       storedObservation?.kind!=='unavailable'&&!staleObservationDraft&&!drySavedConflict&&!preflight()&&observationStillCurrent()&&
       dryComparisonMatches(review.source,log,observation,confirmation)){
      setError('');return true
    }
    setMeasurementRevision(previous=>previous+1)
    setError('Сравнение изменилось. Проверь условия заново. Результат не записан.')
    return false
  }

  function validateMoccaStrengthComparison(confirmation:string):boolean {
    if(!pairDoseSupportsReview(moccaReview?.kind==='confirm'?moccaReview.source:undefined))return false
    if(moccaStrengthScope&&moccaReview?.kind==='confirm'&&moccaReview.witness===confirmation&&!preflight()){
      try{
        const entries=readJournalForBackup().entries
        const fresh=entries&&moccamasterStrengthReview(log,liveCups(entries))
        if(fresh?.kind==='confirm'&&fresh.witness===confirmation){setError('');return true}
      }catch{/* No decision from unavailable or changed inputs. */}
    }
    setRejectedMoccaStrength(moccaStrengthScope)
    setMeasurementRevision(previous=>previous+1)
    setError('Сравнение изменилось. Проверь условия заново. Результат не записан.')
    return false
  }

  function validateSwitchStrengthComparison(confirmation:string):boolean {
    if(!pairDoseSupportsReview(switchReview?.kind==='confirm'?switchReview.source:undefined))return false
    if(switchStrengthScope&&switchReview?.kind==='confirm'&&switchReview.witness===confirmation&&!preflight()){
      try{
        const entries=readJournalForBackup().entries
        const fresh=entries&&switchStrengthReview(log,liveCups(entries))
        if(fresh?.kind==='confirm'&&fresh.witness===confirmation){setError('');return true}
      }catch{/* No decision from unavailable or changed inputs. */}
    }
    setRejectedSwitchStrength(switchStrengthScope)
    setMeasurementRevision(previous=>previous+1)
    setError('Сравнение изменилось. Проверь условия заново. Результат не записан.')
    return false
  }

  async function recordMoccaStrengthReviewedOutcome(result:TemperatureOutcome['result'],confirmation:string,stillSelected:()=>boolean):Promise<DrySaveUIStatus>{
    if(moccaReview?.kind!=='confirm'||!moccaReview.actualWaterRecorded||currentMoccaWitness.current!==confirmation||!stillSelected()||!validateMoccaStrengthComparison(confirmation))return 'stale'
    const status=await saveMoccaStrengthOutcome({pair:{source:outcomeAnchor(moccaReview.source),child:outcomeAnchor(log),method:'moccamaster',axis:'doseG',goal:'too-strong'},
      attestation:{sourceGoalConfirmed:true,samePreparationConfirmed:true},result,confirmation,
      stillCurrent:()=>stillSelected()&&pairDoseIsComparable(moccaReview.source)&&currentMoccaWitness.current===confirmation})
    if(status==='saved'){setError('');setOutcomeRevision(old=>old+1);return 'saved'}
    if(status==='conflict'){setError('Для этой пары уже сохранён другой результат. Не меняю его.');return 'conflict'}
    if(status==='uncertain'){setError('Не удалось подтвердить запись результата. Проверь сохранённую историю.');return 'uncertain'}
    setRejectedMoccaStrength(moccaStrengthScope);setMeasurementRevision(old=>old+1)
    setError('Сравнение изменилось или результат не сохранён. Проверь условия заново.')
    return 'stale'
  }

  async function recordSwitchStrengthReviewedOutcome(result:TemperatureOutcome['result'],confirmation:string,stillSelected:()=>boolean):Promise<DrySaveUIStatus>{
    if(switchReview?.kind!=='confirm'||!switchReview.durableWaterRecorded||!switchReview.exactSettingRecorded||currentSwitchWitness.current!==confirmation||!stillSelected()||!validateSwitchStrengthComparison(confirmation))return 'stale'
    const status=await saveSwitchStrengthOutcome({pair:{source:outcomeAnchor(switchReview.source),child:outcomeAnchor(log),method:'hario-switch',axis:'doseOnlyG',goal:'too-strong'},
      attestation:{sourceGoalConfirmed:true,samePreparationConfirmed:true},result,confirmation,
      stillCurrent:()=>stillSelected()&&pairDoseIsComparable(switchReview.source)&&currentSwitchWitness.current===confirmation})
    if(status==='saved'){setError('');setOutcomeRevision(old=>old+1);return 'saved'}
    if(status==='conflict'){setError('Для этой пары уже сохранён другой результат. Не меняю его.');return 'conflict'}
    if(status==='uncertain'){setError('Не удалось подтвердить запись результата. Проверь сохранённую историю.');return 'uncertain'}
    setRejectedSwitchStrength(switchStrengthScope);setMeasurementRevision(old=>old+1)
    setError('Сравнение изменилось или результат не сохранён. Проверь условия заново.')
    return 'stale'
  }

  function validateStrengthComparison(confirmation:string):boolean {
    if(!pairDoseSupportsReview(strengthReview?.kind==='confirm'?strengthReview.source:undefined))return false
    if(strengthScope&&strengthReview?.kind==='confirm'&&strengthReview.witness===confirmation&&!pourCountMismatch&&!reviewTimingPriority&&
       storedObservation?.kind!=='unavailable'&&!staleObservationDraft&&!drySavedConflict&&!preflight()&&observationStillCurrent()){
      try {
        if(observation.flow!=='normal'||(observation.finish!==undefined&&observation.finish!=='with-timer'))throw Error()
        const fresh=freshStrengthOutcome({source:outcomeAnchor(strengthReview.source),child:outcomeAnchor(log),axis:'doseG',goal:'too-strong'},
          {flow:'normal',finish:observation.finish??null,pourCount:observation.pourCount??null,pouringDurationS:observation.pouringDurationS??null},
          captureOutcomeSnapshot(localStorage))
        if(fresh?.confirmation===confirmation){setError('');return true}
      }catch{/* No decision from unavailable or changed inputs. */}
    }
    setRejectedStrength(strengthScope)
    setMeasurementRevision(previous=>previous+1)
    setError('Сравнение изменилось. Проверь условия заново. Результат не записан.')
    return false
  }

  async function recordStrengthReviewedOutcome(result:TemperatureOutcome['result'],confirmation:string,stillSelected:()=>boolean):Promise<DrySaveUIStatus>{
    if(strengthReview?.kind!=='confirm'||currentStrengthWitness.current!==confirmation||!stillSelected()||observation.flow!=='normal'||
       (observation.finish!==undefined&&observation.finish!=='with-timer')){setError('Сравнение изменилось. Результат не записан.');return 'stale'}
    if(!validateStrengthComparison(confirmation))return 'stale'
    const status=await saveStrengthOutcome({pair:{source:outcomeAnchor(strengthReview.source),child:outcomeAnchor(log),axis:'doseG',goal:'too-strong'},
      answers:{flow:'normal',finish:observation.finish??null,pourCount:observation.pourCount??null,pouringDurationS:observation.pouringDurationS??null},result,confirmation,
      stillCurrent:()=>stillSelected()&&pairDoseIsComparable(strengthReview.source)&&currentStrengthWitness.current===confirmation})
    if(status==='saved'){setError('');setOutcomeRevision(old=>old+1);return 'saved'}
    if(status==='conflict'){setError('Для этой пары уже сохранён другой результат. Не меняю его.');return 'conflict'}
    if(status==='uncertain'){setError('Не удалось подтвердить запись результата. Проверь сохранённую историю.');return 'uncertain'}
    setRejectedStrength(strengthScope);setMeasurementRevision(old=>old+1)
    setError('Сравнение изменилось или результат не сохранён. Проверь условия заново.')
    return 'stale'
  }

  function validateSweetnessComparison(confirmation:string):boolean {
    if(!pairDoseSupportsReview(sweetnessReview?.kind==='confirm'?sweetnessReview.source:undefined))return false
    if(sweetnessScope&&sweetnessReview?.kind==='confirm'&&sweetnessReview.witness===confirmation&&!pourCountMismatch&&!reviewTimingPriority&&
       storedObservation?.kind!=='unavailable'&&!staleObservationDraft&&!drySavedConflict&&!preflight()&&observationStillCurrent()){
      try {
        const entries=readJournalForBackup().entries
        const rows=entries&&liveCups(entries)
        const fresh=rows&&(log.method==='moccamaster'?(flow!==undefined&&flow!=='normal'?undefined:moccamasterSweetnessDoseReview(log,rows)):log.method==='hario-switch'?switchSweetnessReview(log,rows):sweetnessTemperatureReview(log,rows,observation))
        if(fresh?.kind==='confirm'&&fresh.witness===confirmation){setError('');return true}
      }catch{/* No decision from unavailable or changed inputs. */}
    }
    setRejectedSweetness(sweetnessScope)
    setMeasurementRevision(previous=>previous+1)
    setError('Сравнение изменилось. Проверь условия заново. Результат не записан.')
    return false
  }

  async function recordSweetnessReviewedOutcome(result:TemperatureOutcome['result'],confirmation:string,stillSelected:()=>boolean):Promise<DrySaveUIStatus>{
    if(sweetnessReview?.kind!=='confirm'||!durableSweetness||currentSweetnessWitness.current!==confirmation||!stillSelected()||observation.flow!=='normal'||(observation.finish&&observation.finish!=='with-timer')||!validateSweetnessComparison(confirmation))return 'stale'
    const status=await saveSweetnessOutcome({pair:{source:outcomeAnchor(sweetnessReview.source),child:outcomeAnchor(log),method:'v60',axis:'tempC',goal:'low-sweetness'},
      answers:{sourceGoalConfirmed:true,samePreparationConfirmed:true,flow:'normal',finish:observation.finish??null,pourCount:observation.pourCount??null,pouringDurationS:observation.pouringDurationS??null},result,confirmation,
      stillCurrent:()=>stillSelected()&&pairDoseIsComparable(sweetnessReview.source)&&currentSweetnessWitness.current===confirmation})
    if(status==='saved'){setError('');setOutcomeRevision(old=>old+1);return 'saved'}
    if(status==='conflict'){setError('Для этой пары уже сохранён другой результат. Не меняю его.');return 'conflict'}
    if(status==='uncertain'){setError('Не удалось подтвердить запись результата. Проверь сохранённую историю.');return 'uncertain'}
    setRejectedSweetness(sweetnessScope);setMeasurementRevision(old=>old+1)
    setError('Сравнение изменилось или результат не сохранён. Проверь условия заново.')
    return 'stale'
  }

  async function recordDryReviewedOutcome(result:DryTemperatureOutcome['result'],confirmation:string,stillSelected:()=>boolean):Promise<DrySaveUIStatus>{
    if(review?.kind!=='confirm'||currentDryWitness.current!==confirmation||!stillSelected()||observation.flow!=='normal'||(observation.finish!==undefined&&observation.finish!=='with-timer')){setError('Сравнение изменилось. Результат не записан.');return 'stale'}
    if(!validateDryComparison(confirmation))return 'stale'
    const status=await saveDryTemperatureOutcome({pair:{source:outcomeAnchor(review.source),child:outcomeAnchor(log),goal:'astringent'},
      answers:{flow:'normal',finish:observation.finish??null,pourCount:observation.pourCount??null,pouringDurationS:observation.pouringDurationS??null},result,confirmation,
      stillCurrent:()=>stillSelected()&&pairDoseIsComparable(review.source)&&currentDryWitness.current===confirmation})
    if(status==='saved'){setError('');setOutcomeRevision(old=>old+1);return 'saved'}
    if(status==='conflict'){setError('Для этой пары уже сохранён другой результат. Не меняю его.');return 'conflict'}
    if(status==='uncertain'){setError('Не удалось подтвердить запись результата. Проверь сохранённую историю.');return 'uncertain'}
    setMeasurementRevision(old=>old+1)
    setError('Сравнение изменилось или результат не сохранён. Проверь условия заново.')
    return 'stale'
  }

  async function recordReviewedOutcome(result:TemperatureOutcome['result'], confirmation:string, stillSelected:()=>boolean){
    if(!pairDoseSupportsReview(review?.kind==='confirm'?review.source:undefined))return false
    if(review?.kind!=='confirm'||effectiveImprove!=='bitter'||observation.flow!=='normal'||(observation.finish&&observation.finish!=='with-timer')||
       preflight()||!observationStillCurrent()||currentOutcomeWitness.current!==confirmation){
      setError('Сравнение изменилось. Результат не сохранён.');return false
    }
    const saved=await saveTemperatureOutcome({pair:{source:outcomeAnchor(review.source),child:outcomeAnchor(log),goal:'bitter'},
      answers:{flow:'normal',finish:observation.finish??null,pourCount:observation.pourCount??null,pouringDurationS:observation.pouringDurationS??null},result,confirmation,
      stillCurrent:()=>stillSelected()&&pairDoseIsComparable(review.source)&&currentOutcomeWitness.current===confirmation})
    if(saved!=='saved'){
      setError(saved==='uncertain'?'Не удалось подтвердить запись результата. Проверь сохранённую историю.':'Сравнение изменилось или результат не сохранён.');return false
    }
    setError('');setOutcomeRevision(old=>old+1);return true
  }

  function repeatReviewedPlan(result: 'better' | 'worse', confirmation: string) {
    if(!pairDoseSupportsReview(review?.kind==='confirm'?review.source:undefined))return
    if (pourCountMismatch || review?.kind !== 'confirm' || confirmation !== review.witness || !effectiveImprove || preflight() ||
        storedObservation?.kind === 'unavailable' || staleObservationDraft || !observationStillCurrent()) return
    let target: BrewLog
    try {
      const entries = readJournalForBackup().entries
      const rows = entries && liveCups(entries)
      const current = rows?.filter(row => row.id === log.id)
      if (!rows || current?.length !== 1 || current[0].createdAt !== log.createdAt || current[0].startedAt !== log.startedAt ||
          triedWitness(current.map(migrateGrind)) !== triedWitness([log])) throw new Error()
      const fresh = temperatureReview(migrateGrind(current[0]), rows, effectiveImprove, observation, confirmation)
      if (fresh?.kind !== 'compare' || fresh.witness !== review.witness ||
          !canRepeatStoredPlan(fresh.source) || !canRepeatStoredPlan(current[0])) throw new Error()
      target = result === 'worse' ? fresh.source : current[0]
    } catch {
      setMeasurementRevision(previous => previous + 1)
      setError('Сравнение изменилось. Обнови журнал перед повтором.')
      return
    }
    onSave(target)
  }

  async function actOnTemperatureMemory(apply:boolean){
    const candidate=memoryReady
    if(!candidate||((candidate.record.version===7||candidate.record.version===8)&&(candidate.record.result!=='better'||candidate.record.aroma!=='preserved'))||(candidate.record.version===6&&candidate.record.result!=='better')||(candidate.record.result!=='better'&&candidate.record.result!=='worse')||memoryPending.current||(apply&&memoryConfirmed!==candidate))return
    if(preflight()||!observationStillCurrent()||!currentDoseSupportsTrial())return
    memoryPending.current=true;setMemoryBusy(true)
    let attempted=false
    try{
      const accepted=await withJournalMutation(()=>{
        if(memoryCurrent.current!==candidate||!temperatureMemoryStillCurrent(candidate,log,effectiveImprove,observation,captureTemperatureMemory(localStorage)))return false
        if(apply){
          attempted=true
          // Existing synchronous recipe writer rechecks N, profile, plan,
          // duplicate and recipe list; this gate also rechecks old S/C.
          if(candidate.record.version===7)startTrial({field:'grind',value:candidate.child.grind!.setting!,seen:candidate.seen})
          else if(candidate.record.version===8)startTrial({field:'doseG',value:candidate.child.doseG,seen:candidate.seen})
          else if(candidate.record.result==='better')startTrial({field:candidate.record.version===5?'doseOnlyG':(candidate.record.version===3||candidate.record.version===4)?'doseG':'tempC',value:(candidate.record.version===3||candidate.record.version===4||candidate.record.version===5)?candidate.child.doseG:candidate.child.tempC,seen:candidate.seen})
          else repeatTimingPlan()
        }
        return true
      })
      if(!accepted){
        setMemoryConfirmed(undefined);setError('Сравнение изменилось. Проверь записи перед новой пробой.');setMeasurementRevision(old=>old+1)
      }else if(!apply&&memoryCurrent.current===candidate){setMemoryConfirmed(candidate);setError('')}
    }catch{setMemoryConfirmed(undefined);setError(attempted?'Не удалось подтвердить действие. Проверь журнал и рецепты.':'Сравнение недоступно. Проверь записи перед новой пробой.')}
    finally{memoryPending.current=false;setMemoryBusy(false)}
  }

  function beginDoseControl() {
    try {
      const fresh = repeatDoseContext(log, readStoredExtractionSnapshot())
      if (doseContext.kind === 'none' || fresh.kind === 'none' || fresh.witness !== doseContext.witness) throw Error()
    } catch {
      setMeasurementRevision(previous=>previous+1)
      setError('Замеры дозы изменились. Проверь чашку перед повтором.')
      return
    }
    repeatTimingPlan()
  }
  function repeatTimingPlan() {
    if(preflight()){invalidateBodyOnReject();return}
    if (!observationStillCurrent()) return
    if (!mayMakeTrial(readDecision(log))) { setError('Проверь текущую отметку чашки. Повтор не создан.'); return }
    try {
      const entries=readJournalForBackup().entries
      const matches=entries && liveCups(entries).filter(row=>row.id === log.id && row.createdAt === log.createdAt && row.startedAt === log.startedAt)
      if (!matches || matches.length !== 1 || !canRepeatStoredPlan(log) || triedWitness(matches.map(migrateGrind)) !== triedWitness([log])) {
        invalidateBodyOnReject(true)
        setError('Исходная чашка изменилась. Обнови журнал перед повтором.'); return
      }
    } catch { invalidateBodyOnReject(true);setError('Журнал недоступен. Повтор не создан.'); return }
    onSave()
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
      const fresh = proposeTasteTrial(plan, tasteAnswers, loadProfile().grinder, timing)
      if (fresh.kind !== 'trial' || fresh.field !== trialProposal.field || fresh.value !== trialProposal.value) {
        invalidateBodyOnReject()
        setError('Предложение изменилось. Выберите цель заново.')
        return
      }
      startTrial({ field: fresh.field, value: fresh.value, seen: triedWitness(tried) })
    }
    : undefined

  const selectedGoal = guidedFirst && guidedOpen ? improveOptions.find(item => item.value === effectiveImprove) : undefined
  const pourPreview = experiment?.field === 'pourSteps' && (experiment.value === 'more' || experiment.value === 'fewer')
    ? proposeV60PourExperiment(plan,experiment.value) : undefined
  const experimentValid = !!experiment && validChange(plan,experiment.field,experiment.value,grinder,sourceWater)
  const experimentDuplicate = experimentValid ? duplicateFor(experiment.field,experiment.value) : undefined
  const experimentTried = experimentValid ? triedFor(experiment.field,experiment.value,shownJournal()) : []
  const chooseExperiment = (field:'pourSteps'|'tempC',value:PourExperimentDirection|number) => setExperimentPick({witness:observationWitness,field,value})
  const recordOptions = evidenceInputs.records.filter(record=>matchesExtractionRecordCup(record,log) && readExtractionMeasurement(record.measurement))
  const v60Evidence = plan.method === 'v60' && effectiveImprove !== undefined
  const needFinish = timing.kind === 'overrun' || timing.kind === 'early'
  // Preserve the established non-V60 hypothesis and its primary action when
  // there is no verified major timing discrepancy. The independent timer
  // warning stays in the proposal rather than becoming a second hero.
  const preferExistingProposal = !v60Evidence && !needFinish && !!(trialProposal || guidedGrindProposal)
  const earlyV60 = v60Evidence && timing.kind === 'early'
  // The early baseline needs only a finish answer (including uncertainty);
  // a direct flow observation is useful but never required to repeat it.
  const unresolvedTiming = v60Evidence && ((needFinish && (!observation.finish || (!earlyV60 && observation.finish !== 'timer-left-running' && !observation.flow))) || (reviewTimingPriority && timing.kind === 'unknown' && flow === undefined))
  const showExperiment = !bodyConflict && !slowSharpAcid && !fastBitterFlow && memory.kind==='none' && !pourCountMismatch && !review && !sourceChanged && v60Evidence && !earlyV60 && evidence.plan?.source === 'recipe-snapshot' && (timing.kind !== 'overrun' || flow === 'normal')
  const answerRow = guidedFirst && !doseTrialIntent && <div className="cup-options guided-answer" role="group" aria-label="Хочешь улучшить?">
    <button type="button" aria-pressed={guidedOpen} disabled={!showTrial} onClick={() => answerChange(true)}>Да</button>
    <button type="button" aria-pressed={wantsChange === false} onClick={() => answerChange(false)}>Нет</button>
  </div>
  // One actor owns the current decision. A linked comparison owns its own
  // observation; a concrete proposal takes over after the user chooses Yes.
  const questionCard = study && !!feedback && guidedFirst && !doseTrialIntent && !comparisonNearTaste && !guidedOpen && showTrial
  const questionHero = questionCard && !sourceChanged && wantsChange !== false && showHints(loadSkillLevel())
  // Point at the actual unanswered timing question, not a simultaneous
  // generic suggestion. An explicit observation (including «не знаю») ends
  // this cue; the existing proposal can then own the actor.
  const timingClarification = study && showHints(loadSkillLevel()) && guidedFirst && guidedOpen && !sourceChanged &&
    !experiment && !preferExistingProposal && !!effectiveImprove && timing.kind !== 'ordinary' && (!moccaUnconfirmed && (switchDelayed ? switchPhase === undefined : moccaSlow ? moccaPhase===undefined : flow === undefined))
    ? (v60Evidence && needFinish && !observation.finish ? 'finish' : 'flow')
    : undefined
  const proposalCue = guidedOpen && !sourceChanged && !experiment && !!(trialProposal || guidedGrindProposal)
  const bodyQuestionVisible = !sourceChanged && memory.kind==='none' && !review && !pourCountMismatch && bodyGate?.kind==='ask'
  const decisionCueAllowed = study && guidedFirst && guidedOpen && !sourceChanged && !experiment && !timingClarification && showHints(loadSkillLevel())
  const bodyCue = decisionCueAllowed && bodyQuestionVisible
  const memoryCue = decisionCueAllowed && !!memoryReady && !memoryNeutral && !memoryBusy
  const linkedCueAllowed = decisionCueAllowed && !memoryCue && !bodyCue && !proposalCue && !pourCountMismatch && !reviewTimingPriority
  const evidenceQuestion = (kind: 'finish' | 'flow', text: string) => timingClarification === kind
    ? <div ref={evidenceAnchor} className="study-cup-question study-proposal-heading" data-enso-hero="">
        <h3 data-enso-target="">{text}</h3>
      </div>
    : <p className="small">{text}</p>
  const GoalFrame = guidedFirst ? 'details' : Fragment
  const numericField = trialProposal?.field === 'doseOnlyG' ? 'doseG' : trialProposal?.field === 'doseG' || trialProposal?.field === 'waterG' || trialProposal?.field === 'tempC' ? trialProposal.field : undefined
  const numericSuffix = numericField === 'tempC' ? ' °C' : ' г'
  const numericBefore = numericField ? planValue(plan, numericField, numericSuffix) : undefined
  const briefReason = trialProposal && (effectiveImprove === 'too-strong' || effectiveImprove === 'too-weak')
    ? trialProposal.field === 'doseOnlyG' ? 'Меньше кофе, вода и клапан те же: проверим крепость. Залив не растёт. Помол по плану не меняется.'
      : numericField === 'doseG' ? (trialProposal.value < plan.doseG ? 'Меньше кофе при той же воде: проверим крепость.' : 'Больше кофе при той же воде: проверим насыщенность и тело.')
      : numericField === 'waterG' ? (trialProposal.value < plan.waterG ? (trialProposal.capacity ? 'Сравни насыщенность и тело.' : 'Меньше воды при той же дозе: проверим насыщенность и тело.') : 'Больше воды при той же дозе: проверим крепость.')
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
  const checkMoccaAroma = plan.method === 'moccamaster' && effectiveImprove === 'too-strong' && liked.includes('aroma')
  const studyCompare = checkMoccaAroma ? (trialProposal ? trialProposal.compare+' Проба, не диагноз экстракции.' : undefined) : effectiveImprove === 'too-strong'
    ? liked.includes('flavor') ? 'Сравни крепость и сохранился ли вкус. Проба, не гарантия.'
      : 'Сравни вкус и крепость. Проба, не диагноз экстракции.'
    : effectiveImprove === 'too-weak' ? 'Сравни насыщенность и тело. Проба, не гарантия.'
      : trialProposal?.field === 'tempC' ? trialProposal.why : trialProposal?.compare
  const saveRecipe = decision !== 'Не повторять' && decision !== 'Доработать' &&
    <button type="button" className="btn secondary cup-save" onClick={() => onSave()}>
      {decision === 'Повторить' ? 'Сохранить удачный план' : 'Создать рецепт'}
    </button>
  const compactStored = study && guidedFirst
  const combinedRecord = compactStored && !doseTrialIntent && feedback
  const ActionFrame = combinedRecord ? 'div' : Fragment
  const storedLocked = decision === 'Не повторять' || decision === undefined
  const StoredFrame = compactStored ? 'details' : Fragment
  const declineAction = guidedFirst && <button type="button" className="btn secondary" onClick={() => answerChange(false)}>Не сейчас</button>
  const proposalHeader = (title: string, alreadyTried: boolean) => study
    ? <div ref={proposalAnchor} className="study-proposal-heading" data-enso-hero={!timingClarification && proposalCue && showHints(loadSkillLevel()) ? '' : undefined}>
        {alreadyTried && <p className="small"><b>Уже заваривали</b></p>}
        <h3 data-enso-target={!timingClarification && proposalCue ? '' : undefined}>{title}</h3>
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
  const pendingPicker=!sourceChanged && resumeTrial && pending && mayResume(decision) && resumeTrial.recipes.length > 1 &&
    <label>Незавершённая проба
      <select className="select" value={pending.id} onChange={event=>{
        setSelectedId(event.target.value)
        if(duplicate)setDraft('')
        if(guidedDuplicate)setGuidedGrind('')
        setConfirmedSameGrinder(false)
      }}>
        {resumeTrial.recipes.map(recipe=><option key={recipe.id} value={recipe.id}>{trialLabel(recipe)}</option>)}
      </select>
    </label>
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
    {historicalStrengthOutcome && <section aria-label="Сохранённый результат сравнения крепости"><p><b>Меньше крепости · {drynessChoices.find(([value])=>value===historicalStrengthOutcome.result)?.[1]}</b><br/>Сохранённый исторический результат. Не используется автоматически.</p></section>}
    {hasStrengthHistory&&!historicalStrengthOutcome&&<p role="status">{strengthHistoryChecking?'Проверяю сохранённое сравнение крепости…':'Сохранённое сравнение крепости сейчас недоступно. Исходная запись не изменена.'}</p>}
    {historicalMoccaOutcome && <section aria-label="Сохранённый результат сравнения крепости Moccamaster"><p><b>Меньше крепости · {drynessChoices.find(([value])=>value===historicalMoccaOutcome.result)?.[1]}</b><br/>Сохранённый личный результат. Не используется автоматически.</p></section>}
    {hasMoccaHistory&&!historicalMoccaOutcome&&<p role="status">{moccaHistoryChecking?'Проверяю сохранённое сравнение крепости…':'Сохранённое сравнение крепости сейчас недоступно. Исходная запись не изменена.'}</p>}
    {historicalSwitchOutcome && <section aria-label="Сохранённый результат сравнения крепости Switch"><p><b>Меньше крепости · {drynessChoices.find(([value])=>value===historicalSwitchOutcome.result)?.[1]}</b><br/>Сохранённый личный результат. Не используется автоматически.</p></section>}
    {hasSwitchHistory&&!historicalSwitchOutcome&&<p role="status">{switchHistoryChecking?'Проверяю сохранённое сравнение крепости…':'Сохранённое сравнение крепости сейчас недоступно. Исходная запись не изменена.'}</p>}
    {historicalSwitchSweetnessOutcome&&<section aria-label="Сохранённый результат сравнения сладости Switch">
      <b>Больше сладости · Switch</b>
      <p>Сладость: {{better:'Больше',worse:'Меньше',same:'Так же',unknown:'Не знаю'}[historicalSwitchSweetnessOutcome.result]}<br/>
        Аромат: {{preserved:'Сохранился',lost:'Стал слабее',unknown:'Не знаю'}[historicalSwitchSweetnessOutcome.aroma]}</p>
      <span role="status">Результат сохранён.</span>
    </section>}
    {hasSwitchSweetnessHistory&&!historicalSwitchSweetnessOutcome&&<p role="status">{switchSweetnessHistoryChecking?'Проверяю сравнение сладости Switch…':'Сравнение сладости Switch недоступно. Не удалось подтвердить запись и условия пробы.'}</p>}
    {historicalMoccaSweetnessOutcome&&<section aria-label="Сохранённый результат сравнения сладости Moccamaster">
      <b>Больше сладости · Moccamaster</b>
      <p>Сладость: {{better:'Больше',worse:'Меньше',same:'Так же',unknown:'Не знаю'}[historicalMoccaSweetnessOutcome.result]}<br/>
        Аромат: {{preserved:'Сохранился',lost:'Стал слабее',unknown:'Не знаю'}[historicalMoccaSweetnessOutcome.aroma]}</p>
      <span role="status">Результат сохранён.</span>
    </section>}
    {hasMoccaSweetnessHistory&&!historicalMoccaSweetnessOutcome&&<p role="status">{moccaSweetnessHistoryChecking?'Проверяю сравнение сладости Moccamaster…':'Сравнение сладости Moccamaster недоступно. Не удалось подтвердить запись и условия пробы.'}</p>}
    {historicalSweetnessOutcome && <section aria-label="Сохранённый результат сравнения сладости V60"><p><b>{historicalSweetnessOutcome.result==='better'?'Сладость стала больше':historicalSweetnessOutcome.result==='worse'?'Сладость стала меньше':historicalSweetnessOutcome.result==='same'?'Сладость не изменилась':'Сладость не удалось сравнить'}</b><br/><span role="status">Результат сохранён.</span> Личная оценка, не используется автоматически.</p></section>}
    {hasSweetnessHistory&&!historicalSweetnessOutcome&&<p role="status">{sweetnessHistoryChecking?'Проверяю сохранённое сравнение сладости…':'Сохранённое сравнение сладости сейчас недоступно. Исходная запись не изменена.'}</p>}

    {historicalOutcome && <section aria-label="Сохранённый результат сравнения"><p><b>Меньше горечи · {bitternessChoices.find(([value])=>value===historicalOutcome.result)?.[1]}</b><br/>Сохранённый исторический результат. Не используется автоматически.</p></section>}
    {historicalDryOutcome && <section aria-label="Сохранённый результат сравнения сухости"><p><b>Меньше сухости · {drynessChoices.find(([value])=>value===historicalDryOutcome.result)?.[1]}</b><br/>Сохранённый исторический результат. Не используется автоматически.</p></section>}
    {error && <p role="alert">{error}</p>}
    {sourceChanged && error !== staleTrialError && <p role="status">Исходная чашка изменилась. Обнови журнал перед пробой.</p>}
    {!manualPendingOnly && pendingPicker}
    {!manualPendingOnly && !sourceChanged && resumeTrial && pending && mayResume(decision) && <button type="button" className="btn secondary" onClick={()=>resumeExact(pending.id)}>Продолжить пробу · {trialLabel(pending)}</button>}
    {guidedOpen && <div className="taste-guided" aria-label="Следующая проба">
      {!selectedGoal && <h3 ref={guidedFirst ? goalHeading : undefined} tabIndex={guidedFirst ? -1 : undefined}>Что хочется улучшить?</h3>}
      <GoalFrame {...(guidedFirst ? {className: 'guided-goal-choice', ref: goalDetails, open: selectedGoal ? undefined : true} : {})}>
      {guidedFirst && <summary ref={goalSummary} hidden={!selectedGoal}>Цель: <strong>{selectedGoal?.label}</strong> · Изменить</summary>}
      {selectedGoal && answerRow}
      {recordedTaste && <p className="small">Уже отмечено: {TASTE_LABEL[recordedTaste]}.</p>}
      {guidedFirst && !selectedGoal && (
        <details className="compact-explainer">
          <summary>Как выбрать цель?</summary>
          <p>Попробуй кофе тёплым и ещё раз, когда он остынет. Как меняются сладость, кислотность и горечь?</p>
          <p>Эти заметки только для сравнения. При выборе цели они исчезнут.</p>
          {['Вкус тёплой чашки', 'Вкус остывшей чашки'].map(label => (
            <label key={label}>{label}
              <input className="input" autoComplete="off" maxLength={120} />
            </label>
          ))}
          <p>В «Что понравилось?» отметь, что хочется сохранить. Затем выбери одну цель или пропусти этот шаг.</p>
        </details>
      )}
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
      {doseMismatch && !sourceChanged ? <div className="taste-trial" role="group" aria-labelledby={doseControlLabel}>
        <h3 id={doseControlLabel}>{doseContext.kind==='different'?'Фактическая доза отличается от плана':'Фактическая доза неоднозначна'}</h3>
        <p>План: {plan.doseG} г. {doseContext.kind==='different'?`Ты записал ${doseContext.actual} г сухого кофе.`:`В замерах разные дозы: ${doseContext.doses.join(' / ')} г.`}</p>
        <p className="small">Не предлагаю изменение от неверной исходной дозы. Сначала выбери дозу для контрольной чашки; остальные параметры оставь по плану и сравни вкус.</p>
        <div className="guided-proposal-actions"><button type="button" className="btn" onClick={beginDoseControl}>Выбрать дозу для контрольной чашки</button>{declineAction}</div>
      </div> : <>
      {!sourceChanged && effectiveImprove && guidedFirst && !preferExistingProposal && (v60Evidence || timing.kind !== 'ordinary') &&
        <div className="taste-evidence" role="group" aria-label="Что известно о чашке">
          {moccaUnconfirmed ? <p className="small"><b>В записи {fmt(moccaUnconfirmed.rawS)} · план {fmt(moccaUnconfirmed.planS)}.</b> Фактическое время не подтверждено.</p> : timing.kind === 'overrun' || timing.kind === 'early' ? <p className="small"><b>Таймер {fmt(timing.timerS)} · план {fmt(timing.planS)} · {timing.kind === 'overrun' ? 'сверх плана +' + fmt(timing.timerS - timing.planS) : 'раньше плана −' + fmt(timing.planS - timing.timerS)}.</b> Время таймера не доказывает длительность контакта кофе с водой.</p>
            : timing.kind === 'unknown' ? <p className="small">{evidence.timer.recordedS === null ? 'Фактическое время не подтверждено. Время по плану не считаю фактом.' : evidence.timer.label + ' План на момент варки не подтверждён.'}</p>
            : <p className="small">{evidence.timer.label}</p>}
          {timing.kind === 'early' && <p className="small">Возможно, таймер остановили раньше завершения напитка. Уточни реальный слив, прежде чем сравнивать чашки.</p>}
          {v60Evidence && <>
            {evidenceInputs.measurementError ? <p className="small" role="status">Замеры не удалось прочитать. Не использую их в анализе.</p> : evidence.measurement.status === 'recorded' ? <p className="small">Замер TDS {evidence.measurement.tdsPercent.toLocaleString('ru-RU')}% ({evidence.measurement.source === 'ble' ? 'прибор' : 'вручную'}){evidence.measurement.recoveredYieldPercent === null ? ' · EY не рассчитан' : ` · EY ${evidence.measurement.recoveredYieldPercent.toLocaleString('ru-RU',{maximumFractionDigits:2})}%`}. Не вывод о вкусе.</p> : evidence.measurement.status === 'choose-record' && recordOptions.length > 0 ? <p className="small">Выбери замер для анализа. Автоматически не выбираю.</p> : <p className="small">Подтверждённого замера для анализа нет.</p>}
            {recordOptions.length > 0 && (evidence.measurement.status === 'choose-record' || selectedMeasurement !== undefined || recordOptions.length > 1) && <label>Замер для анализа<select className="select" value={recordOptions.some(record=>record.id===selectedMeasurement) ? selectedMeasurement : ''} onChange={event=>setMeasurementPick(event.target.value?{witness:observationWitness,id:event.target.value}:undefined)}><option value="">Выбрать замер</option>{recordOptions.map(record=>{const m=readExtractionMeasurement(record.measurement)!;return <option key={record.id} value={record.id}>{m.readings[m.selectedReadingIndex].tdsPercent.toLocaleString('ru-RU')}% · {fmtDate(m.readings[m.selectedReadingIndex].recordedAtMs)}</option>})}</select></label>}
            <details className="compact-explainer"><summary>План, фактические вливания и история</summary>
              {!recordedTaste && <p className="small">Вкус в записи не подтверждён: цель — твой выбор, не вывод из таймера или EY.</p>}
              <p className="small">{evidence.plan?.source === 'recipe-snapshot' ? 'Плановых вливаний: ' : 'В сохранённой записи целевых вливаний (неподтверждённый план): '}{evidence.plan?.additionWindows ?? '—'}. Таймер не подтверждает их фактическое число и длительность.</p>
              <p className="small">{evidence.plan?.source === 'recipe-snapshot' ? 'План' : 'Запись плана'}: {plan.doseG} г кофе · {plan.waterG} г воды · {planValue(plan,'tempC',' °C') ?? 'температура неизвестна'} · помол {evidence.plan?.grind?.setting ?? 'настройка неизвестна'}.</p>
              {evidence.measurement.status === 'recorded' && <p className="small">Фактическая доза {evidence.measurement.actualDryDoseG ?? 'не указана'}{evidence.measurement.actualDryDoseG !== null ? ' г' : ''} · напиток {evidence.measurement.beverageMassG ?? 'не указан'}{evidence.measurement.beverageMassG !== null ? ' г' : ''}.</p>}
              <p className="small">Весы: {evidence.trace.coveredWindows} из {evidence.trace.windows.length} плановых окон с подтверждённым изменением показаний. Это не измерение числа вливаний, массы воды или времени контакта.</p>
              <label>Сколько вливаний было на деле? (необязательно)<input type="number" min="1" step="1" aria-describedby={observationHelpId + '-pour-count'} disabled={observationBusy} value={observation.pourCount ?? ''} onChange={event=>{const v=event.target.valueAsNumber;updateObservation({pourCount:Number.isSafeInteger(v)&&v>0?v:undefined});setExperimentPick(undefined);setGuidedGrind('');setConfirmedSameGrinder(false)}} /></label>
              <p className="small" id={observationHelpId + '-pour-count'}>Считай отдельные добавления воды, включая предсмачивание. Паузы без добавления воды не считай. Если не помнишь, оставь поле пустым.</p>
              <label>Общее время именно вливаний, с (необязательно)<input type="number" min="1" step="1" disabled={observationBusy} value={observation.pouringDurationS ?? ''} onChange={event=>{const v=event.target.valueAsNumber;updateObservation({pouringDurationS:Number.isFinite(v)&&v>0?v:undefined})}} /></label>
              <p className="small">{evidence.reported.pourCount !== null || evidence.reported.pouringDurationS !== null ? 'Твой ответ, не измерение весов.' : 'Фактическое число и длительность вливаний не подтверждены.'}</p>
              {pourCountMismatch && <p className="small">Ты указал другое число вливаний, чем в плане. Сначала отдели разницу выполнения от новой пробы.</p>}
              <p className="small">{!evidenceInputs.historyReadable ? 'Историю не удалось подтвердить.' : evidence.matchingRecordedPlan.length ? `Сопоставимых записей того же плана: ${evidence.matchingRecordedPlan.length}. Последняя · ${fmtDate(evidence.matchingRecordedPlan[0].createdAt)} · вкус ${evidence.matchingRecordedPlan[0].sensory.taste ? TASTE_LABEL[evidence.matchingRecordedPlan[0].sensory.taste] : 'не отмечен'}. Сравнение не доказывает причину вкуса.` : 'Нет подтверждённых сопоставимых записей с тем же зерном, водой и настройками.'}</p>
            </details>
            {needFinish && (observation.finish ? <button type="button" className="chip" disabled={observationBusy} onClick={()=>{updateObservation({finish:undefined,flow:undefined});setExperimentPick(undefined);setGuidedGrind('');setConfirmedSameGrinder(false);setError('')}}>Таймер: {observation.finish==='with-timer'?'вместе с чашкой':observation.finish==='timer-left-running'?'остался включён':earlyV60?'не подтверждено':'не помню'} · изменить</button> : <>{evidenceQuestion('finish',timing.kind === 'early' ? 'Когда остановили таймер: вместе с готовностью напитка или до неё?' : 'Таймер закончили вместе с завариванием или он работал дальше?')}<div className="lotChips" role="group" aria-label="Когда остановили таймер">
              {([['with-timer','Закончил вместе с чашкой'],['timer-left-running','Таймер остался включён'],['unknown',earlyV60?'Не могу подтвердить':'Не помню']] as const).filter(([value])=>timing.kind !== 'early' || value !== 'timer-left-running').map(([value,label])=><button key={value} type="button" className={'chip'+(observation.finish===value?' on':'')} aria-pressed={observation.finish===value} disabled={observationBusy} onClick={()=>{updateObservation({finish:value,flow:undefined});setExperimentPick(undefined);setGuidedGrind('');setConfirmedSameGrinder(false)}}>{label}</button>)}
            </div></>)}
            {(!needFinish || (observation.finish && observation.finish !== 'timer-left-running')) && (observation.flow ? <button type="button" className="chip" disabled={observationBusy} onClick={()=>{updateObservation({flow:undefined});setExperimentPick(undefined);setGuidedGrind('');setConfirmedSameGrinder(false);setError('')}}>Слив: {observation.flow==='normal'?'равномерно':observation.flow==='slow'?'медленнее':observation.flow==='fast'?'быстрее':'не знаю'} · изменить</button> : <>{evidenceQuestion('flow','Как шёл слив после последнего вливания?')}
            <div className="lotChips" role="group" aria-label="Что было на самом деле">
              {([['slow','Медленнее'],['normal','Равномерно'],['fast','Быстрее'],['unknown','Не знаю']] as const).map(([value,label])=><button key={value} type="button" className={'chip'+(observation.flow===value?' on':'')} aria-pressed={observation.flow===value} disabled={observationBusy} onClick={()=>{updateObservation({flow:value});setExperimentPick(undefined);setGuidedGrind('');setConfirmedSameGrinder(false);setError('')}}>{label}</button>)}
            </div></>)}
            <div role="group" aria-label="Сохранение наблюдений">
              <p className="small" id={observationHelpId}>Подтверждённые ответы входят в резервную копию файлом. Облачной синхронизации нет.</p>
              <div className="lotChips">
                <button type="button" className="chip" aria-describedby={observationHelpId}
                  disabled={observationBusy || !canWriteObservation || staleObservationDraft || !observationDirty || !hasObservationAnswers}
                  onClick={()=>void commitObservation()}>Сохранить ответы</button>
                {storedObservation?.kind === 'saved' && <button type="button" className="chip"
                  disabled={observationBusy || !canWriteObservation || staleObservationDraft}
                  onClick={()=>void commitObservation(true)}>Очистить сохранённые ответы</button>}
                {staleObservationDraft && <button type="button" className="chip" disabled={observationBusy}
                  onClick={()=>{setObserved(undefined);setObservationMessage(undefined)}}>Отбросить черновик</button>}
              </div>
              <p className="small" role="status">{observationStatus}{!canUseJournalMutation() ? ' Сохранение недоступно в этом браузере.' : ''}</p>
            </div>
          </>}
          {!v60Evidence && <>
            {!recordedTaste && <p className="small">Вкус в записи не подтверждён: цель — твой выбор, не вывод из таймера или EY.</p>}
            {moccaUnconfirmed ? null : moccaSlow ? <>
              <button type="button" className="chip" onClick={()=>{setFlow(undefined);setMoccaDelayPick(undefined);setError('')}}>Цикл: медленнее · изменить</button>
              {evidenceQuestion('flow','Что затянулось в Moccamaster? Ответ необязателен.')}
              <div className="lotChips" role="group" aria-label="Что затянулось в Moccamaster">
                {moccamasterDelayChoices.map(([value,label])=><button key={value} type="button" className={'chip'+(moccaPhase===value?' on':'')} aria-pressed={moccaPhase===value}
                  onClick={()=>{setMoccaDelayPick({witness:observationWitness,goal:effectiveImprove,phase:value});setError('')}}>{label}</button>)}
              </div>
            </> : switchDelayed ? <>
              {evidenceQuestion('flow','Что затянулось в Switch? Ответ необязателен.')}
              <div className="lotChips" role="group" aria-label="Что затянулось в Switch">
                {switchDelayChoices.map(([value,label])=><button key={value} type="button" className={'chip'+(switchPhase===value?' on':'')} aria-pressed={switchPhase===value}
                  onClick={()=>{setSwitchDelayPick({witness:observationWitness,phase:value});setError('')}}>{label}</button>)}
              </div>
            </> : <>
            {evidenceQuestion('flow',plan.method === 'hario-switch'
              ? 'Слив после открытия клапана отличался от плана, или таймер остался включён? Выдержку и слив по одному таймеру не разделить.'
              : 'Цикл кофеварки действительно шёл дольше или быстрее, или таймер остался включён после готовности?')}
            <div className="lotChips" role="group" aria-label="Что было на самом деле">
              {([['slow','Медленнее'],['fast','Быстрее'],['timer-left-running','Таймер не остановил'],['unknown','Не знаю']] as const).map(([value,label]) =>
                <button key={value} type="button" className={'chip' + (flow === value ? ' on' : '')} aria-pressed={flow === value}
                  onClick={() => { setFlow(value); setMoccaDelayPick(undefined); setGuidedGrind(''); setConfirmedSameGrinder(false); setError('') }}>{label}</button>)}
            </div>
            </>}
          </>}
        </div>}
      {(memoryReady?.record.version===7||memoryReady?.record.version===8) ? <section ref={memoryCueAnchor} className="taste-trial temperature-memory-card" aria-label={memoryReady.record.version===7?'Предыдущая сопоставимая проба Switch':'Предыдущая сопоставимая проба Moccamaster'} data-enso-cue={memoryCue ? '' : undefined}>
        <h3 data-enso-target={memoryCue ? '' : undefined}>Больше сладости · прошлый опыт</h3>
        <p>По твоей оценке сладость усилилась, аромат сохранился.</p>
        {memoryConfirmed!==memoryReady?<p>{memoryReady.record.version===7?'Те же зерно, вода, кофемолка и исходный помол? Шаги, работа клапана и условия дегустации сопоставимы?':'Те же зерно, фактическая вода, кофемолка, исходная доза и настройки кофеварки? Сопоставимы приготовление и температура дегустации?'}</p>:
          <p>{memoryReady.record.version===7?'Проверь испытанный помол.':'Проверь испытанную дозу при тех же настройках.'} Сравни сладость и аромат при похожей температуре.</p>}
        <div className="guided-proposal-actions">
          <button type="button" className="btn" disabled={memoryBusy} onClick={()=>void actOnTemperatureMemory(memoryConfirmed===memoryReady)}>
            {memoryConfirmed===memoryReady?'Попробовать '+(memoryReady.record.version===7?memoryReady.child.grind?.setting:memoryReady.child.doseG+' г'):'Да, сопоставимы'}
          </button>
          {declineAction}
        </div>
      </section> : memoryReady ? <section ref={memoryCueAnchor} className="taste-trial temperature-memory-card" aria-label={memoryMocca?"Предыдущая сопоставимая проба Moccamaster":memorySwitch?"Предыдущая сопоставимая проба Switch":memorySweetness?"Предыдущая сопоставимая проба сладости V60":"Предыдущая сопоставимая проба"} data-enso-cue={memoryCue ? '' : undefined}>
        {memoryNeutral ? <>
          <h3>{memorySweetness?'Больше сладости':memoryStrength?'Меньше крепости':'Меньше сухости'} · прошлый опыт</h3>
          <p>{memorySweetness?(memoryReady.record.result==='same'?'В прошлой пробе сладость не изменилась (твоя оценка).':memoryReady.record.result==='worse'?'В прошлой пробе сладость стала меньше (твоя оценка).':'В прошлой пробе сладость не удалось сравнить.'):memoryStrength?(memoryReady.record.result==='same'?'В прошлой пробе крепость не изменилась (твоя оценка).':'В прошлой пробе крепость не удалось сравнить.'):(memoryReady.record.result==='same'?'В прошлой пробе сухость не изменилась (твоя оценка).':'В прошлой пробе сухость не удалось сравнить.')}</p>
          <p className="small">Не предлагаю изменение по этому результату. Настрой пробу вручную.</p>
        </> : memoryConfirmed!==memoryReady ? <>
          <h3 data-enso-target={memoryCue ? '' : undefined}>{memorySweetness?'Больше сладости':memoryStrength?'Меньше крепости':memoryDry?'Меньше сухости':'Меньше горечи'} · прошлый опыт</h3>
          <p>План {memoryStrength?`${memoryReady.source.doseG} → ${memoryReady.child.doseG} г`:`${memoryReady.source.tempC} → ${memoryReady.child.tempC} °C`}. {memorySweetness?'Сладость стала больше':memoryStrength?(memoryReady.record.result==='better'?'Крепость стала меньше':'Крепость стала больше'):memoryDry?(memoryReady.record.result==='better'?'Сухость стала меньше':'Сухость стала больше'):(memoryReady.record.result==='better'?'Горечь стала меньше':'Горечь стала больше')} (твоя оценка).</p>
          <p className="small">{memorySweetness?'Цель — больше сладости. Те же зерно, фактическая вода, помол и равномерный слив? Температура — план, не измерение.':memoryMocca?'Цель — меньше крепости. Та же кофеварка, её настройки, зерно, фактическая вода и помол? Таймер не измеряет этапы подачи или стекания.':memorySwitch?'Цель — меньше крепости. Та же воронка, клапан, шаги, зерно, фактическая вода и помол? Таймер не измеряет время контакта.':improve===memoryReady.record.pair.goal?'Сопоставимы с прошлой парой: зерно, вода, помол, слив?':memoryStrength?'Цель — меньше крепости. Сопоставимы зерно, вода, помол и слив?':memoryDry?'Цель — меньше сухости. Сопоставимы зерно, вода, помол и слив?':'Цель — меньше горечи. Сопоставимы зерно, вода, помол и слив?'}</p>
          <div className="guided-proposal-actions">
            <button type="button" className="btn" disabled={memoryBusy} onClick={()=>void actOnTemperatureMemory(false)}>Да, сопоставимы</button>
            {declineAction}
          </div>
        </> : <>
          <h3 data-enso-target={memoryCue ? '' : undefined}>{memoryReady.record.result==='better'?`Проверить ${memoryStrength?memoryReady.child.doseG+' г':memoryReady.child.tempC+' °C'}`:`Оставить ${memoryStrength?log.doseG+' г':log.tempC+' °C'}`}</h3>
          <p>В прошлой пробе (план {memoryStrength?memoryReady.child.doseG+' г':memoryReady.child.tempC+' °C'}) ты отметил {memorySweetness?'больше':memoryReady.record.result==='better'?'меньше':'больше'} {memorySweetness?'сладости':memoryStrength?'крепости':memoryDry?'сухости':'горечи'}.</p>
          <p className="small">{memoryReady.record.result==='better'?'Гипотеза, не гарантия.':'Контрольная чашка, не гарантия.'}</p>
          <div className="guided-proposal-actions">
            <button type="button" className="btn" disabled={memoryBusy} onClick={()=>void actOnTemperatureMemory(true)}>{memoryReady.record.result==='better'?`Попробовать ${memoryStrength?memoryReady.child.doseG+' г':memoryReady.child.tempC+' °C'}`:`Повторить ${memoryStrength?log.doseG+' г':log.tempC+' °C'}`}</button>
            {declineAction}
          </div>
        </>}
      </section> : memory.kind==='candidate' ? <p role="status" className="small">{memoryVerified?.candidate===memoryCandidate?'Не могу подтвердить прошлое сравнение. Настрой пробу вручную.':'Проверяю прошлое сравнение…'}</p>
        : (isSwitch||log.method==='moccamaster')&&effectiveImprove==='low-sweetness'&&(memory.kind==='blocked'||memory.kind==='conflict') ? <p>Нет однозначного подтверждения улучшения. Повтори исходный план без изменений и сравни сладость и аромат при похожей температуре.</p>
        : memory.kind==='blocked' ? <p className="small">Не могу подтвердить сопоставимость с прошлым результатом. Настрой пробу вручную.</p>
        : memory.kind==='conflict' ? <p className="small">Неоднозначная история прошлых проб. Настрой пробу вручную.</p>
        : memory.kind==='other-goal' ? <p className="small">Для сухости нет сохранённого результата этой пары. Не переношу оценку другой цели. Настрой пробу вручную.</p>
        : memory.kind==='waiting' ? <p className="small">Уточни фактический слив, прежде чем учесть прошлую пробу.</p> : null}
      {waterTdsGap?.some(Boolean)&&<p className="small">В фактическом профиле воды {waterTdsGap.every(Boolean)?'обеих чашек':waterTdsGap[0]?'исходной чашки':'текущей чашки'} не указан TDS. Поэтому не подтверждаю совпадение полных записей о воде. Для новой контрольной пары укажи TDS, если измеришь; не дописывай неизвестное значение задним числом.</p>}
      {!pourCountMismatch && !reviewTimingPriority && review?.kind === 'other'  && <p>Для этой цели результат прошлой пробы неизвестен. Выбери изменение вручную.</p>}
      {!pourCountMismatch && !reviewTimingPriority && review?.kind === 'unavailable' && !(strengthScope&&hasStrengthHistory) && !(moccaStrengthScope&&hasMoccaHistory) && !(switchStrengthScope&&hasSwitchHistory) && !(sweetnessScope&&(hasSweetnessHistory||hasSwitchSweetnessHistory||hasMoccaSweetnessHistory)) && <p>Не могу подтвердить сопоставимость чашек. Проверь условия перед новой пробой.</p>}
      {!pourCountMismatch && !reviewTimingPriority && review?.kind === 'confirm' && (storedObservation?.kind === 'unavailable' || staleObservationDraft
        ? <p>Проверь ответы о заваривании перед сравнением.</p>
        : effectiveImprove==='too-strong'&&strengthReview?.kind==='confirm'
          ? <StrengthReview cueEnabled={linkedCueAllowed} key={strengthReview.witness} before={strengthReview.source.doseG} after={log.doseG} onValidate={()=>validateStrengthComparison(strengthReview.witness)} onRecord={(result,stillSelected)=>recordStrengthReviewedOutcome(result,strengthReview.witness,stillSelected)} />
        : effectiveImprove==='too-strong'&&moccaReview?.kind==='confirm'
          ? <StrengthReview cueEnabled={linkedCueAllowed} moccamaster moccamasterWaterRecorded={moccaReview.actualWaterRecorded} key={moccaReview.witness} before={moccaReview.source.doseG} after={log.doseG} onValidate={()=>validateMoccaStrengthComparison(moccaReview.witness)} onRecord={moccaReview.actualWaterRecorded?(result,stillSelected)=>recordMoccaStrengthReviewedOutcome(result,moccaReview.witness,stillSelected):undefined} />
        : effectiveImprove==='too-strong'&&switchReview?.kind==='confirm'
          ? <StrengthReview cueEnabled={linkedCueAllowed} switchDoseOnly switchWaterRecorded={switchReview.actualWaterRecorded} switchWaterConfirmed={switchReview.durableWaterRecorded} switchGrindConfirmed={switchReview.exactSettingRecorded} key={switchReview.witness} before={switchReview.source.doseG} after={log.doseG} onValidate={()=>validateSwitchStrengthComparison(switchReview.witness)} onRecord={switchReview.durableWaterRecorded&&switchReview.exactSettingRecorded?(result,stillSelected)=>recordSwitchStrengthReviewedOutcome(result,switchReview.witness,stillSelected):undefined} />
        : effectiveImprove==='low-sweetness'&&sweetnessReview?.kind==='confirm'
          ? <StrengthReview cueEnabled={linkedCueAllowed} sweetness sweetnessDoseOnly={log.method==='moccamaster'} switchGrind={isSwitch?[sweetnessReview.source.grind?.setting,log.grind?.setting]:undefined}
            preserveAroma={log.method!=='v60'&&liked.includes('aroma')} key={log.method!=='v60'?sweetnessReview.witness+':aroma='+liked.includes('aroma'):sweetnessReview.witness} before={log.method==='moccamaster'?sweetnessReview.source.doseG:sweetnessReview.source.tempC} after={log.method==='moccamaster'?log.doseG:log.tempC} onValidate={()=>validateSweetnessComparison(sweetnessReview.witness)} onRecord={isSwitch?async(result,selected,aroma)=>{
              const status=await saveSwitchSweetness({
              pair:{source:outcomeAnchor(sweetnessReview.source),child:outcomeAnchor(log),method:'hario-switch',axis:'grind',goal:'low-sweetness'},
              result,aroma:aroma??'unknown',stillCurrent:()=>selected()&&validateSweetnessComparison(sweetnessReview.witness)
              })
              if(status==='saved'||status==='conflict')setOutcomeRevision(old=>old+1)
              return status
            }:log.method==='moccamaster'?async(result,selected,aroma)=>{
              const status=await saveMoccaSweetness({
                pair:{source:outcomeAnchor(sweetnessReview.source),child:outcomeAnchor(log),method:'moccamaster',axis:'doseG',goal:'low-sweetness'},
                result,aroma:aroma??'unknown',stillCurrent:()=>selected()&&validateSweetnessComparison(sweetnessReview.witness)
              })
              if(status==='saved'||status==='conflict')setOutcomeRevision(old=>old+1)
              return status
            }:durableSweetness?(result,stillSelected)=>recordSweetnessReviewedOutcome(result,sweetnessReview.witness,stillSelected):undefined} />
        : effectiveImprove==='astringent'
          ? <DrynessReview key={review.witness} before={review.source.tempC} after={log.tempC} onValidate={()=>validateDryComparison(review.witness)}
              onRecord={(result,stillSelected)=>recordDryReviewedOutcome(result,review.witness,stillSelected)} />
          : <BitternessReview key={review.witness} before={review.source.tempC}
            after={log.tempC} onValidate={()=>pairDoseSupportsReview(review.source)} onRepeat={result=>repeatReviewedPlan(result, review.witness)} onRecord={(result,stillSelected)=>recordReviewedOutcome(result,review.witness,stillSelected)} />)}
      {!sourceChanged && memory.kind==='none' && !review && !pourCountMismatch && bodyGate?.kind==='wait' && <button type="button" className="chip body-strength-skip" onClick={()=>answerChange(false)}>Не сейчас</button>}
      {bodyQuestionVisible && <fieldset ref={bodyCueAnchor} className="taste-question body-strength-choice" data-enso-cue={bodyCue ? '' : undefined}>
        <legend data-enso-target={bodyCue ? '' : undefined}>{study ? 'Крепость нравится. Плотнее тело или насыщеннее?' : bodyStrengthQuestion}</legend>
        {bodyStrengthChoices.map(([choice,label])=><button key={choice} type="button" className="chip" onClick={()=>{setBodyStrengthPick({witness:observationWitness,goal:'too-weak',raw:savedRaw,answers:{...observation},choice});setError('')}}>{label}</button>)}
        <button type="button" className="chip" onClick={()=>answerChange(false)}>Не сейчас</button>
      </fieldset>}
      {!experiment && tasteProposal?.kind === 'question' && !(v60Evidence && timing.kind === 'ordinary' && flow === undefined) && <fieldset className="taste-question">
        <legend>{tasteProposal.question}</legend>
        {tasteProposal.options.map(option => <button key={option.value} type="button"
          className={'chip' + (clarify === option.value ? ' on' : '')}
          aria-pressed={clarify === option.value} onClick={() => {setClarify(option.value);if(hasSlowSharpAcidity(plan,{...tasteAnswers,clarify:option.value}))setExperimentPick(undefined)}}>{option.label}</button>)}
      </fieldset>}
      {!experiment && trialProposal && guidedFirst && <div className={"taste-trial guided-proposal" + (trialProposal.capacity ? " switch-water-proposal" : "")}>
        {proposalHeader(study ? studyTitle ?? trialProposal.title : trialProposal.title, tried.length > 0)}
        {guidedFirst && numericField ? <div className="guided-parameter">
          <span>{numericField === 'doseG' ? 'Кофе' : numericField === 'waterG' ? 'Вода' : 'Температура'}</span>
          <div className="guided-values"><div><small>Было</small><strong>{numericBefore ?? '—'}</strong></div><span aria-hidden="true">→</span><div><small>Проба</small><strong>{trialProposal.value}{numericSuffix}</strong></div></div>
        </div> : <dl>
          <div><dt>Было</dt><dd>{trialProposal.was}</dd></div>
          <div><dt>Проба</dt><dd>{trialProposal.next}</dd></div>
        </dl>}
        {!study && <p className="small">{checkMoccaAroma ? trialProposal.compare : briefReason}{preferExistingProposal && timing.kind === 'unknown' && ' Сопоставимое время не подтверждено.'}</p>}
        {guidedFirst ? <p className="small guided-locked-essential">Без изменений: {(study ? studyUnchanged ?? trialProposal.unchanged : trialProposal.capacity ? trialProposal.unchanged : trialProposal.unchanged.slice(0, 2)).join(' · ')}.{!study && <> <b>Проба, не гарантия.</b></>}</p> : <>
          <p className="small"><b>Что сравнить:</b> {trialProposal.compare}</p>
          <p className="small">Это пробная гипотеза, а не гарантия или измеренный оптимум.</p>
        </>}
        {trialProposal.capacity && <p className="small" role="note">{trialProposal.capacity}</p>}
        {trialDuplicate && <p role="status">Такая проба уже есть.</p>}
        {triedNote(tried, trialProposal.field, trialProposal.value)}
        {study && <p className="small study-trial-check">{studyCompare}{timing.kind === 'unknown' && (preferExistingProposal ? ' Сопоставимое время не подтверждено.' : ' Сравнивай при сопоставимом фактическом времени.')}</p>}
        <div className={guidedFirst ? 'guided-proposal-actions' : undefined}>
          {trialDuplicate
            ? <button type="button" className="btn" onClick={() => resumeExact(trialDuplicate.id, true)}>Продолжить этот вариант · {trialLabel(trialDuplicate)}</button>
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
      {!experiment && trialProposal && !guidedFirst && <div className="taste-trial">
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
          ? <><p role="status">Такая проба уже есть.</p><button type="button" className="btn" onClick={() => resumeExact(trialDuplicate.id, true)}>Продолжить этот вариант · {trialLabel(trialDuplicate)}</button></>
          : <button type="button" className="btn" onClick={() => startProposed?.()}>{trialAction}</button>}
      </div>}
      {!experiment && guidedGrindProposal && guidedFirst && <div className="taste-trial guided-proposal guided-grind-proposal">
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
          : scaleWord ? `Укажи новое значение (${scaleWord}).` : 'Укажи новое значение по своей шкале.'}{preferExistingProposal && timing.kind === 'unknown' && ' Сопоставимое время не подтверждено.'}</p>
        {guidedGrindProposal.confirmSameGrinder && <label className="guided-grinder-confirm">
          <input type="checkbox" checked={confirmedSameGrinder} onChange={event => setConfirmedSameGrinder(event.target.checked)} />
          Да, использую ту же кофемолку: {grinderLabel(plan.grind)}
        </label>}
        <p className="small guided-locked-essential">Остальной план без изменений: {(study ? guidedGrindProposal.unchanged : guidedGrindProposal.unchanged.slice(0, 2)).join(' · ')}. <b>Проба, не гарантия.</b></p>
        {guidedDuplicate && <p role="status">Такая проба уже есть. Продолжи её.</p>}
        {triedNote(guidedTried, 'grind', guidedValue)}
        <div className={guidedFirst ? 'guided-proposal-actions' : undefined}>
          {guidedDuplicate
            ? <button type="button" className="btn" onClick={() => resumeExact(guidedDuplicate.id, true)}>Продолжить этот вариант · {trialLabel(guidedDuplicate)}</button>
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
      {!experiment && guidedGrindProposal && !guidedFirst && <div className="taste-trial">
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
          ? <><p role="status">Такая проба уже есть. Продолжи её.</p><button type="button" className="btn" onClick={() => resumeExact(guidedDuplicate.id, true)}>Продолжить этот вариант · {trialLabel(guidedDuplicate)}</button></>
          : <button type="button" className="btn taste-grind-submit" disabled={!guidedValid} onClick={() => startTrial({field: 'grind', value: guidedValue, seen: triedWitness(guidedTried)})}>{grindAction}</button>}
      </div>}
      {plan.method === 'moccamaster' && guidedOpen && effectiveImprove === 'low-sweetness' && !sourceChanged && evidence.measurement.status === 'choose-record' && recordOptions.length > 1 &&
         <div role="group" aria-label="Отдельные замеры TDS">
           <p className="small"><b>Несколько отдельных замеров TDS.</b> Не усредняю и не выбираю автоматически.</p>
           <ul>{recordOptions.map(record => {
             const m = readExtractionMeasurement(record.measurement)!
             const reading = m.readings[m.selectedReadingIndex]
             return <li key={record.id} className="small">{reading.tdsPercent.toLocaleString('ru-RU')}% · {reading.source === 'ble' ? 'прибор' : 'вручную'} · {fmtDate(reading.recordedAtMs)}</li>
           })}</ul>
           <p className="small">Повтори замер одного образца в одинаковых условиях по инструкции рефрактометра. Пока замер не подтверждён, не делаю вывод об экстракции из TDS; EY без фактических масс не рассчитываю.</p>
         </div>}
      {!experiment && tasteProposal?.kind === 'none' && !(tasteProposal.repeatTiming && unresolvedTiming) && <>
        <p className="small"><b>{tasteProposal.title}.</b> {tasteProposal.reason}</p>
        {tasteProposal.needsGrinder && <button type="button" className="btn secondary" onClick={startNewBaseCup}>Новая базовая чашка с текущей кофемолкой</button>}
        {tasteProposal.repeatTiming && <div className="guided-proposal-actions"><button type="button" className="btn" onClick={repeatTimingPlan}>Повторить исходный план</button>{declineAction}</div>}
      </>}
      {showExperiment && <details className="compact-explainer"><summary>Другая проба V60: температура или вливания</summary>
        <p className="small">Сам выбери одну переменную. Это гипотеза по плану, не диагноз из TDS, EY или таймера.</p>
        <div className="lotChips" role="group" aria-label="Параметр эксперимента V60">
          {(['more','fewer'] as const).map(direction => <button key={direction} type="button" className="chip" aria-pressed={experiment?.field==='pourSteps'&&experiment.value===direction} onClick={()=>chooseExperiment('pourSteps',direction)}>{direction==='more'?'Больше вливаний':'Меньше вливаний'}</button>)}
          {[-1,1].map(delta=>validChange(plan,'tempC',plan.tempC+delta)&&plan.tempC>0&&<button key={delta} type="button" className="chip" aria-pressed={experiment?.field==='tempC'&&experiment.value===plan.tempC+delta} onClick={()=>chooseExperiment('tempC',plan.tempC+delta)}>{delta<0?'Температура −1 °C':'Температура +1 °C'}</button>)}
        </div>
        {pourPreview?.kind==='unavailable' && <p role="status">{pourPreview.message}</p>}
        {pourPreview?.kind==='experiment' && <><p><b>Целевые вливания: {pourPreview.before.positiveWaterSteps} → {pourPreview.after.positiveWaterSteps}</b></p><p className="small">{fmt(pourPreview.after.totalDurationS)} · доза, вода, температура и помол те же. Это план, не факт и не гарантия вкуса.</p>
          <details className="compact-explainer"><summary>Точные новые окна плана</summary><ul aria-label="Точные новые окна плана">{pourPreview.after.windows.map((window,index)=><li key={index}>{fmt(window.startS)}–{fmt(window.endS)} · {window.fromG} → {window.toG} г{window.note?' · '+window.note:''}</li>)}</ul><p className="small">{pourPreview.explanation}</p></details></>}
        {experiment?.field==='tempC' && <p><b>Плановая температура: {plan.tempC} → {experiment.value} °C.</b> Доза, вода, помол и вливания по плану те же. Фактическая температура не измерена.</p>}
        {experimentValid && <>{triedNote(experimentTried,experiment.field,experiment.value)}{experimentDuplicate ? <button type="button" className="btn" onClick={()=>resumeExact(experimentDuplicate.id,true)}>Продолжить пробу · {trialLabel(experimentDuplicate)}</button> : <button type="button" className="btn" onClick={()=>startTrial({field:experiment.field,value:experiment.value,seen:triedWitness(experimentTried)})}>{experimentTried.length?'Всё равно повторить':'Создать выбранную пробу'}</button>}</>}
        {experiment && <button type="button" className="btn secondary" onClick={()=>setExperimentPick(undefined)}>Отменить выбор</button>}
      </details>}
      </>}
      {guidedFirst && !sourceChanged && effectiveImprove==='astringent' && <DryCoolingCheck key={observationWitness} preserveStrength={liked.includes('strength')} />}
      {guidedFirst && memory.kind==='none' && !pourCountMismatch && !review && !sourceChanged && !experiment && !moccaUnconfirmed && !bodyConflict && !slowSharpAcid && !fastBitterFlow && timing.kind !== 'overrun' && !earlyV60 && flow !== 'timer-left-running' && <InCupTasteOption key={`${effectiveImprove}:${clarify}:${plan.method === 'moccamaster' && effectiveImprove === 'astringent' && liked.includes('strength')}`} answers={tasteAnswers} method={plan.method} measurement={evidenceInputs.measurementError ? undefined : evidence.measurement} />}
    </div>}
    {study && guidedFirst && !doseMismatch && <LivingEnsoCue anchor={timingClarification ? evidenceAnchor : memoryCue ? memoryCueAnchor : bodyCue ? bodyCueAnchor : proposalAnchor} stay
      enabled={!!timingClarification || memoryCue || bodyCue || proposalCue}
      scene={timingClarification ? `proposal:timing-clarify:${timing.kind}:${timingClarification}` : memoryCue ? `proposal:memory:${effectiveImprove}:${memoryConfirmed===memoryReady?'action':'confirm'}` : bodyCue ? 'proposal:body-clarification' : proposalCue ? `proposal:${effectiveImprove}:${clarify ?? ''}` : ''} />}
    <ActionFrame {...(combinedRecord ? {className:"study-cup-actions"} : {})}>
      {combinedRecord && !guidedOpen && saveRecipe}
      {showTrial && !doseMismatch && <details className="taste-manual">
        <summary>Настроить вручную</summary>
        {manualTrial}
        {manualPendingOnly && pendingPicker}
        {manualPendingOnly && !sourceChanged && resumeTrial && pending && mayResume(decision) &&
          <button type="button" className="btn secondary" onClick={() => resumeExact(pending.id)}>Продолжить ранее сохранённую пробу · {trialLabel(pending)}</button>}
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


const bitternessChoices = [
  ['better', 'Меньше'], ['same', 'Так же'], ['worse', 'Больше'], ['unknown', 'Не знаю'],
] as const

function BitternessReview({ before, after, onValidate, onRepeat, onRecord }: {
  before: number; after: number; onValidate:()=>boolean; onRepeat: (result: 'better' | 'worse') => void
  onRecord: (result:TemperatureOutcome['result'],stillSelected:()=>boolean)=>Promise<boolean>
}) {
  const [result, setResult] = useState<typeof bitternessChoices[number][0]>()
  const [confirmed, setConfirmed] = useState<boolean>()
  const [busy,setBusy]=useState(false)
  const [saved,setSaved]=useState(false)
  const pending=useRef(false)
  const mounted=useRef(false)
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false}},[])
  async function save(){
    if(!result||confirmed!==true||pending.current)return
    pending.current=true;setBusy(true)
    try{if(await onRecord(result,()=>mounted.current&&pending.current))setSaved(true)}
    finally{pending.current=false;if(mounted.current)setBusy(false)}
  }
  const better = result === 'better'
  return <div className="taste-trial">
    {confirmed !== true ? <>
      <h3>Сопоставимы ли чашки?</h3>
      <p>По плану {before} → {after} °C. В исходной чашке тоже хотел уменьшить горечь? Подтверди, что обе чашки приготовлены сопоставимо, слив был равномерным и намеренно менялась только температура.</p>
      <div className="lotChips" role="group" aria-label="Сопоставимость условий">
        <button type="button" className="chip" onClick={()=>{if(onValidate())setConfirmed(true)}}>Подтверждаю условия</button>
        <button type="button" className="chip" aria-pressed={confirmed===false} onClick={()=>{setConfirmed(false);setResult(undefined)}}>Не могу подтвердить условия</button>
      </div>
      {confirmed === false && <p>Сравнение не подтверждено. Пока не меняй температуру дальше.</p>}
    </> : <>
    <button type="button" className="chip" disabled={busy} onClick={()=>{setConfirmed(undefined);setResult(undefined);setSaved(false)}}>Условия подтверждены · Изменить</button>
    <h3>Как изменилась горечь?</h3>
    <p>По плану {before} → {after} °C. Оценка вкуса — твой ответ.</p>
    <div className="lotChips" role="group" aria-label="Горечь по сравнению с исходной чашкой">
      {bitternessChoices.map(([value, label]) =>
        <button type="button" className="chip" key={value} aria-pressed={result === value}
          disabled={busy} onClick={() => {if(onValidate()){setResult(value);setSaved(false)}}}>{label}</button>)}
    </div>
    {result && <button type="button" className="btn secondary" disabled={busy||saved} onClick={()=>void save()}>Сохранить результат</button>}
    {(better || result === 'worse') ? <>
      <p>{better ? 'Повтори удачный план и проверь, сохранится ли результат.'
        : 'Вернись к исходному плану для сравнения.'} Одна проба не объясняет причину.</p>
      <button type="button" className="btn" disabled={busy} onClick={() => onRepeat(result)}>
        {better ? 'Повторить удачный план' : 'Вернуться к исходному плану'} · {better ? after : before} °C
      </button>
    </> : result && <p>Нет ясного улучшения. Пока не меняй температуру дальше.</p>}
    </>}
  </div>
}


// Perceived strength comparison has an explicit local Save. Sweetness stays transient.
const strengthChoices=['Меньше','Так же','Больше','Не знаю'] as const
function StrengthReview({before,after,onValidate,sweetness=false,sweetnessDoseOnly=false,switchGrind,preserveAroma=false,moccamaster=false,moccamasterWaterRecorded=false,switchDoseOnly=false,switchWaterRecorded=false,switchWaterConfirmed=false,switchGrindConfirmed=false,onRecord,cueEnabled}:{before:number;after:number;onValidate:()=>boolean;sweetness?:boolean;sweetnessDoseOnly?:boolean;switchGrind?:[string|undefined,string|undefined];preserveAroma?:boolean;moccamaster?:boolean;moccamasterWaterRecorded?:boolean;switchDoseOnly?:boolean;switchWaterRecorded?:boolean;switchWaterConfirmed?:boolean;switchGrindConfirmed?:boolean;cueEnabled:boolean;
  onRecord?:(result:TemperatureOutcome['result'],stillSelected:()=>boolean,aroma?:'preserved'|'lost'|'unknown')=>Promise<DrySaveUIStatus>}){
  const durableMocca=moccamaster&&moccamasterWaterRecorded&&!!onRecord
  const durableSwitch=switchDoseOnly&&switchWaterConfirmed&&switchGrindConfirmed&&!!onRecord
  const manualSweetness=sweetnessDoseOnly||!!switchGrind
  const durableMachineSweetness=manualSweetness&&!!onRecord
  const durableGoal=durableMocca||durableSwitch||durableMachineSweetness
  const separateGoal=durableMocca||switchDoseOnly||manualSweetness
  const [goalConfirmed,setGoalConfirmed]=useState(false)
  const goalRef=useRef(false),conditionsHeading=useRef<HTMLHeadingElement>(null)
  const [confirmed,setConfirmed]=useState<boolean>()
  const [result,setResult]=useState<typeof strengthChoices[number]>()
  const [aromaResult,setAromaResult]=useState<'Сохранился'|'Стал слабее'|'Не знаю'>()
  const aromaHeadingId=useId()
  const [skipped,setSkipped]=useState(false)
  const [status,setStatus]=useState<DrySaveUIStatus>()
  const [busy,setBusy]=useState(false)
  const pending=useRef(false),mounted=useRef(false)
  const selection=useRef<{confirmed?:boolean;result?:typeof strengthChoices[number]}>({})
  const cueAnchor=useRef<HTMLDivElement>(null)
  const heading=useRef<HTMLHeadingElement>(null),reopen=useRef<HTMLButtonElement>(null),headingId=useId()
  // Refusal, skipped/failed/saved verdicts and a completed transient answer
  // are quiet states. A selected strength answer keeps the existing heading
  // cue until the explicit Save, without targeting or activating its button.
  const cue=cueEnabled && !skipped && confirmed!==false && !busy && !status && (!(sweetness||(switchDoseOnly&&!durableSwitch)||(moccamaster&&!durableMocca))||!result)
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;selection.current={}}},[])
  useEffect(()=>{if(confirmed)heading.current?.focus();else if(skipped)reopen.current?.focus()},[confirmed,skipped])
  useEffect(()=>{if(separateGoal&&goalConfirmed&&!confirmed)conditionsHeading.current?.focus()},[separateGoal,goalConfirmed,confirmed])
  const reset=()=>{goalRef.current=false;setGoalConfirmed(false);selection.current={};setConfirmed(undefined);setResult(undefined);setAromaResult(undefined);setStatus(undefined)}
  const validate=()=>{if(onValidate())return true;reset();return false}
  async function save(){
    if(durableMachineSweetness&&!aromaResult||!onRecord||durableGoal&&!goalRef.current||!result||confirmed!==true||status==='saved'||pending.current||selection.current.confirmed!==true||selection.current.result!==result)return
    const selected=result,verdict=sweetness?(selected==='Больше'?'better':selected==='Меньше'?'worse':selected==='Так же'?'same':'unknown'):drynessChoices.find(([,label])=>label===selected)?.[0]
    if(!verdict)return
    pending.current=true;setBusy(true)
    try{
      const answer=await onRecord(verdict,()=>mounted.current&&pending.current&&(!durableGoal||goalRef.current)&&selection.current.confirmed===true&&selection.current.result===selected,aromaResult==='Сохранился'?'preserved':aromaResult==='Стал слабее'?'lost':'unknown')
      if(mounted.current){if(answer==='stale')reset();else setStatus(answer)}
    }finally{pending.current=false;if(mounted.current)setBusy(false)}
  }
  return <div ref={cueAnchor} className="taste-trial dryness-review" data-enso-cue={cue ? '' : undefined}>
    <LivingEnsoCue anchor={cueAnchor} stay enabled={cue} scene={`proposal:linked-review:${sweetness?'sweetness':'strength'}:${confirmed?'verdict':'conditions'}`} />
    {skipped ? <><p>Сравнение пропущено. Ничего не записано.</p><button ref={reopen} type="button" className="chip" onClick={()=>setSkipped(false)}>Сравнить снова</button></>
      : separateGoal&&!goalConfirmed ? <>
        <h3 id={headingId} data-enso-target={cue ? '' : undefined}>{manualSweetness?'В исходной чашке тоже хотел больше сладости?':'В исходной чашке тоже хотел меньше крепости?'}</h3>
        <div className="lotChips" role="group" aria-labelledby={headingId}>
          <button type="button" className="chip" onClick={()=>{if(!pending.current&&validate()){goalRef.current=true;setGoalConfirmed(true)}}}>Да, цель была той же</button>
          <button type="button" className="chip" onClick={()=>{reset();setSkipped(true)}}>Нет или не помню</button>
        </div>
      </> : confirmed!==true ? <>
        <h3 id={headingId} ref={separateGoal?conditionsHeading:undefined} tabIndex={separateGoal?-1:undefined} data-enso-target={cue ? '' : undefined}>{sweetness?'Сопоставимы ли чашки по сладости?':'Сопоставимы ли чашки по крепости?'}</h3>
        {switchGrind
          ? <p>Помол по плану {switchGrind[0]} → {switchGrind[1]}. Подтверди, что изменил только помол на той же кофемолке. Та же воронка и вода, сопоставимые проливы и работа клапана? Сравни чашки при похожей температуре. Фактическая температура и время контакта неизвестны.</p>
          : sweetnessDoseOnly
          ? <p>План {before} → {after} г. Цель подтверждена. Подтверди ту же кофеварку, режим, настройки, фактическую воду и сопоставимое приготовление обеих чашек. Изменилась только плановая доза. Профили фактической воды совпадают по записям, это не замер её состава. Температура и этапы подачи воды не измерены. Сравни напитки при похожей температуре.</p>
          : sweetness
          ? <p>План {before} → {after} °C. В исходной чашке тоже хотел больше сладости? Подтверди сопоставимое приготовление обеих чашек, равномерный слив и только одно изменение плановой температуры. {onRecord?'Фактическая вода записана, это не замер её состава.':'Нет точного подтверждённого контекста для сохранения. Оценка временная.'}</p>
          : switchDoseOnly
            ? <p>План {before} → {after} г. Цель подтверждена. Подтверди ту же воронку, кофемолку, помол, фактическую воду и сопоставимое выполнение шагов и клапана. Только доза изменилась. {switchWaterRecorded?(switchWaterConfirmed?'Профили фактической воды совпадают, это не замер её состава.':'Профили в старых записях совпадают, но их выбор не подтверждён. Оценка временная.'):'Фактическая вода не записана.'} {switchWaterConfirmed&&!switchGrindConfirmed?'Настройка помола не записана точно. Оценка временная. ':''}Таймер не измеряет время контакта воды с кофе.</p>
          : moccamaster
            ? <p>План {before} → {after} г. {durableMocca?'Цель подтверждена.':'В исходной чашке тоже хотел меньше крепости?'} Подтверди сопоставимое приготовление с той же кофеваркой, настройками и фактической водой и только одно изменение дозы. {moccamasterWaterRecorded?"Профили фактической воды совпадают, это не замер её состава.":"Фактическая вода не записана."} Таймер не измеряет этапы подачи или стекания.</p>
            : <p>План {before} → {after} г. В исходной чашке тоже хотел меньше крепости? Подтверди сопоставимое приготовление, равномерный слив и только одно изменение дозы.</p>}
        <div className="lotChips" role="group" aria-labelledby={headingId}>
          <button type="button" className="chip" onClick={()=>{if(!pending.current&&validate()){selection.current={confirmed:true};setConfirmed(true)}}}>Подтверждаю условия</button>
          <button type="button" className="chip" aria-pressed={confirmed===false} onClick={()=>{if(!pending.current&&validate()){selection.current={confirmed:false};setConfirmed(false);setResult(undefined);setStatus(undefined)}}}>Не могу подтвердить условия</button>
        </div>
        {confirmed===false&&<p>Условия не подтверждены. Сравнение не записано.</p>}
      </> : <>
        <button type="button" className="chip" disabled={busy} onClick={()=>{if(!pending.current)reset()}}>Условия подтверждены · Изменить</button>
        <h3 id={headingId} ref={heading} tabIndex={-1} data-enso-target={cue ? '' : undefined}>{sweetness?'Сладость':'Крепость'} по сравнению с исходной чашкой</h3>
        <div className="lotChips" role="group" aria-labelledby={headingId}>
          {strengthChoices.map(label=><button type="button" key={label} className={'chip'+(result===label?' on':'')} aria-pressed={result===label} disabled={busy||durableMachineSweetness&&status==='saved'} onClick={()=>{if(!pending.current&&validate()){selection.current={confirmed:true,result:label};setResult(label);setStatus(undefined)}}}>{label}</button>)}
        </div>
        {result&&<><p role="status">{result==='Не знаю'?(sweetness?'Сравнение сладости неясно.':'Сравнение крепости неясно.'):`По твоей оценке ${sweetness?'сладость':'крепость'}: ${result.toLowerCase()}.`} {status==='saved'?'Результат сохранён.':status==='uncertain'?'Сохранение этого ответа не подтверждено.':status==='conflict'?'Новый ответ не записан.':((switchDoseOnly&&!durableSwitch)||moccamaster&&!durableMocca||sweetness&&!onRecord)?'Оценка временная, не записана.':'Результат пока не сохранён.'} {switchGrind?'Не предлагаю новый помол автоматически.':sweetness&&!sweetnessDoseOnly?'Не предлагаю новую температуру автоматически.':'Не предлагаю новую дозу автоматически.'}</p>
          {manualSweetness&&(preserveAroma||durableMachineSweetness)&&<><h3 id={aromaHeadingId}>Аромат по сравнению с исходной чашкой</h3><p className="small">Если тебе нравился аромат исходной чашки, оцени его отдельно. Если не уверен, выбери «Не знаю».</p><div className="lotChips" role="group" aria-labelledby={aromaHeadingId}>{(['Сохранился','Стал слабее','Не знаю'] as const).map(value=><button type="button" className={'chip'+(aromaResult===value?' on':'')} key={value} aria-pressed={aromaResult===value} disabled={busy||status==='saved'} onClick={()=>{if(!pending.current&&validate()){setAromaResult(value);setStatus(undefined)}}}>{value}</button>)}</div>{aromaResult&&<p role="status">{aromaResult==='Не знаю'?'Сохранение аромата не подтверждено.':aromaResult==='Стал слабее'?'Аромат стал слабее по твоей оценке. Не считаю пару безусловным улучшением.':'По твоей оценке аромат сохранился. Это наблюдение по одной паре.'}</p>}</>}
          {onRecord&&(!durableMachineSweetness||aromaResult)&&<button type="button" className="btn dry-save" disabled={busy||status==='saved'} onClick={()=>void save()}>Сохранить результат</button>}</>}
      </>}
    {!skipped&&status!=='saved'&&<button type="button" className="chip" disabled={busy} onClick={()=>{if(!pending.current){reset();setSkipped(true)}}}>Не сравнивать сейчас</button>}
  </div>
}

// Dryness is a tactile goal, not a relabelled bitter verdict. Selection remains
// transient. Only the explicit Save delegates to the protected shared writer.
const drynessChoices=[['better','Меньше'],['same','Так же'],['worse','Больше'],['unknown','Не знаю']] as const
type DrySaveUIStatus='saved'|'conflict'|'uncertain'|'stale'
function DrynessReview({before,after,onValidate,onRecord}:{before:number;after:number;onValidate:()=>boolean;
  onRecord:(result:DryTemperatureOutcome['result'],stillSelected:()=>boolean)=>Promise<DrySaveUIStatus>}){
  const [confirmed,setConfirmed]=useState<boolean>()
  const [result,setResult]=useState<typeof drynessChoices[number][0]>()
  const [skipped,setSkipped]=useState(false)
  const [status,setStatus]=useState<DrySaveUIStatus>()
  const [busy,setBusy]=useState(false)
  const pending=useRef(false),mounted=useRef(false)
  const selection=useRef<{result?:DryTemperatureOutcome['result'];confirmed?:boolean}>({})
  const heading=useRef<HTMLHeadingElement>(null),reopen=useRef<HTMLButtonElement>(null),headingId=useId()
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;selection.current={}}},[])
  useEffect(()=>{if(confirmed===true)heading.current?.focus();else if(skipped)reopen.current?.focus()},[confirmed,skipped])
  const reset=()=>{selection.current={};setConfirmed(undefined);setResult(undefined);setStatus(undefined)}
  const validate=()=>{if(onValidate())return true;reset();return false}
  const confirm=()=>{if(!pending.current&&validate()){selection.current={confirmed:true};setConfirmed(true)}}
  const decline=()=>{if(!pending.current){selection.current={confirmed:false};setConfirmed(false);setResult(undefined);setStatus(undefined)}}
  const choose=(value:DryTemperatureOutcome['result'])=>{
    if(!pending.current&&validate()){selection.current={confirmed:true,result:value};setResult(value);setStatus(undefined)}
  }
  async function save(){
    if(!result||confirmed!==true||status==='saved'||pending.current||selection.current.confirmed!==true||selection.current.result!==result)return
    const selected=result
    pending.current=true;setBusy(true)
    try{
      const answer=await onRecord(selected,()=>mounted.current&&pending.current&&selection.current.confirmed===true&&selection.current.result===selected)
      if(mounted.current){if(answer==='stale')reset();else setStatus(answer)}
    }finally{pending.current=false;if(mounted.current)setBusy(false)}
  }
  return <div className="taste-trial dryness-review">
    {skipped ? <><p>Сравнение пропущено.</p><button ref={reopen} type="button" className="chip" onClick={()=>setSkipped(false)}>Сравнить снова</button></>
      : confirmed!==true ? <>
        <h3 id={headingId}>Сопоставимы ли чашки по сухости?</h3>
        <p>План {before} → {after} °C. В исходной чашке тоже хотел меньше сухости? Подтверди сопоставимое приготовление, равномерный слив и только одно изменение температуры.</p>
        <div className="lotChips" role="group" aria-labelledby={headingId}>
          <button type="button" className="chip" onClick={confirm}>Подтверждаю условия</button>
          <button type="button" className="chip" aria-pressed={confirmed===false} onClick={decline}>Не могу подтвердить условия</button>
        </div>
        {confirmed===false&&<p>Условия не подтверждены. Не считаю сравнение результатом.</p>}
      </> : <>
        <button type="button" className="chip" disabled={busy} onClick={()=>{if(!pending.current)reset()}}>Условия подтверждены · Изменить</button>
        <h3 id={headingId} ref={heading} tabIndex={-1}>Сухость по сравнению с исходной чашкой</h3>
        <div className="lotChips" role="group" aria-labelledby={headingId}>
          {drynessChoices.map(([value,label])=><button type="button" key={value} className={'chip'+(result===value?' on':'')} disabled={busy} aria-pressed={result===value} onClick={()=>choose(value)}>{label}</button>)}
        </div>
        {result&&<>
          <p role="status">{status==='saved'?'Результат сохранён.':status==='uncertain'?'Сохранение этого ответа не подтверждено.':status==='conflict'?'Новый ответ не записан.':'Этот ответ ещё не сохранён.'}</p>
          <button type="button" className="btn dry-save" disabled={busy||status==='saved'} onClick={()=>void save()}>Сохранить результат</button>
        </>}
      </>}
    {!skipped&&status!=='saved'&&<button type="button" className="chip" disabled={busy} onClick={()=>{if(!pending.current){reset();setSkipped(true)}}}>Не сравнивать сейчас</button>}
  </div>
}
