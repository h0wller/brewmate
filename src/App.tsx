import { RepeatNavigation, type RepeatPlan as EspressoPlan } from './extraction/espresso/repeatPlan'
import { LivingEnsoProvider, LivingEnsoDock } from './companion/LivingEnsoCue'
import { recipeBeanLabel, recipeSuggestion } from './recipeStart'
import { confirmedRoasterSource } from './beans/roasterPlan'
import { isSharedCopy, planOriginText } from './planOrigin'
import { selectSeries } from './brewlog/series'
import { isLinkedGrindTrial, isRepeatOf, linkSource, readDecision, trialSource, unfinishedTrials } from './brewlog/cupDecision'
import { PWAUpdatePrompt } from './pwa/PWAUpdatePrompt'
import { Icon } from './ui/shell/Icon'
import { ShareRecipe } from './coffeejson/ShareRecipe'
import './today.css'
import { StudyMasthead } from './StudyMasthead'
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { BeanProfile, BrewLog, GrinderProfile, LogDraft, Recipe } from './types'
import {
  assertLocalJournalWritable, assertCuppingWritable, CKEY, loadChecks, loadDeleted, loadLogs, loadRecipeListSnapshot, loadSessions,
  readJournalForBackup, readStoredBeans, readStoredDeleted, mutateStoredBean, deleteStoredBean, saveChecks, saveDeleted, saveRecipeListChange, saveSessions, uid,
  deleteJournalEntry, saveJournalChange, prependRepeatedRecipe, canRepeatStoredPlan,
} from './storage'
import { assertGrindChecksWritable, capChecks, GRIND_CHECKS_KEY, loadPhotoProfiles } from './grind/store'
import { METHODS, type MethodKey } from './beans/engine'
import { loadDialInProfiles } from './beans/dialInProfile'
import { createBeanEditQueue } from './beans/editQueue'
import type { BeanEditState } from './beans/editQueue'
import { canUseJournalMutation, withBeanRecipeCreation, withJournalMutation } from './journalMutation'
import { hasNoStoredExtractionRecords } from './extraction/storedHistoryReader'
import { sanitizeData, stableJson, stamp } from './sync/merge'
import { StorageWarning } from './StorageWarning'
import type { Tombstones } from './sync/merge'
import { BrewTimer } from './BrewTimer'
import { RecipeEditor } from './RecipeEditor'
import { FirstBrewCard } from './FirstBrewCard'
import { checkPreparedV60Open, PreparedV60Card, selectPreparedV60 } from './ui/shell/PreparedV60Card'
import { readPreparedV60SessionPresence } from './ui/shell/preparedV60SessionPresence'
import { isWaterTdsBand, WATER_TDS_BAND_LABEL } from './water/tds'
import { MixInstruction } from './water/MixInstruction'
import { describeWater, waterSnapshot, type WaterSnapshot } from './water/profiles'
import { repeatWaterContext } from './brewlog/repeatWater'
import { RepeatWaterDialog } from './RepeatWaterDialog'
import { RepeatDoseDialog } from './RepeatDoseDialog'
import { readRepeatDoseContext, doseChoiceStillCurrent, type RepeatDoseContext, type RepeatDoseChoice } from './brewlog/repeatDose'
import { CuppingList } from './CuppingList'
import { CuppingSessionView } from './CuppingSession'
import { BeansList } from './BeansList'
import { BeanView } from './BeanView'
import { selectRoasterPlan, type RoasterPlan } from './beans/roasterPlan'
import { selectSameLotPlan, type SameLotContext, type SameLotPlan } from './beans/sameLotPlan'
import { TodayBagEntry } from './ui/shell/TodayBagEntry'
import { TodayFocus } from './ui/shell/TodayFocus'
import { readPackageLabel, type PackageLabel } from './ai/packageLabel'
import type { BeanRecipeSelection } from './companion/types'
import { beanSelectionFor } from './companion/selection'
import { SyncSettings } from './SyncSettings'
import { createSettingsOperationOwner } from './settingsOperation'
import { SettingsOperationStatus } from './SettingsOperationStatus'
import { PairPage } from './PairPage'
import type { AppData } from './sync/merge'
import { JournalList, type JournalViewState } from './JournalList'
import { LogView } from './LogView'
import { loadSyncConfig } from './sync/sync'
import { GrinderSettings } from './GrinderSettings'
import { GrindHelp } from './GrindHelp'
import { AISettings } from './AISettings'
import { loadAIConfig } from './ai/client'
import { formatGrind, hasHiddenGrindFieldsInObject, sameGrinderProfile } from './grinders/grind'
import { assertProfileWritable, GRINDER_KEY, loadProfile, saveProfile } from './grinders/profile'
import { recipeGrindView } from './grinders/recipeSetting'
import { formatRoute, shellSectionOf } from './route'
import { WeeklySummary } from './ui/shell/WeeklySummary'
import { LiveNavigation, LabHome } from './ui/shell/LiveNavigation'
import type { Route } from './route'
import { getAcceptedNavigationKind, goBack, navigate, useRoute } from './useRoute'
import { LazyVisionBench } from './LazyVisionBench'
import { EnsoGuidance, beanHint, seedHint, cupHint } from './companion/EnsoGuidance'
import { activeBrewSessionKey, clearActiveBrewSession, getActiveBrewSessionStatus, inspectActiveBrewSession } from './brewlog/activeSession'
import { createBrewLogProvenance } from './brewlog/provenance'
import { savedDraftMatches } from './brewlog/savedDraftMatch'
import { carryLogGrindSource } from './brewlog/grindSource'
import { planValue, repeatPlanFromLog, repeatPlanWithDose, type RepeatPlan } from './brewlog/repeatPlan'
import { hasHiddenGrindFields, recipeSaveFailure, type RecipeListSnapshot, type RecipeSaveIntent, type RecipeSaveFailure } from './recipeListStorage'
import { reportStorageError } from './storageError'
import { useConfirmedSection } from './useConfirmedSection'

const RoomEntry = lazy(() => import('./cupping/RoomLobbyView').then(module => ({default:module.RoomEntry})))

/* Запись по ссылке не найдена (удалена или ссылка устарела) */
function NotFound({ to, label }: { to: Route; label: string }) {
  return (
    <div>
      <button className="back" onClick={() => navigate(to, { replace: true })}>← {label}</button>
      <div className="small">Такой записи нет — возможно, она удалена.</div>
    </div>
  )
}

/* Only explicitly requested non-journal deletions can be retried by
   journal deletion. Do not infer pending intent from a whole React snapshot. */
function acknowledgeDeletionIntents(pending: Map<string, number>, saved: Tombstones): void {
  for (const [id, timestamp] of pending) {
    if (Object.hasOwn(saved, id) && saved[id] >= timestamp) pending.delete(id)
  }
}

type BeanRecipeDraft = { bean: BeanProfile; plan: Recipe; profile: GrinderProfile }

type SameLotRepeatGuard = { bean: BeanProfile; context: SameLotContext; displayed: SameLotPlan }
type RepeatWaterChoiceRequest = {
  log: BrewLog; plan: RepeatPlan; seriesFrom?: BrewLog; sameLot?: SameLotRepeatGuard
  routeKey: string; originHash: string
  planned: WaterSnapshot; actual: WaterSnapshot; target: boolean; doseChoice?: RepeatDoseChoice
}
type RepeatDoseChoiceRequest = { log: BrewLog; plan: RepeatPlan; seriesFrom?: BrewLog; sameLot?: SameLotRepeatGuard; routeKey: string; originHash: string; context: Exclude<RepeatDoseContext,{kind:'none'}> }

export default function App() {
  const [settingsOperation] = useState(createSettingsOperationOwner)
  const route = useRoute()
  const [espressoPlan, setEspressoPlan] = useState<EspressoPlan|null>(null)
  useEffect(() => {
    if (route.name === 'lab' && route.tool === 'espresso') return () => setEspressoPlan(null)
  }, [route])
  const recipesHeading = useRef<HTMLHeadingElement>(null)
  const focusRecipes = useRef(false)
  const [expandedComparison, setExpandedComparison] = useState<string>()
  const [journalView, setJournalView] = useState<JournalViewState | null>(null)
  const [prebrewBlocked, setPrebrewBlocked] = useState(false)
  useEffect(() => {
    if (route.name !== 'brew') setPrebrewBlocked(false)
  }, [route.name])
  const [recipeSnapshot, setRecipeSnapshot] = useState(loadRecipeListSnapshot)
  const [recipeFeedback,setRecipeFeedback] = useState('')
  const recipes = recipeSnapshot.recipes
  const rawRecipes = recipeSnapshot.raw
  const recipesAreEmpty = rawRecipes === null ||
    (typeof rawRecipes === 'string' && /^\[\s*\]$/.test(rawRecipes.trim()))
  const recipesUnavailable = recipes.length === 0 && !recipesAreEmpty
  const openBrew = () => {
    // Refresh before listing recipes changed in another tab.
    setRecipeSnapshot(loadRecipeListSnapshot())
    if (route.name === 'recipes') recipesHeading.current?.focus()
    else {
      focusRecipes.current = true
      navigate({ name: 'recipes' })
    }
  }
  const cupPreflight = useRef<(() => string | undefined) | null>(null)
  const repeatDestination = useRef<string | null>(null)
  const routeKey = formatRoute(route)
  // A new brew should begin at its own controls, not inherit the scroll
  // position of the pack or the previous cup (WebKit retains it across hashes).
  useLayoutEffect(() => {
    if (route.name !== 'timer' || getAcceptedNavigationKind() !== 'internal' ||
        !document.querySelector('.guided-timer-page')) return
    window.scrollTo(0, 0)
    const frame = requestAnimationFrame(() => window.scrollTo(0, 0))
    return () => cancelAnimationFrame(frame)
  }, [route.name, routeKey])
  const [repeatWaterChoice, setRepeatWaterChoice] = useState<RepeatWaterChoiceRequest>()
  const repeatWaterRequest = useRef<RepeatWaterChoiceRequest | undefined>(undefined)
  // Discard the pending choice only when leaving its originating route.
  const [repeatDoseChoice,setRepeatDoseChoice]=useState<RepeatDoseChoiceRequest>()
  const repeatDoseRequest=useRef<RepeatDoseChoiceRequest | undefined>(undefined)
  useEffect(() => () => { repeatWaterRequest.current = undefined; setRepeatWaterChoice(undefined);repeatDoseRequest.current=undefined;setRepeatDoseChoice(undefined) }, [routeKey])
  const prebrewDestination = useRef<string | null>(null)
  // Persist local changes before publishing the next projection. A rejected
  // stale snapshot must not navigate away or publish deletion intent.
  const saveRecipeChange = (next: Recipe[], favoriteId?: string): boolean => {
    const saved = saveRecipeListChange(recipeSnapshot, next, favoriteId)
    if (!saved) return false
    setRecipeSnapshot(saved)
    return true
  }

  const sessionStore = useConfirmedSection(CKEY, loadSessions, assertCuppingWritable, saveSessions)
  const sessions = sessionStore.value

  const [beanState, setBeanState] = useState<BeanEditState>(() => {
    try { return { beans: readStoredBeans(), pending: 0, saving: false, error: null } }
    catch {
      return { beans: [], pending: 0, saving: false, error: 'Данные зерна не удалось прочитать безопасно. Исходные данные не изменены.' }
    }
  })
  const [beanQueue] = useState(() => createBeanEditQueue(beanState.beans, {
    withLock: withJournalMutation,
    commit: (expected, bean) => mutateStoredBean({ kind: 'edit', expected, bean }),
    onState: setBeanState,
  }))
  // Only the editor renders optimistic drafts; other consumers receive acknowledged records.
  const beans = beanQueue.confirmedRecords()
  const beanWritesPending = beanState.pending > 0 || beanState.saving
  const [firstBagBeanId, setFirstBagBeanId] = useState<string | null>(null)
  const [firstBagOrigin, setFirstBagOrigin] = useState<'brew' | 'beans'>('brew')
  const [starterDraft, setStarterDraft] = useState<BeanRecipeDraft>()
  const starterDraftRef = useRef<BeanRecipeDraft | undefined>(undefined)
  useLayoutEffect(() => {
    // Invalidate this exact seed on every exit, even while its save awaits a lock.
    if (route.name === 'edit' && !route.id && !route.preset && starterDraft) return () => {
      if (starterDraftRef.current === starterDraft) {
        starterDraftRef.current = undefined
        setStarterDraft(undefined)
      }
    }
  }, [route, starterDraft])
  const inFirstBag = route.name === 'bean' && route.id === firstBagBeanId
  const section = inFirstBag && firstBagOrigin === 'brew' ? 'today' : shellSectionOf(route)
  const [beanCommandError, setBeanCommandError] = useState('')
  const beanRecipeWritePending = useRef(false)
  const [beanRecipeSelection, setBeanRecipeSelection] = useState<BeanRecipeSelection | null>(null)

  /* «Моя кофемолка» — настройка этого устройства, в синхронизацию пока не входит */
  const profileStore = useConfirmedSection(GRINDER_KEY, loadProfile, assertProfileWritable, saveProfile)
  const profile = profileStore.value

  const [logs, setLogs] = useState<BrewLog[]>(loadLogs)
  // Reading must not replay a possibly stale journal snapshot. Every writer
  // persists first; still surface protected/unreadable content on startup.
  useEffect(() => {
    try { assertLocalJournalWritable() }
    catch (error) { reportStorageError('brewmate.logs.v1', error) }
  }, [])

  /* замеры помола: входят в копию и синхронизацию, как журнал */
  const grindStore = useConfirmedSection(GRIND_CHECKS_KEY, loadChecks, assertGrindChecksWritable, saveChecks,
    checks => JSON.stringify(capChecks(checks)))
  const grindChecks = grindStore.value

  /* метки удалений: без них синхронизация вернёт удалённое обратно */
  const [deleted, setDeleted] = useState<Tombstones>(loadDeleted)
  const savedDeleted = useRef<Tombstones | null>(null)
  const pendingUnrelatedDeletes = useRef(new Map<string, number>())
  useEffect(() => {
    if (savedDeleted.current === deleted || !pendingUnrelatedDeletes.current.size) return
    // Do not write a stale full map on mount, hydration or another tab's delete.
    try {
      const current = new Map(Object.entries(readStoredDeleted()))
      for (const [id, at] of pendingUnrelatedDeletes.current) current.set(id, Math.max(current.get(id) ?? 0, at))
      const next = Object.fromEntries(current)
      if (saveDeleted(next)) {
        savedDeleted.current = next
        acknowledgeDeletionIntents(pendingUnrelatedDeletes.current, next)
        setDeleted(next)
      }
    } catch (error) { reportStorageError('brewmate.deleted.v1', error) }
  }, [deleted])
  const publishSavedDeleted = (next: Tombstones) => {
    acknowledgeDeletionIntents(pendingUnrelatedDeletes.current, next)
    savedDeleted.current = next
    setDeleted(next)
  }
  /* Общий вход после объединения журналов (ручная синхронизация, импорт, QR-обмен) */
  const applyMergedData = (d: AppData) => {
    // Разделы уже сохранены до onMerged: публикуем только подтверждённые байты.
    sessionStore.adopt(d.sessions)
    grindStore.adopt(d.grindChecks)
    setRecipeSnapshot({ recipes: d.recipes, raw: JSON.stringify(d.recipes) })
    beanQueue.replace(d.beans)
    setLogs(d.logs); publishSavedDeleted(d.deleted)
  }
  const assertBeansIdle = () => {
    const state = beanQueue.state()
    if (state.pending || state.saving) throw new Error('Сначала сохрани или отмени правку зерна.')
  }
  const markDeleted = (id: string) => {
    const timestamp = Math.max(Date.now(), pendingUnrelatedDeletes.current.get(id) ?? 0)
    pendingUnrelatedDeletes.current.set(id, timestamp)
    setDeleted(d => ({ ...d, [id]: Math.max(Object.hasOwn(d, id) ? d[id] : 0, timestamp) }))
  }

  const upsertRecipe = (r: Recipe, intent: RecipeSaveIntent = 'normal', expected: RecipeListSnapshot = recipeSnapshot): boolean | RecipeSaveFailure => {
    const failure = (): RecipeSaveFailure => {
      try { return recipeSaveFailure(expected, loadRecipeListSnapshot(), r.id, readStoredDeleted(), r.createdAt) }
      catch { return { kind: 'unreadable', message: 'Не удалось прочитать исходные данные. Правки остались в форме.' } }
    }
    const problem = failure()
    if (problem.kind === 'unreadable') return problem
    if (intent === 'normal' && problem.kind !== 'storage') return problem
    if (intent === 'rebase' && problem.kind !== 'other' && problem.kind !== 'storage') return problem
    // Explicit copy never writes the conflicted/deleted ID.
    if (intent === 'copy' && problem.kind !== 'conflict' && problem.kind !== 'deleted') return problem
    const basis = intent === 'normal' ? expected : loadRecipeListSnapshot()
    // Re-check the target against the exact basis being written, not a prior read.
    if (intent === 'rebase') {
      try {
        const checked = recipeSaveFailure(expected, basis, r.id, readStoredDeleted(), r.createdAt)
        if (checked.kind !== 'other' && checked.kind !== 'storage') return checked
      } catch { return {kind:'unreadable',message:'Не удалось прочитать метки удаления. Правки остались в форме.'} }
    }
    const value = stamp(intent === 'copy' ? { ...r, id: uid(), createdAt: Date.now(), favorite: undefined } : r)
    if (intent === 'copy' && basis.recipes.some(x => x.id === value.id)) return {kind:'conflict',message:'Не удалось создать отдельный идентификатор. Повторите.'}
    const next = basis.recipes.some(x => x.id === value.id) ? basis.recipes.map(x => x.id === value.id ? value : x) : [value, ...basis.recipes]
    const saved = saveRecipeListChange(basis, next)
    if (!saved) return failure()
    setRecipeSnapshot(saved)
    navigate(isSharedCopy(value) ? { name: 'timer', id: value.id } : { name: 'recipes' },
      { replace: true, recipeWriteConfirmed: true })
    return true
  }
  const saveRepeatedRecipe = (log: BrewLog, plan: RepeatPlan, seriesFrom?: BrewLog, sameLot?: SameLotRepeatGuard): string | undefined => {
    if (cupPreflight.current?.()) return
    if (repeatDestination.current || repeatWaterRequest.current || repeatDoseRequest.current) return
    const dose=readRepeatDoseContext(log)
    if(dose.kind!=='none'){
      if(!canRepeatStoredPlan(log))return 'Исходная чашка изменилась. Откройте её заново перед повтором.'
      const request={log,plan,seriesFrom,sameLot,routeKey,originHash:window.location.hash,context:dose}
      repeatDoseRequest.current=request;setRepeatDoseChoice(request)
      return
    }
    return continueRepeatedRecipe(log,plan,seriesFrom,sameLot)
  }
  const continueRepeatedRecipe=(log:BrewLog,plan:RepeatPlan,seriesFrom?:BrewLog,sameLot?:SameLotRepeatGuard,doseChoice?:RepeatDoseChoice):string|undefined=>{
    const water = repeatWaterContext(log)
    if (water.kind === 'different') {
      if (!canRepeatStoredPlan(log)) return 'Исходная чашка изменилась. Откройте её заново перед повтором.'
      const request = { log, plan, seriesFrom, sameLot, routeKey, originHash: window.location.hash, planned: water.planned, actual: water.actual, target: water.target, doseChoice }
      repeatWaterRequest.current = request
      setRepeatWaterChoice(request)
      return
    }
    return commitRepeatedRecipe(log, plan, water.planned ?? water.actual, seriesFrom,doseChoice)
  }
  const commitRepeatedRecipe = (log: BrewLog, plan: RepeatPlan, waterPlan: WaterSnapshot | undefined, seriesFrom?: BrewLog,doseChoice?:RepeatDoseChoice): string | undefined => {
    // The water choice may have outlived the initial check.
    const blocked = cupPreflight.current?.()
    if (blocked) return blocked
    if (repeatDestination.current) return
    if (seriesFrom) {
      // A verdict, water record or link can change in another tab without changing the recipe.
      try {
        const markers = readStoredDeleted()
        const entries = readJournalForBackup().entries
        const current = entries?.filter(row => row && (!Object.hasOwn(markers, row.id) || markers[row.id] < (row.updatedAt ?? 0)))
        const from = current?.find(row => row.id === seriesFrom.id && row.createdAt === seriesFrom.createdAt)
        const series = current && from && selectSeries(from, current)
        const candidate = series?.candidate ?? series?.choices?.find(choice => choice.log.id === log.id)?.log
        if (!candidate || candidate.id !== log.id || candidate.createdAt !== log.createdAt ||
            stableJson(candidate.waterSnapshot) !== stableJson(log.waterSnapshot)) {
          return 'Серия изменилась. Откройте её заново перед повтором.'
        }
      } catch {
        return 'Не удалось проверить серию. Обновите журнал перед повтором.'
      }
    }
    // A selection may have stayed open while another tab changed the original.
    // Refuse before creating a link; the writer also rechecks persisted source.
    if (!canRepeatStoredPlan(log)) return 'Не удалось подтвердить сохранённый помол или план записи. Обновите экран перед повтором.'
    if(!doseChoiceStillCurrent(log,readRepeatDoseContext(log),doseChoice)||doseChoice&&plan.doseG!==doseChoice.chosen)return 'Замеры дозы изменились. Откройте чашку заново перед повтором.'
    // A repeat is a new plan, not a trial or confirmation of today's actual water.
    const effectivePlan = { ...plan, waterPlan }
    const recipe = stamp({ ...effectivePlan, id: uid(), createdAt: Date.now() })
    const canReuseRepeat = plan.method === 'v60' || plan.method === 'hario-switch'
    // Machine repeats need source lineage, not V60/Switch recipe reuse.
    const linked = canReuseRepeat || plan.method === 'moccamaster'
    const unlink = linked ? linkSource(recipe.id, log, 'repeat') : undefined
    if (unlink === false) return 'Не удалось связать план с исходной чашкой. Проверьте хранилище.'
    const reuseSavedSwitch = plan.method === 'hario-switch' && readDecision(log) === 'Повторить'
    const reuse = canReuseRepeat ? (existing: Recipe) => {
      if (plan.method === 'hario-switch') {
        // Keep explicit “Создать рецепт” separate from reopening an already saved favourite plan.
        if (!(reuseSavedSwitch && existing.id === log.recipeId) && !isRepeatOf(existing.id, log)) return false
        const saved = repeatPlanFromLog(existing)
        return !!saved && stableJson({ ...saved, title: plan.title }) === stableJson(effectivePlan)
      }
      return isRepeatOf(existing.id, log) && stableJson({
        ...existing, title: recipe.title, id: recipe.id, createdAt: recipe.createdAt, updatedAt: recipe.updatedAt,
        favorite: seriesFrom ? undefined : existing.favorite,
      }) === stableJson(recipe)
    } : undefined
    const result = prependRepeatedRecipe(recipe, log, deleted, pendingUnrelatedDeletes.current, reuse)
    if ('error' in result) {
      unlink?.()
      return result.error
    }
    if (plan.method === 'hario-switch' && result.recipeId !== recipe.id) {
      const session = inspectActiveBrewSession(window.localStorage, result.recipeId)
      if (session.kind !== 'none') {
        unlink?.()
        return session.kind === 'present'
          ? 'Сначала завершите начатое заваривание в этом рецепте или сбросьте таймер.'
          : 'Не удалось проверить таймер. Повтор не открыт.'
      }
    }
    // Publish the confirmed deletion map alongside the fresh recipes. Do not
    // re-write either key through an effect or acknowledge unconfirmed intent.
    publishSavedDeleted(result.deleted)
    setRecipeSnapshot({ recipes: result.recipes, raw: result.raw })
    if (result.recipeId !== recipe.id) unlink?.()
    repeatDestination.current = result.recipeId
    navigate({ name: 'timer', id: result.recipeId })
  }
  const delRecipe = (id: string, expected: RecipeListSnapshot = recipeSnapshot): boolean => {
    const saved = saveRecipeListChange(expected, expected.recipes.filter(x => x.id !== id))
    if (!saved) return false
    setRecipeSnapshot(saved)
    try { clearActiveBrewSession(window.localStorage, id) }
    catch (error) { reportStorageError('brewmate.active-brew.v1', error) }
    markDeleted(id)
    navigate({ name: 'recipes' }, { replace: true, recipeWriteConfirmed: true })
    return true
  }

  /* таймер → запись в журнал → экран записи (там оценка, зерно, заметки) */
  const addLog = (d: LogDraft, entryId?: string): boolean => {
    if (entryId) {
      try {
        const { entries } = readJournalForBackup()
        if (!entries || Object.hasOwn(readStoredDeleted(), entryId)) return false
        const matches = entries.filter(cup => cup?.id === entryId)
        if (matches.length) {
          if (matches.length !== 1 || !savedDraftMatches(matches[0], d)) return false
          navigate({ name: 'entry', id: entryId })
          return true
        }
      } catch (error) {
        reportStorageError('brewmate.logs.v1', error)
        return false
      }
    }
    const now = Date.now()
    const beanName = beans.find(bean => bean.id === d.beanId)?.name
    const draft: BrewLog = {
      ...d,
      ...(typeof beanName === 'string' && beanName.trim() ? { beanName } : {}),
      id: entryId ?? uid(),
      startedAt: now - d.durationS * 1000,
      createdAt: now,
    }
    const l: BrewLog = stamp({
      ...draft,
      provenance: createBrewLogProvenance(draft, now),
    })
    const nextLogs = [l, ...logs]
    if (!saveJournalChange(logs, nextLogs)) return false
    setLogs(nextLogs)
    navigate({ name: 'entry', id: l.id })
    return true
  }
  const changeLog = (updated: BrewLog): boolean => {
    const previous = logs.find(log => log.id === updated.id)
    if (!previous) return false
    const edited = stamp(updated)
    const saved = previous.grind === edited.grind ? carryLogGrindSource(previous, edited) : edited
    const next = logs.map(log => log === previous ? saved : log)
    if (!saveJournalChange(logs, next)) return false
    setLogs(next)
    return true
  }
  const delLog = async (id: string): Promise<boolean> => {
    const commit = () => {
      const result = deleteJournalEntry(logs, id, Date.now(), pendingUnrelatedDeletes.current)
      if (result.status === 'failed') return false
      // A marker may be committed even when removing the entry fails.
      publishSavedDeleted(result.deleted)
      if (result.status === 'marker_only') return false
      setLogs(result.logs)
      return true
    }
    try {
      if (canUseJournalMutation()) return await withJournalMutation(commit)
      // Preserve the pre-measurement path only when there is no sidecar to protect.
      if (hasNoStoredExtractionRecords()) return commit()
      throw new Error('Безопасное удаление недоступно: на устройстве есть замеры или их не удалось проверить.')
    } catch (error) {
      reportStorageError('brewmate.logs.v1', error)
      return false
    }
  }

  const createBean = async (label: PackageLabel, select?: (id: string) => void): Promise<boolean> => {
    setBeanCommandError('')
    const originHash = window.location.hash
    try {
      const input = readPackageLabel(label)
      if (!input?.name) return false
      const id = await withJournalMutation(() => {
        if (window.location.hash !== originHash) return null
        if (beanQueue.state().pending || beanQueue.state().saving) throw new Error('Сначала сохрани или отмени правку зерна.')
        const bean: BeanProfile = {
          id: uid(), name: input.name, createdAt: Date.now(),
          ...(input?.origin ? { origin: input.origin } : {}),
          ...(input?.variety ? { variety: input.variety } : {}),
          ...(input?.elevationM ? { elevationM: input.elevationM } : {}),
          ...(input?.notes ? { notes: input.notes } : {}),
          ...(input?.process ? { process: input.process } : {}),
          ...(input?.roastLevel ? { roastLevel: input.roastLevel } : {}),
          ...(input?.roastDate ? { roastDate: input.roastDate } : {}),
        }
        const result = mutateStoredBean({ kind: 'create', bean })
        if ('error' in result) throw new Error(result.error)
        beanQueue.replace(result.beans)
        return bean.id
      })
      if (id && window.location.hash === originHash) {
        if (select) {
          select(id)
          return true
        }
        setFirstBagOrigin(route.name === 'beans' ? 'beans' : 'brew')
        setFirstBagBeanId(id)
        navigate({ name: 'bean', id })
        return true
      }
      return false
    } catch (error) {
      if (window.location.hash === originHash) setBeanCommandError(error instanceof Error ? error.message : String(error))
      return false
    }
  }
  const deleteBean = async (id: string) => {
    setBeanCommandError('')
    const expected = beans.find(bean => bean.id === id)
    if (!expected) return
    try {
      await withJournalMutation(() => {
        if (beanQueue.state().pending || beanQueue.state().saving) throw new Error('Сначала сохрани или отмени правку зерна.')
        const result = deleteStoredBean(expected, Date.now())
        if (result.status === 'failed') throw new Error('Зерно не удалено: запись изменилась или хранилище недоступно.')
        publishSavedDeleted(result.deleted)
        if (result.status === 'marker_only') throw new Error('Метка сохранена, но зерно пока не удалено. Повтори удаление.')
        beanQueue.replace(result.beans)
      })
    } catch (error) { setBeanCommandError(error instanceof Error ? error.message : String(error)) }
  }
  const checkBeanRecipeSource = (expected: BeanProfile) => {
    assertBeansIdle()
    const currentBeans = readStoredBeans()
    const current = currentBeans.find(bean => bean.id === expected.id)
    if (!current || Object.hasOwn(readStoredDeleted(), expected.id)) return 'removed'
    if (stableJson(current) !== stableJson(expected)) return 'changed'
    return 'current'
  }
  const checkBeanRecipeProfile = (expected: GrinderProfile) => {
    assertProfileWritable()
    if (stableJson(loadProfile()) !== stableJson(expected)) {
      throw new Error('Кофемолка или калибровка изменилась. Открой карточку зерна заново.')
    }
  }
  const openBeanRecipeDraft = (bean: BeanProfile, plan: Recipe) => {
    setBeanCommandError('')
    try {
      const source = checkBeanRecipeSource(bean)
      if (source === 'removed') {
        beanQueue.replace(readStoredBeans().filter(item => item.id !== bean.id))
        navigate({ name: 'beans' })
        setBeanCommandError('Это зерно удалено. Рецепт не создан.')
        return
      }
      if (source === 'changed') {
        beanQueue.replace(readStoredBeans())
        throw new Error('Зерно изменилось в другой вкладке. Карточка обновлена. Проверь настройки и снова нажми «Создать рецепт».')
      }
      checkBeanRecipeProfile(profile)
      const draft = { bean, plan, profile }
      starterDraftRef.current = draft
      setStarterDraft(draft)
      navigate({ name: 'edit' })
    } catch (error) { setBeanCommandError(error instanceof Error ? error.message : String(error)) }
  }
  const saveBeanRecipeDraft = async (draft: BeanRecipeDraft, recipe: Recipe, intent: RecipeSaveIntent = 'normal', expected: RecipeListSnapshot = recipeSnapshot): Promise<boolean | RecipeSaveFailure> => {
    const refused = (message: string): RecipeSaveFailure => ({ kind: 'storage', message })
    if (beanRecipeWritePending.current) return refused('Рецепт уже сохраняется. Повторите попытку после завершения.')
    const originHash = window.location.hash
    const selected = recipe.beanId ? beans.find(bean => bean.id === recipe.beanId) : undefined
    beanRecipeWritePending.current = true
    try {
      return await withBeanRecipeCreation(() => {
        if (window.location.hash !== originHash || starterDraftRef.current !== draft) return false
        if (recipe.id !== draft.plan.id || expected.recipes.some(row => row.id === recipe.id)) {
          return refused('Идентификатор нового рецепта уже существует. Открой карточку зерна заново.')
        }
        const source = checkBeanRecipeSource(draft.bean)
        if (source !== 'current') return refused('Исходное зерно изменилось или удалено. Открой карточку зерна заново. Правки остались в форме.')
        if (recipe.beanId && (!selected || checkBeanRecipeSource(selected) !== 'current')) {
          return refused('Выбранное зерно изменилось или удалено. Правки остались в форме.')
        }
        checkBeanRecipeProfile(draft.profile)
        return upsertRecipe(recipe, intent, expected)
      })
    } catch (error) {
      return refused(error instanceof Error ? error.message : String(error))
    } finally { beanRecipeWritePending.current = false }
  }
  const brewRecipeFromBean = async (expected: BeanProfile, recipe: Recipe) => {
    if (beanRecipeWritePending.current) return
    const originHash = window.location.hash
    setBeanCommandError('')
    beanRecipeWritePending.current = true
    try {
      const result = await withBeanRecipeCreation(() => {
        if (window.location.hash !== originHash) return 'abandoned'
        const state = beanQueue.state()
        if (state.pending || state.saving) throw new Error('Сначала сохрани или отмени правку зерна.')
        const currentBeans = readStoredBeans()
        const current = currentBeans.find(bean => bean.id === expected.id)
        if (!current || Object.hasOwn(readStoredDeleted(), expected.id)) {
          beanQueue.replace(currentBeans.filter(bean => bean.id !== expected.id))
          return 'removed'
        }
        if (stableJson(current) !== stableJson(expected)) {
          beanQueue.replace(currentBeans)
          throw new Error('Зерно изменилось в другой вкладке. Карточка обновлена. Проверь настройки и снова нажми «Создать рецепт».')
        }
        // A new recipe does not depend on the card's old recipe list. Add it
        // to the current list under the lock without rewriting existing rows.
        const latest = loadRecipeListSnapshot()
        const saved = saveRecipeListChange(latest, [stamp(recipe), ...latest.recipes])
        if (!saved) throw new Error('Рецепт не сохранён. Проверь хранилище и повтори попытку.')
        setRecipeSnapshot(saved)
        return 'saved'
      })
      if (window.location.hash !== originHash) return
      if (result === 'saved') {
        prebrewDestination.current = recipe.id
        navigate({ name: 'timer', id: recipe.id })
      }
      if (result === 'removed') {
        navigate({ name: 'beans' })
        setBeanCommandError('Это зерно удалено. Рецепт не создан.')
      }
    } catch (error) {
      if (window.location.hash === originHash) setBeanCommandError(error instanceof Error ? error.message : String(error))
    } finally { beanRecipeWritePending.current = false }
  }
  const verifySameLot = ({ bean, context, displayed }: SameLotRepeatGuard) => {
    const localBean = beanQueue.state()
    const current = readStoredBeans().find(item => item.id === bean.id)
    const markers = readStoredDeleted()
    if (localBean.pending || localBean.saving || !current ||
        Object.hasOwn(markers, bean.id) || stableJson(current) !== stableJson(bean)) {
      throw new Error('Партия изменилась. Открой карточку заново перед повтором.')
    }
    const entries = readJournalForBackup().entries
    if (!entries) throw new Error('Не удалось проверить сохранённые чашки.')
    const live = entries.filter(log => log && (!Object.hasOwn(markers, log.id) || markers[log.id] < (log.updatedAt ?? 0)))
    const selected = selectSameLotPlan(live, { ...context, grinder: loadProfile().grinder }, readDecision)
    if (!selected || selected.log.id !== displayed.log.id || selected.log.createdAt !== displayed.log.createdAt ||
        selected.evidence !== displayed.evidence || stableJson(selected.plan) !== stableJson(displayed.plan)) {
      throw new Error('Чашка или настройки изменились. Открой карточку заново перед повтором.')
    }
    return selected
  }
  const repeatSameLot = async (bean: BeanProfile, context: SameLotContext, displayed: SameLotPlan) => {
    if (beanRecipeWritePending.current) return
    const originHash = window.location.hash
    setBeanCommandError('')
    beanRecipeWritePending.current = true
    try {
      await withBeanRecipeCreation(() => {
        if (window.location.hash !== originHash) return
        const guard = { bean, context, displayed }
        const selected = verifySameLot(guard)
        const error = saveRepeatedRecipe(selected.log, selected.plan, undefined, guard)
        if (error) throw new Error(error)
      })
    } catch (error) {
      if (window.location.hash === originHash) setBeanCommandError(error instanceof Error ? error.message : String(error))
    } finally { beanRecipeWritePending.current = false }
  }
  const dismissRepeatDose=(request:RepeatDoseChoiceRequest)=>{
    if(repeatDoseRequest.current!==request)return
    repeatDoseRequest.current=undefined;setRepeatDoseChoice(undefined)
  }
  const chooseRepeatDose=(request:RepeatDoseChoiceRequest,dose:number)=>{
    const stillCurrent=()=>repeatDoseRequest.current===request&&window.location.hash===request.originHash
    if(!stillCurrent())return 'Экран изменился. Откройте чашку заново.'
    const choice={planned:request.plan.doseG,chosen:dose,witness:request.context.witness}
    const proceed=(log:BrewLog,plan:RepeatPlan)=>{
      if(!stillCurrent()||!canRepeatStoredPlan(log)||!doseChoiceStillCurrent(log,readRepeatDoseContext(log),choice))return 'Исходная чашка или замеры дозы изменились. Откройте чашку заново перед повтором.'
      return continueRepeatedRecipe(log,repeatPlanWithDose(plan,dose),request.seriesFrom,request.sameLot,choice)
    }
    if(!request.sameLot)return proceed(request.log,request.plan)
    const guard=request.sameLot
    return withBeanRecipeCreation(()=>{const selected=verifySameLot(guard);return proceed(selected.log,selected.plan)}).catch(error=>error instanceof Error?error.message:String(error))
  }
  const dismissRepeatWater = (request: RepeatWaterChoiceRequest) => {
    if (repeatWaterRequest.current !== request) return
    repeatWaterRequest.current = undefined
    setRepeatWaterChoice(undefined)
  }
  const chooseRepeatWater = (request: RepeatWaterChoiceRequest, water: WaterSnapshot) => {
    const stillCurrent = () => repeatWaterRequest.current === request && window.location.hash === request.originHash
    if (!stillCurrent()) return 'Экран изменился. Откройте чашку заново.'
    if (!request.sameLot) return commitRepeatedRecipe(request.log, request.plan, water, request.seriesFrom,request.doseChoice)
    const guard = request.sameLot
    // The first same-lot lock was deliberately released while the picker was open.
    // Reacquire both existing gates and validate the same bean, grinder, verdict and source.
    return withBeanRecipeCreation(() => {
      if (!stillCurrent()) return 'Экран изменился. Откройте чашку заново.'
      const selected = verifySameLot(guard)
      if (!canRepeatStoredPlan(request.log)) return 'Исходная чашка изменилась. Откройте её заново перед повтором.'
      return commitRepeatedRecipe(selected.log, request.doseChoice?repeatPlanWithDose(selected.plan,request.doseChoice.chosen):selected.plan, water,undefined,request.doseChoice)
    }).catch(error => error instanceof Error ? error.message : String(error))
  }
  const openRoasterRecipe = (bean: BeanProfile, context: SameLotContext, shown: RoasterPlan) => {
    setBeanCommandError('')
    try {
      const current = loadRecipeListSnapshot()
      const currentBean = readStoredBeans().find(item => item.id === bean.id)
      const markers = readStoredDeleted()
      const stored = selectRoasterPlan(current.recipes, { ...context, grinder: loadProfile().grinder }, markers)
      if (current.raw !== rawRecipes || !currentBean || beanWritesPending || Object.hasOwn(markers, bean.id) ||
          stableJson(currentBean) !== stableJson(bean) || !stored || stored.recipe.id !== shown.recipe.id ||
          stableJson(stored.source) !== stableJson(shown.source) || hasHiddenGrindFields(current.raw, stored.recipe.id)) {
        throw new Error('Партия, рецепт или настройки изменились. Открой карточку заново.')
      }
      const session = inspectActiveBrewSession(window.localStorage, stored.recipe.id)
      if (session.kind !== 'none') {
        throw new Error('Сначала проверь незавершённое заваривание на экране «Сегодня».')
      }
      prebrewDestination.current = stored.recipe.id
      navigate({ name: 'timer', id: stored.recipe.id })
    } catch (error) {
      setBeanCommandError(error instanceof Error ? error.message : String(error))
    }
  }
  const beanFeedback = (route.name === 'beans' || route.name === 'bean' || (route.name === 'edit' && starterDraft)) && (
    <div>
      {(beanCommandError || beanState.error) && <p role="alert">{beanCommandError || beanState.error}</p>}
      {beanState.error && beanState.pending > 0 && !beanState.saving && (
        <>
          <button type="button" className="btn secondary" onClick={() => void beanQueue.retry()}>Повторить сохранение</button>
          {beanQueue.drafts().map(({ desired }) => (
            <button type="button" key={desired.id} className="btn secondary"
              onClick={() => void beanQueue.discard(desired, readStoredBeans)}>
              Отменить правку: {desired.name || 'Без названия'}
            </button>
          ))}
        </>
      )}
    </div>
  )
  const content = () => {
    switch (route.name) {
      /* ⚙️ Данные и синхронизация — отдельный экран внутри вкладки «Заваривание» */
      case 'settings': return (
        <SyncSettings
          operationOwner={settingsOperation}
          initial={loadSyncConfig()}
          local={{ recipes, sessions, beans, logs, grindChecks, dialInProfiles: loadDialInProfiles(), photoProfiles: loadPhotoProfiles(), deleted }}
          profile={profile}
          onProfile={profileStore.adopt}
          onRecipesImported={imported => setRecipeSnapshot({ recipes: imported, raw: JSON.stringify(imported) })}
          assertBeansIdle={assertBeansIdle}
          onMerged={applyMergedData}
          onClose={() => goBack({ name: 'brew' })}
          onOpenGrinder={() => navigate({ name: 'grinder' })}
          onOpenAI={() => navigate({ name: 'ai' })}
        />
      )

      case 'pair': return (
        /* key: новая ссылка не должна унаследовать ключ и сообщения прошлой сессии */
        <PairPage key={route.id + route.token} id={route.id} token={route.token}
          assertBeansIdle={assertBeansIdle} onMerged={applyMergedData} />
      )

      case 'grinder': return (
        <GrinderSettings profile={profile} confirmedRaw={profileStore.raw} onChange={p => profileStore.change(() => p)} onBack={() => goBack({ name: 'settings' })} onOpenGrindHelp={() => navigate({ name: 'grind' })} />
      )

      case 'grind': return (
        <GrindHelp
          key={route.logId ?? 'free'}
          log={route.logId ? logs.find(x => x.id === route.logId) : undefined}
          profile={profile}
          confirmedProfileRaw={profileStore.raw}
          checks={grindChecks}
          onAddCheck={c => grindStore.change(cs => capChecks([...cs, c]))}
          onDeleteCheck={id => { if (grindStore.change(cs => cs.filter(c => c.id !== id))) markDeleted(id) }}
          onBack={() => goBack(route.logId ? { name: 'entry', id: route.logId } : { name: 'brew' })}
          onOpenGrinder={() => navigate({ name: 'grinder' })}
        />
      )

      case 'bench': return <LazyVisionBench onBack={() => navigate({ name: 'lab' })} />

      case 'lab': return <LabHome onOpen={navigate} />

      case 'ai': return (
        <div>
          <button className="back" onClick={() => goBack({ name: 'settings' })}>← Настройки</button>
          <h1>Расширенные настройки AI</h1>
          <div className="small">
            Без своего ключа BrewMate распознаёт пачку через свой сервер, с дневным лимитом запросов.
            Свой ключ не отменяет лимиты и возможную оплату у провайдера: запросы идут напрямую в выбранный сервис, и фото пачки уходит туда же.
          </div>
          <AISettings
            initial={loadAIConfig()}
            onDone={() => goBack({ name: 'settings' })}
            onCancel={() => goBack({ name: 'settings' })}
          />
        </div>
      )

      case 'timer': {
        const r = recipes.find(x => x.id === route.id)
        const sharedCopy = isSharedCopy(r)
        const editRecipe = () => navigate({ name: 'edit', id: route.id })
        const grindView = r && (r.method === 'v60' || r.method === 'hario-switch') ? recipeGrindView(r.grind, profile) : undefined
        const grind = r && (grindView || r.method === 'moccamaster') ? formatGrind(r.grind, { withGrinder: true }) : ''
        const savedGrindUnconfirmed = !!grindView?.saved && grindView.match !== 'same'
        const canSetGrind = r && grindView && (!grindView.saved || savedGrindUnconfirmed) && !hasHiddenGrindFields(rawRecipes, r.id)
        const grindCaveat = r && grindView && (grindView.saved || grindView.savedApprox || r.grind?.grinder)
          ? grindView.match === 'different'
            ? 'В профиле другая кофемолка. Не переносите настройку напрямую.'
            : grindView.match !== 'same'
              ? 'Кофемолка не подтверждена. Сверьте настройку перед стартом.'
              : undefined
          : undefined
        // Temperature trials can use the existing exact local source link instead
        // of a typed recipe.trial. Only normalize the visible study title when a
        // trial/source witness exists; never edit the durable recipe title.
        const studyTitle = r && document.documentElement.dataset.recipeStudy === 'recipe32' &&
          r.title.startsWith('Проба · Проба · ') && (r.trial || trialSource({ recipeId: r.id }, logs))
          ? r.title.replace(/^(?:Проба · ){2,}/, 'Проба · ') : r?.title
        const guidedTimer = !!r && document.documentElement.dataset.recipeStudy === 'recipe32' &&
          ['v60','hario-switch','moccamaster'].includes(r.method)
        const compactOrigin = guidedTimer
        // The title often already contains the bean and method. Keep context
        // for custom titles without repeating the same information above Start.
        const titleKey = (studyTitle ?? '').toLocaleLowerCase()
        const guidedContext = r ? [METHODS[r.method as MethodKey]?.label ?? r.method,
          r.beanId ? recipeBeanLabel(r, beans) : undefined]
          .filter((part): part is string => !!part && !titleKey.includes(part.toLocaleLowerCase()))
          .join(' · ') : ''
        const planOrigin = r && <details className="study-timer-origin"><summary>План · {METHODS[r.method as MethodKey]?.label ?? 'Рецепт'}</summary>{recipeContext(r,true)}</details>
        return r ? (
          <div className={guidedTimer ? "timer-page guided-timer-page" : "timer-page"}>
            <div className="timer-links">
              <button className="back" onClick={() => navigate({ name: 'recipes' })}>← Рецепты</button>
              <button className="chip" onClick={editRecipe}>{sharedCopy ? 'Зерно и кофемолка' : '✏️ Изменить рецепт'}</button>
              {guidedTimer && <LivingEnsoDock />}
            </div>
            <h1 tabIndex={-1} ref={heading => {
              if (heading && (repeatDestination.current === r.id || prebrewDestination.current === r.id)) {
                repeatDestination.current = null
                prebrewDestination.current = null
                heading.focus({preventScroll:guidedTimer})
              }
            }}>{studyTitle}</h1>
            <div className="timer-summary">
              {compactOrigin ? (guidedContext && <div className="meta guided-method-context">{guidedContext}</div>) : (document.documentElement.dataset.recipeStudy === 'recipe32' && !grindCaveat ? planOrigin : recipeContext(r,true))}
              {waterSnapshot(r.waterPlan) && <div className="meta" style={{ overflowWrap: 'anywhere' }}>Плановая вода · {describeWater(r.waterPlan)}</div>}
              {!guidedTimer && (r.method === 'v60' || r.method === 'hario-switch') && <MixInstruction water={r.waterPlan} label="Как приготовить воду по плану" />}
              {grind && <div className="meta" style={{ overflowWrap: 'anywhere' }}>
                Помол · {savedGrindUnconfirmed && 'Настройка из исходного плана · '}{grind}
              </div>}
              {sharedCopy && !(r.method === 'moccamaster' ? r.grind?.setting?.trim() : grindView?.hasGrind) && <div className="small">Помол можно указать перед стартом.</div>}
              {sharedCopy && r.method === 'moccamaster' && r.grind?.setting?.trim() && !r.grind.grinder && <div className="small">Кофемолка не указана. Сверьте настройку перед стартом.</div>}
              {!sharedCopy && grindView && !grindView.hasGrind &&
                <div className="small">{guidedTimer ? 'Помол не указан. Настройка — в редакторе.' : 'Помол не указан в плане. Настройка не указана — укажи её в редакторе.'}</div>}
              {grindView && grindView.hasGrind && !grindView.saved && !grindView.savedApprox &&
                <div className="small">Клики в этом плане не записаны. Укажи настройку в редакторе.</div>}
              {grindView?.saved && !savedGrindUnconfirmed && <div className="small">Настройка сохранена в плане.</div>}
              {grindView?.savedApprox && !grindView.saved &&
                <div className="small">В плане указан ориентир, а не точная настройка. Проверь его на кофемолке.</div>}
              {grindCaveat && <div className="small">{grindCaveat}</div>}
              {!guidedTimer && !sharedCopy && canSetGrind &&
                <button type="button" className="chip" onClick={editRecipe}>Указать настройку</button>}
            </div>
            <BrewTimer key={r.id} recipe={r} onLog={addLog} onEditDose={editRecipe}
              checkGrinder={isLinkedGrindTrial(r, logs)
                ? () => sameGrinderProfile(r.grind?.grinder, loadProfile().grinder)
                : undefined}
              history={logs}
              planDetails={compactOrigin ? <div className="study-plan-source">
                {recipeContext(r,false)}
                {r.planOrigin && <p className="small">{r.planOrigin.reason}</p>}
                {(r.method === 'v60' || r.method === 'hario-switch') && <MixInstruction water={r.waterPlan} label="Как приготовить воду по плану" />}
              </div> : undefined} />
            {compactOrigin && canSetGrind && !sharedCopy && <button type="button" className="chip guided-grinder-edit" onClick={editRecipe}>Указать настройку</button>}
          </div>
        ) : <NotFound to={{ name: 'recipes' }} label="Рецепты" />
      }

      case 'edit': {
        const draft = !route.id && !route.preset ? starterDraft : undefined
        const r = route.id ? recipes.find(x => x.id === route.id) : undefined
        if (route.id && !r) return <NotFound to={{ name: 'recipes' }} label="Рецепты" />
        return (
          <RecipeEditor
            key={route.id ? 'existing:' + route.id : route.preset ? 'preset:' + route.preset : draft ? 'bean-seed:' + draft.plan.id : 'custom:new'}
            initial={r ?? draft?.plan}
            protectedGrind={r ? hasHiddenGrindFields(rawRecipes, r.id) : !!draft && hasHiddenGrindFieldsInObject(draft.plan.grind)}
            preset={route.preset}
            recipes={recipes} logs={logs} deleted={deleted}
            beans={beans}
            profile={profile}
            editSnapshot={recipeSnapshot}
            onAddBean={(name, select) => createBean({ name, notes: '', origin: '' }, select)}
            onSave={(recipe, intent, baseline) => {
              if (isSharedCopy(r) && recipe.beanId) {
                const selected = beans.find(b => b.id === recipe.beanId)
                try {
                  if (!selected || checkBeanRecipeSource(selected) !== 'current') {
                    return { kind: 'storage', message: 'Зерно изменилось или удалено. Обнови рецепт и выбери зерно заново.' }
                  }
                } catch { return { kind: 'storage', message: 'Не удалось проверить зерно. Попробуй ещё раз.' } }
              }
              return draft ? saveBeanRecipeDraft(draft, recipe, intent, baseline) : upsertRecipe(recipe, intent, baseline)
            }}
            onCancel={() => goBack({ name: 'recipes' })}
            onDelete={r ? delRecipe : undefined}
          />
        )
      }

      case 'beans': return (
        <BeansList
          beans={beans}
          onOpen={id => { setFirstBagBeanId(null); navigate({ name: 'bean', id }) }}
          onCreate={createBean}
          onDelete={id => void deleteBean(id)}
        />
      )

      case 'bean': {
        const b = beanState.beans.find(x => x.id === route.id)
        const previous = b && !beanWritesPending
          ? recipeSuggestion('v60', { beanId: b.id, beanRoastDate: b.roastDate }, [], logs, deleted)
          : undefined
        return b ? (
          <BeanView
            previousV60={previous?.logId ? { id: previous.logId, label: previous.source, startedAt: previous.startedAt } : undefined}
            key={b.id}
            bean={b}
            profile={profile}
            history={logs.filter(log => !Object.hasOwn(deleted, log.id) || deleted[log.id] < (log.updatedAt ?? 0))}
            onOpenGrinder={() => navigate({ name: 'grinder' })}
            onOpenGrindHelp={() => navigate({ name: 'grind' })}
            onOpenAI={() => navigate({ name: 'ai' })}
            onChange={nb => { setBeanCommandError(''); return beanQueue.edit(b, nb) }}
            onBack={() => navigate({ name: inFirstBag ? firstBagOrigin : 'beans' })}
            starterFromLibrary={inFirstBag && firstBagOrigin === 'beans'}
            onStarterBrew={inFirstBag ? r => void brewRecipeFromBean(b, r) : undefined}
            onOpenFull={() => setFirstBagBeanId(null)}
            onRecommendationChange={setBeanRecipeSelection}
            selection={beanSelectionFor(beanRecipeSelection, b.id)}
            recipeBlocked={beanWritesPending}
            onMakeRecipe={plan => openBeanRecipeDraft(b, plan)}
            onRepeatSameLot={(context, selected) => void repeatSameLot(b, context, selected)}
            recipes={recipes}
            deleted={deleted}
            onOpenRoaster={(context, selected) => openRoasterRecipe(b, context, selected)}
          />
        ) : <NotFound to={{ name: 'beans' }} label="Зерно" />
      }

      case 'cupping': return (
        <CuppingList
          sessions={sessions}
          onOpen={id => navigate({ name: 'session', id })}
          onCreate={s => { if (!sessionStore.change(ss => [stamp(s), ...ss])) return false; navigate({ name: 'session', id: s.id }); return true }}
          onDelete={id => { if (sessionStore.change(ss => ss.filter(x => x.id !== id))) markDeleted(id) }}
        />
      )

      case 'cupping-room': return (
        <Suspense fallback={<p>Открываем комнату…</p>}>
          <RoomEntry key={route.id} id={route.id} onBack={() => navigate({name:'cupping'})} />
        </Suspense>
      )

      case 'session': {
        const s = sessions.find(x => x.id === route.id)
        return s ? (
          <CuppingSessionView
            key={s.id}
            session={s}
            onBack={() => navigate({ name: 'cupping' })}
            onChange={ns => sessionStore.change(ss => ss.map(x => x.id === ns.id ? stamp(ns) : x))}
          />
        ) : <NotFound to={{ name: 'cupping' }} label="Каппинги" />
      }

      case 'journal': return (
        <JournalList logs={logs} onOpen={id => navigate({ name: 'entry', id })} onRepeat={saveRepeatedRecipe}
          expandedPair={expandedComparison} onExpandedPair={setExpandedComparison} viewState={journalView} onViewState={setJournalView} />
      )

      case 'entry': {
        const l = logs.find(x => x.id === route.id)
        const trials = l && unfinishedTrials(l, recipes, logs, profile.grinder).filter(r => !Object.hasOwn(deleted, r.id))
        return l ? (
          <LogView
            key={l.id}
            preflightRef={cupPreflight}
            log={l}
            sourceLog={l.trial ? logs.find(x => x.id === l.trial?.sourceLogId) : l.reference ? logs.find(x => x.id === l.reference?.sourceLogId) : undefined}
            history={logs}
            beans={beans}
            studyObservation={document.documentElement.dataset.recipeStudy === 'recipe32' ? direct => <EnsoGuidance key={routeKey} readHint={() => readEnsoHint(direct)} /> : undefined}
            pendingDeletion={Object.hasOwn(deleted, l.id) && deleted[l.id] >= (l.updatedAt ?? 0)}
            onChange={changeLog}
            onBack={() => navigate({ name: 'journal' })}
            repeatPlanAvailable={canRepeatStoredPlan(l)}
            doseTrialIntent={route.intent === 'dose-trial' && ['v60','hario-switch','moccamaster'].includes(l.method)}
            resumeTrial={trials?.length ? {
              recipes: trials,
              open: id => {
                try {
                  const current = loadRecipeListSnapshot()
                  const journal = readJournalForBackup().entries
                  if (!journal || current.raw !== rawRecipes || !canRepeatStoredPlan(l) ||
                      Object.hasOwn(readStoredDeleted(), id) ||
                      !unfinishedTrials(l, current.recipes, journal, loadProfile().grinder).some(r => r.id === id)) return false
                  navigate({ name: 'timer', id })
                  return true
                } catch { return false }
              },
            } : undefined}
            onRepeat={saveRepeatedRecipe}
            check={[...grindChecks].filter(c => c.logId === l.id).sort((a, b) => b.at - a.at)[0]}
            onCheckGrind={() => navigate({ name: 'grind', logId: l.id })}
            onDelete={delLog}
            onMakeTrial={r => {
              const saved = stamp(r)
              if (!saveRecipeChange([saved, ...recipes])) return false
              navigate({ name: 'timer', id: saved.id })
              return true
            }}
          />
        ) : <NotFound to={{ name: 'journal' }} label="Журнал" />
      }

      case 'brew': {
        const presence = (current: readonly Recipe[]) =>
          readPreparedV60SessionPresence(() => window.localStorage, current.map(r => r.id), activeBrewSessionKey)
        const sessionPresence = presence(recipes)
        const active = recipes.flatMap(recipe => {
          try {
            const status = getActiveBrewSessionStatus(window.localStorage, recipe.id)
            return status ? [{ recipe, status }] : []
          } catch { return [] }
        })
        const study = document.documentElement.dataset.recipeStudy === 'recipe32'
        // A mixed library is a deliberate choice, not evidence that V60 is today's plan.
        const prepared = !active.length && !prebrewBlocked && typeof rawRecipes === 'string' && (!study || recipes.length === 1)
          ? selectPreparedV60({ recipes, beans, recipesUnavailable, activeSessions: sessionPresence })
          : null
        const firstBagPrimary = !active.length && !prepared && sessionPresence === 'none' &&
          !prebrewBlocked && !recipesUnavailable && !beanState.error && !beanWritesPending && !beans.length && (!study || !recipes.length)
        const mayChooseBean = sessionPresence === 'none' && !prebrewBlocked && !beanState.error && !recipesUnavailable && beans.length > 0
        const chooseBeanFirst = mayChooseBean && (!study || !recipes.length)
        const focus = active.length ? {title: 'Текущая чашка', detail: 'Продолжи или сохрани заваривание.', scene: 'today-active'}
          : prepared ? {title: 'Сохранённый план', detail: 'Открой свой V60.', scene: 'today-prepared'}
          : firstBagPrimary ? {title: 'Время для кофе', detail: 'Выбери способ и рецепт.', scene: 'today-first-cup'}
          : sessionPresence !== 'none' || prebrewBlocked || recipesUnavailable ? {title: 'Проверь рецепт', detail: 'Данные не изменены.', scene: 'today-review'}
          : chooseBeanFirst ? {title: 'Выбери зерно', detail: 'Найди план для своей пачки.', scene: 'today-bean'}
          : {title: 'Выбери рецепт', detail: 'Открой свой план или создай новый.', scene: 'today-recipe'}
        const shortcuts = <div className="today-shortcuts">
          <button type="button" className="today-shortcut" onClick={() => navigate({ name: 'cupping' })}><Icon name="cup" size={20} /><span>Каппинг с друзьями</span><Icon name="arrow" size={18} /></button>
          <button type="button" className="today-shortcut" onClick={() => navigate({ name: 'journal' })}><Icon name="clock" size={20} /><span>История чашек</span><Icon name="arrow" size={18} /></button>
        </div>
        return (
        <div className={study ? "today today-workspace" : "today"} data-first-cup={study && firstBagPrimary ? '' : undefined}>
          <div className="today-title">
            {study ? <div className="today-date-heading"><h1>Сегодня</h1><p>{new Date().toLocaleDateString('ru-RU', {day: 'numeric', month: 'long'})}</p></div> : <h1>Сегодня</h1>}
            {study ? <><StudyMasthead route={route} routeKey={routeKey} /><button className="settings-link" aria-label="Настройки" onClick={() => navigate({name: 'settings'})}><Icon name="settings" size={22} /></button></> : <span>{new Date().toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' })}</span>}
          </div>
          {study && <TodayFocus {...focus} />}
          {active.length > 0 ? (
            <section aria-labelledby="today-active-brews">
              <h2 id="today-active-brews">Текущие чашки</h2>
              {active.map(({ recipe, status }) => (
                <button type="button" className={active.length === 1 ? 'btn' : 'btn secondary'} key={recipe.id}
                  onClick={() => navigate({ name: 'timer', id: recipe.id })}>
                  {status === 'done' ? 'Записать в журнал' : 'Продолжить'} · {recipe.title}
                </button>
              ))}
            </section>
          ) : null}
          {(beanCommandError || beanState.error) && <p role="alert">{beanCommandError || beanState.error}</p>}
          {prepared && <PreparedV60Card
            model={prepared} openLabel={study ? 'Открыть план' : undefined}
            grindLabel={formatGrind(prepared.recipe.grind)}
            waterLabel={isWaterTdsBand(prepared.recipe.waterTdsBand) ? WATER_TDS_BAND_LABEL[prepared.recipe.waterTdsBand] : undefined}
            onChooseRecipe={openBrew}
            onOpenRecipe={recipeId => {
              const result = checkPreparedV60Open({
                recipeId, expectedRaw: rawRecipes, readCurrentSnapshot: loadRecipeListSnapshot,
                readDeleted: readStoredDeleted, readPresence: () => presence(recipes),
              })
              if (result === 'allowed') {
                prebrewDestination.current = recipeId
                navigate({ name: 'timer', id: recipeId })
              } else {
                setPrebrewBlocked(true)
                setRecipeSnapshot(loadRecipeListSnapshot())
              }
            }}
          />}
          {prebrewBlocked && <p role="status">Быстрый переход недоступен. Продолжите текущую чашку или выберите план в разделе «Рецепты».</p>}
          {recipesUnavailable && <p role="status">Не удалось прочитать список рецептов. Проверьте доступ к хранилищу.</p>}
          {active.length === 0 && sessionPresence !== 'none' && !prebrewBlocked && (
            <p role="status">Незавершённое заваривание не удалось прочитать. Проверьте рецепт, исходные данные не изменены.</p>
          )}
          {!active.length && !prepared && !firstBagPrimary && (
            chooseBeanFirst
              ? <button type="button" className="btn" onClick={() => navigate({ name: 'beans' })}>Выбрать зерно</button>
              : <button type="button" className="btn" onClick={openBrew}>Выбрать рецепт</button>
          )}
          {study && !active.length && !prepared && !firstBagPrimary && mayChooseBean && !chooseBeanFirst &&
            <button type="button" className="btn secondary today-secondary" onClick={() => navigate({ name: 'beans' })}>Выбрать зерно</button>}
          {study && !firstBagPrimary && shortcuts}
          {study && firstBagPrimary &&
            <button type="button" className="btn today-brew-action" onClick={openBrew}><span>Заварить кофе</span><Icon name="arrow" size={22} /></button>}
          <TodayBagEntry primary={firstBagPrimary} onConfirm={createBean} compact={study} />
          {study && firstBagPrimary && shortcuts}
          <WeeklySummary logs={logs} />
        </div>
        )
      }

      case 'recipes': return (
        <div className="today">
          <div className="today-title">
            <h1 className="bmux-recipes-heading" tabIndex={-1} ref={node => {
              recipesHeading.current = node
              if (node && focusRecipes.current) {
                focusRecipes.current = false
                node.focus()
              }
            }}>Рецепты</h1>
          {recipeFeedback && <p role="alert" className="small">{recipeFeedback}</p>}
            {!recipesAreEmpty && !recipesUnavailable && (
              <button type="button" className="new-recipe" aria-label="Новый рецепт" onClick={() => navigate({ name: 'edit' })}>
                <Icon name="plus" /><span>Новый рецепт</span>
              </button>
            )}
          </div>
          {recipesAreEmpty && <FirstBrewCard
            onStart={() => navigate({ name: 'edit', preset: 'v60-starter' })}
            onCreate={() => navigate({ name: 'edit' })}
          />}
          {recipesUnavailable && <p role="status">Не удалось прочитать список рецептов. Перезагрузите страницу и проверьте доступ к хранилищу.</p>}
          {!recipesUnavailable && !recipesAreEmpty && (
            <p className="library-count">Рецептов: {recipes.length}</p>
          )}
          {recipes.map(r => {
            const plannedWater = waterSnapshot(r.waterPlan)
            return (
              <div className="card library-record recipe-card" key={r.id}>
                <a className="grow library-record-primary" href={formatRoute({ name: 'timer', id: r.id })}>
                  <div className="library-record-title">{r.title}</div>
                  {recipeContext(r)}
                  <div className="meta">{planValue(r, 'doseG', ' г') ?? 'Доза не указана'} · {planValue(r, 'waterG', ' г воды') ?? 'Вода не указана'} · {planValue(r, 'tempC', '°C') ?? 'Температура не указана'}{r.grind ? ` · ${formatGrind(r.grind)}` : ''}</div>
                  {plannedWater && <div className="meta">Вода по плану: {plannedWater.name}</div>}
                </a>
                <ShareRecipe recipe={r} />
                <button type="button" className={'heart library-record-action' + (r.favorite ? ' on' : '')}
                  aria-label={r.favorite ? 'Убрать из избранного' : 'В избранное'} aria-pressed={!!r.favorite}
                  onClick={() => {
                    setRecipeFeedback(saveRecipeChange(recipes.map(x => x.id === r.id ? stamp({ ...x, favorite: !x.favorite }) : x), r.id) ? '' : 'Не удалось изменить избранное. Рецепт не изменён.')
                  }}>
                  {r.favorite ? '♥' : '♡'}
                </button>
              </div>
            )
          })}
        </div>
      )
    }
  }

  const recipeContext = (recipe: Recipe, allowDetails = false) => {
    const source = confirmedRoasterSource(recipe)
    const method = typeof recipe.method === 'string' && recipe.method.trim()
      ? METHODS[recipe.method as MethodKey]?.label ?? recipe.method
      : 'Метод неизвестен'
    return <div className="meta" style={{ overflowWrap: 'anywhere' }}>
      {method}{recipe.beanId && ` · ${recipeBeanLabel(recipe, beans)}`}
      {source && <div>Источник указан вами · {new URL(source.url).hostname}. BrewMate не проверял рецепт.</div>}
      {recipe.planOrigin && (allowDetails
        ? <details className="compact-explainer timer-origin">
          <summary>Откуда: {planOriginText(recipe.planOrigin)}</summary>
          <p className="small">{recipe.planOrigin.reason}</p>
        </details>
        : <><br />Откуда: {planOriginText(recipe.planOrigin)}</>)}
    </div>
  }
  const activeBeanSelection = !beanWritesPending && route.name === 'bean' && beanRecipeSelection?.beanId === route.id
    ? beanRecipeSelection
    : undefined
  const readEnsoHint = (measurementSurface = false) => {
    if (repeatDoseChoice?.routeKey===routeKey||repeatWaterChoice?.routeKey === routeKey || window.location.hash !== formatRoute(route)) return null
    try {
      if (route.name === 'bean' && activeBeanSelection) {
        const bean = beans.find(item => item.id === route.id)
        return bean && checkBeanRecipeSource(bean) === 'current' ? beanHint(activeBeanSelection) : null
      }
      if (route.name === 'edit' && !route.id && !route.preset && starterDraft) {
        if (starterDraftRef.current !== starterDraft || checkBeanRecipeSource(starterDraft.bean) !== 'current') return null
        checkBeanRecipeProfile(starterDraft.profile)
        return seedHint(starterDraft.plan)
      }
      if (route.name === 'entry' && !route.intent) {
        const log = logs.find(item => item.id === route.id)
        if (!log) return null
        const source = readJournalForBackup().entries
        const matches = source?.filter(item => item?.id === log.id)
        const markers = readStoredDeleted()
        if (matches?.length !== 1 || stableJson(sanitizeData({logs: matches}).logs[0]) !== stableJson(log) ||
            (Object.hasOwn(markers, log.id) && markers[log.id] >= (log.updatedAt ?? 0))) return null
        return cupHint(log, measurementSurface)
      }
    } catch { /* Unconfirmed or unavailable state is not a hint. */ }
    return null
  }

  return (
    <LivingEnsoProvider route={routeKey}>
    <div>
      <header className="masthead">
        <a href="#/" className="wordmark"><Icon name="bean" size={29} />BrewMate</a>
        <LiveNavigation section={section} onOpen={navigate} onBrew={openBrew} />
        {route.name === 'brew' && document.documentElement.dataset.recipeStudy !== 'recipe32' && <button className="settings-link" aria-label="Настройки"
          onClick={() => navigate({ name: 'settings' })}><Icon name="settings" size={22} /></button>}
      </header>
      <main data-study-cycle={document.documentElement.dataset.recipeStudy === 'recipe32' &&
        (['brew','beans','bean','recipes','edit','timer','journal','entry'].includes(route.name) || (route.name === 'lab' && !route.tool)) ? '' : undefined}>
        {document.documentElement.dataset.recipeStudy === 'recipe32' && route.name !== 'brew' && <StudyMasthead route={route} routeKey={routeKey} showDock={!(route.name === 'timer' && recipes.some(recipe => recipe.id === route.id && ['v60','hario-switch','moccamaster'].includes(recipe.method)))} />}
        <StorageWarning
          backup={() => ({ recipes, sessions, beans, logs, grindChecks, dialInProfiles: loadDialInProfiles(), photoProfiles: loadPhotoProfiles(), deleted })}
          profile={profile}
        />
        <SettingsOperationStatus owner={settingsOperation} inSettings={route.name === 'settings'} />
        {beanFeedback}
        <RepeatNavigation.Provider value={{plan:espressoPlan,open:plan=>{
          setEspressoPlan(plan)
          navigate({name:'lab',tool:'espresso'})
          if(location.hash!==formatRoute({name:'lab',tool:'espresso'}))setEspressoPlan(null)
        }}}>
          {content()}
        </RepeatNavigation.Provider>
        {repeatDoseChoice && repeatDoseChoice.routeKey===routeKey && <RepeatDoseDialog planned={repeatDoseChoice.plan.doseG} context={repeatDoseChoice.context} onChoose={dose=>chooseRepeatDose(repeatDoseChoice,dose)} onDismiss={()=>dismissRepeatDose(repeatDoseChoice)}/>}
        {repeatWaterChoice && repeatWaterChoice.routeKey === routeKey && <RepeatWaterDialog
          planned={repeatWaterChoice.planned} actual={repeatWaterChoice.actual} target={repeatWaterChoice.target}
          onDismiss={() => dismissRepeatWater(repeatWaterChoice)}
          onChoose={water => chooseRepeatWater(repeatWaterChoice, water)} />}
        {!(document.documentElement.dataset.recipeStudy === 'recipe32' && route.name === 'entry') && <EnsoGuidance key={routeKey} readHint={readEnsoHint} />}
      </main>
      <PWAUpdatePrompt settingsOperation={settingsOperation} beanQueue={beanQueue} beanBusy={beanState.pending > 0 || beanState.saving} showOfflineReady={route.name !== 'settings'} />
    </div>
    </LivingEnsoProvider>
  )
}
