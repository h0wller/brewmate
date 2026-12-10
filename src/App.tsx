import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { BeanProfile, BrewLog, CuppingSession, LogDraft, Recipe } from './types'
import {
  loadChecks, loadDeleted, loadLogs, loadRecipes,
  loadExtractionRecords, saveChecks, saveDeleted, uid, mutateStoredRecipe, mutateStoredBean, deleteStoredBean, readStoredBeans,
  readStoredSessions, mutateStoredSession, deleteStoredSession,
  readStoredDeleted, assertLocalJournalWritable, deleteJournalEntry, deleteRecipeEntry, saveJournalChange, prependRepeatedRecipe, canRepeatStoredPlan,
} from './storage'
import type { RecipeMutation } from './storage'
import { loadPhotoProfiles } from './grind/store'
import { loadDialInProfiles } from './beans/dialInProfile'
import { stamp } from './sync/merge'
import type { GrindCheck } from './grind/store'
import { StorageWarning } from './StorageWarning'
import type { Tombstones } from './sync/merge'
import { BrewTimer } from './BrewTimer'
import { RecipeEditor } from './RecipeEditor'
import { CuppingList } from './CuppingList'
import { CuppingSessionView } from './CuppingSession'
import { BeansList } from './BeansList'
import { BeanView } from './BeanView'
import type { BeanRecipeSelection } from './companion/types'
import { beanSelectionFor } from './companion/selection'
import { SyncSettings } from './SyncSettings'
import { JournalList } from './JournalList'
import { LogView } from './LogView'
import { loadSyncConfig } from './sync/sync'
import { GrinderSettings } from './GrinderSettings'
import { GrindHelp } from './GrindHelp'
import { AISettings } from './AISettings'
import { loadAIConfig } from './ai/client'
import { formatGrind } from './grinders/grind'
import { GRINDER_KEY } from './grinders/profile'
import { createProfileEditor } from './grinders/profileEditor'
import { ProfileEditorControls } from './grinders/ProfileEditorControls'
import { tabOf } from './route'
import type { Route } from './route'
import { goBack, navigate, useRoute } from './useRoute'
import { clickableProps } from './a11y'
import { VisionBench } from './VisionBench'
import { SkillLevelPicker } from './companion/SkillLevelPicker'
import { Companion } from './companion/Companion'
import { buildContext } from './companion/context'
import { clearActiveBrewSession, getActiveBrewSessionStatus } from './brewlog/activeSession'
import { createBrewLogProvenance, updateBrewLogWithProvenance } from './brewlog/provenance'
import { withJournalMutation, withJournalRead } from './journalMutation'
import { useQueuedJournalAction } from './useQueuedJournalAction'
import { carryLogGrindSource } from './brewlog/grindSource'
import type { RepeatPlan } from './brewlog/repeatPlan'
import { reportStorageError } from './storageError'
import { createBeanEditQueue } from './beans/editQueue'
import { createRecordEditQueue } from './recordEditQueue'
import type { RecordEditState } from './recordEditQueue'
import { downloadText } from './download'
import type { BeanEditState } from './beans/editQueue'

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

function initialRecords<T>(read: () => T[]): { records: T[]; error: string | null } {
  try { return { records: read(), error: null } }
  catch (error) { return { records: [], error: error instanceof Error ? error.message : String(error) } }
}

export default function App() {
  const route = useRoute()
  const tab = tabOf(route)

  const [recipes, setRecipes] = useState<Recipe[]>(loadRecipes)
  // Recipes are a projection of acknowledged writes, never persisted by an effect.
  const repeatDestination = useRef<string | null>(null)
  const { busy: recipeActionBusy, run: runRecipeAction } = useQueuedJournalAction()
  const [recipeActionError, setRecipeActionError] = useState<{ hash: string; message: string } | null>(null)

  const [sessionBoot] = useState(() => initialRecords(readStoredSessions))
  const [sessionState, setSessionState] = useState<RecordEditState<CuppingSession>>(() => ({
    records: sessionBoot.records, pending: 0, saving: false, error: null,
  }))
  const [sessionQueue] = useState(() => createRecordEditQueue(sessionState.records, {
    label: 'каппинг', withLock: withJournalMutation,
    commit: (expected, record) => mutateStoredSession({ kind: 'edit', expected, record }),
    onState: setSessionState,
  }))
  const sessions = sessionState.records
  const sessionAction = useRef(false)
  const [sessionActionBusy, setSessionActionBusy] = useState(false)
  const [sessionActionError, setSessionActionError] = useState<string | null>(null)
  const [beanBoot] = useState(() => initialRecords(readStoredBeans))
  const [beanState, setBeanState] = useState<BeanEditState>(() => ({
    beans: beanBoot.records, pending: 0, saving: false, error: null,
  }))
  const [beanQueue] = useState(() => createBeanEditQueue(beanState.beans, {
    withLock: withJournalMutation,
    commit: (expected, bean) => mutateStoredBean({ kind: 'edit', expected, bean }),
    onState: setBeanState,
  }))
  const beans = beanState.beans
  const [beanRecipeSelection, setBeanRecipeSelection] = useState<BeanRecipeSelection | null>(null)
  const beanAction = useRef(false)
  const [beanActionBusy, setBeanActionBusy] = useState(false)
  const [beanActionError, setBeanActionError] = useState<string | null>(null)
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      const current = beanQueue.state()
      const cup = sessionQueue.state()
      if (current.pending || current.saving || beanAction.current || cup.pending || cup.saving || sessionAction.current) {
        event.preventDefault()
        event.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [beanQueue, sessionQueue])

  /* «Моя кофемолка» — настройка этого устройства, в синхронизацию пока не входит */
  const [profileEditor] = useState(createProfileEditor)
  const profileState = useSyncExternalStore(profileEditor.subscribe, profileEditor.getState)
  const profile = profileState.committed
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      const current = profileEditor.getState()
      if (current.draft || current.busy) { event.preventDefault(); event.returnValue = '' }
    }
    const reread = (event: StorageEvent) => {
      if (event.key === GRINDER_KEY || event.key === null) profileEditor.refresh()
    }
    window.addEventListener('beforeunload', warn)
    window.addEventListener('storage', reread)
    return () => {
      window.removeEventListener('beforeunload', warn)
      window.removeEventListener('storage', reread)
    }
  }, [profileEditor])

  const [logs, setLogs] = useState<BrewLog[]>(loadLogs)
  const confirmedLogs = useRef(logs)
  const publishLogs = (next: BrewLog[]) => { confirmedLogs.current = next; setLogs(next) }
  useEffect(() => {
    // Keep the recovery warning on mount without rewriting the journal projection.
    try { assertLocalJournalWritable() }
    catch (error) { reportStorageError('brewmate.logs.v1', error) }
  }, [])

  /* замеры помола: входят в копию и синхронизацию, как журнал */
  const [grindChecks, setGrindChecks] = useState<GrindCheck[]>(loadChecks)
  useEffect(() => { saveChecks(grindChecks) }, [grindChecks])

  /* метки удалений: без них синхронизация вернёт удалённое обратно */
  const [deleted, setDeleted] = useState<Tombstones>(loadDeleted)
  const savedDeleted = useRef<Tombstones>(deleted)
  const pendingUnrelatedDeletes = useRef(new Map<string, number>())
  useEffect(() => {
    if (savedDeleted.current === deleted) return
    let cancelled = false
    void withJournalMutation(() => {
      if (!cancelled && savedDeleted.current !== deleted && saveDeleted(deleted)) {
        savedDeleted.current = deleted
        acknowledgeDeletionIntents(pendingUnrelatedDeletes.current, readStoredDeleted())
      }
    }).catch(error => reportStorageError('brewmate.deleted.v1', error))
    return () => { cancelled = true }
  }, [deleted])
  const publishSavedDeleted = (next: Tombstones) => {
    acknowledgeDeletionIntents(pendingUnrelatedDeletes.current, next)
    savedDeleted.current = next
    setDeleted(next)
  }
  const markDeleted = (id: string) => {
    const timestamp = Math.max(Date.now(), pendingUnrelatedDeletes.current.get(id) ?? 0)
    pendingUnrelatedDeletes.current.set(id, timestamp)
    setDeleted(d => ({ ...d, [id]: Math.max(Object.hasOwn(d, id) ? d[id] : 0, timestamp) }))
  }

  const assertBeanMergeReady = () => {
    if (beanBoot.error) throw new Error('Исходное зерно не прочитано. Сохраните исходный файл и восстановите доступ.')
    const current = beanQueue.state()
    if (current.pending || current.saving || beanAction.current) {
      throw new Error('Есть несохранённые изменения зерна. Сначала завершите сохранение.')
    }
  }
  const runBeanAction = async (operation: () => void) => {
    try { assertBeanMergeReady() }
    catch (error) {
      setBeanActionError(error instanceof Error ? error.message : String(error))
      return
    }
    beanAction.current = true
    setBeanActionBusy(true)
    setBeanActionError(null)
    try { await withJournalMutation(operation) }
    catch (error) { setBeanActionError(error instanceof Error ? error.message : String(error)) }
    finally { beanAction.current = false; setBeanActionBusy(false) }
  }
  const createBean = () => {
    const hash = location.hash
    const bean: BeanProfile = { id: uid(), name: '', createdAt: Date.now() }
    void runBeanAction(() => {
      const result = mutateStoredBean({ kind: 'create', bean })
      if ('error' in result) throw new Error(result.error)
      if (!beanQueue.replace(result.beans)) throw new Error('Не удалось обновить список зерна.')
      if (location.hash === hash) navigate({ name: 'bean', id: bean.id })
    })
  }
  const removeBean = (id: string) => {
    const expected = beanQueue.state().beans.find(bean => bean.id === id)
    if (!expected) return
    const requestedAt = Date.now()
    void runBeanAction(() => {
      const result = deleteStoredBean(expected, requestedAt)
      if (result.status === 'failed') throw new Error('Удаление зерна не подтверждено. Запись оставлена; повторите удаление после проверки хранилища.')
      publishSavedDeleted(result.deleted)
      if (result.status === 'marker_only') throw new Error('Метка удаления зерна сохранена, но запись ещё осталась. Повторите удаление.')
      if (!beanQueue.replace(result.beans)) throw new Error('Не удалось обновить список зерна.')
    })
  }
  const editBean = (expected: BeanProfile, next: BeanProfile): Promise<boolean> => {
    if (beanAction.current) {
      setBeanActionError('Дождитесь завершения операции с зерном; изменение не применено.')
      return Promise.resolve(false)
    }
    setBeanActionError(null)
    return beanQueue.edit(expected, next)
  }

  const assertSessionMergeReady = () => {
    if (sessionBoot.error) throw new Error('Исходные каппинги не прочитаны. Сохраните исходный файл и восстановите доступ.')
    const current = sessionQueue.state()
    if (current.pending || current.saving || sessionAction.current) {
      throw new Error('Есть несохранённые изменения каппинга. Сначала завершите сохранение.')
    }
  }
  const runSessionAction = async (operation: () => void): Promise<boolean> => {
    try { assertSessionMergeReady() }
    catch (error) {
      setSessionActionError(error instanceof Error ? error.message : String(error))
      return false
    }
    sessionAction.current = true
    setSessionActionBusy(true)
    setSessionActionError(null)
    try { await withJournalMutation(operation); return true }
    catch (error) {
      setSessionActionError(error instanceof Error ? error.message : String(error))
      return false
    } finally { sessionAction.current = false; setSessionActionBusy(false) }
  }
  const createSession = (record: CuppingSession) => {
    const hash = location.hash
    return runSessionAction(() => {
      const result = mutateStoredSession({ kind: 'create', record })
      if ('error' in result) throw new Error(result.error)
      if (!sessionQueue.replace(result.records)) throw new Error('Не удалось обновить список каппингов.')
      if (location.hash === hash) navigate({ name: 'session', id: record.id })
    })
  }
  const removeSession = (id: string) => {
    const expected = sessionQueue.state().records.find(session => session.id === id)
    if (!expected) return
    const requestedAt = Date.now()
    void runSessionAction(() => {
      const result = deleteStoredSession(expected, requestedAt)
      if (result.status === 'failed') throw new Error('Удаление каппинга не подтверждено. Запись оставлена.')
      publishSavedDeleted(result.deleted)
      if (result.status === 'marker_only') throw new Error('Метка удаления каппинга сохранена, но запись ещё осталась. Повторите удаление.')
      if (!sessionQueue.replace(result.records)) throw new Error('Не удалось обновить список каппингов.')
    })
  }
  const editSession = (expected: CuppingSession, next: CuppingSession): Promise<boolean> => {
    if (sessionAction.current || sessionBoot.error) {
      setSessionActionError('Изменение каппинга не применено: другая операция или ошибка исходных данных.')
      return Promise.resolve(false)
    }
    setSessionActionError(null)
    return sessionQueue.edit(expected, next)
  }
  const [sourceExportNotice, setSourceExportNotice] = useState('')
  const exportRecordSource = async (key: 'brewmate.beans.v1' | 'brewmate.cupping.v1' | typeof GRINDER_KEY) => {
    try {
      const raw = await withJournalRead(() => localStorage.getItem(key))
      if (raw === null) throw new Error('Исходный ключ отсутствует.')
      downloadText(key + '.raw.txt', raw, 'text/plain')
      setSourceExportNotice('Исходный файл выгружен без исправления данных.')
    } catch { setSourceExportNotice('Не удалось прочитать исходный файл. Данные не изменены.') }
  }

  const commitRecipeChange = (change: RecipeMutation): string | undefined => {
    const id = change.kind === 'create' ? change.recipe.id : change.expected.id
    if (pendingUnrelatedDeletes.current.has(id)) {
      return 'Рецепт имеет неподтверждённое удаление. Разрешите ошибку удаления перед сохранением.'
    }
    const result = mutateStoredRecipe(change)
    if ('error' in result) return result.error
    setRecipes(result.recipes)
  }
  const saveEditorRecipe = (recipe: Recipe, expected?: Recipe) =>
    commitRecipeChange(expected ? { kind: 'edit', recipe, expected } : { kind: 'create', recipe })

  // Non-editor actions use the same screen-bound cancellation as repeat/delete.
  const queueRecipeChange = (change: RecipeMutation, destination?: Route) => {
    if (recipeActionBusy) return
    const hash = location.hash
    setRecipeActionError(null)
    void runRecipeAction(() => commitRecipeChange(change), error => {
      if (error) setRecipeActionError({ hash, message: error })
      else if (destination) navigate(destination)
    }, error => setRecipeActionError({ hash, message: error instanceof Error ? error.message : String(error) }))
  }
  const saveRepeatedRecipe = (log: BrewLog, plan: RepeatPlan, requestedAt: number): { recipeId: string } | { error: string } => {
    const recipe = stamp({ ...plan, id: uid(), createdAt: requestedAt })
    const result = prependRepeatedRecipe(recipe, log, deleted, pendingUnrelatedDeletes.current)
    if ('error' in result) return result
    // Publish the confirmed deletion map alongside the fresh recipes. Do not
    // re-write either key through an effect or acknowledge unconfirmed intent.
    publishSavedDeleted(result.deleted)
    setRecipes(result.recipes)
    return { recipeId: recipe.id }
  }
  const delRecipe = (id: string, requestedAt: number): string | undefined => {
    const expected = recipes.find(recipe => recipe.id === id)
    if (!expected) return 'Рецепт не найден. Обновите страницу.'
    const result = deleteRecipeEntry(expected, requestedAt)
    if (result.status === 'failed') {
      // Existing same-session recovery can retry explicit failed markers;
      // the recipe itself is still intact if the document is reloaded.
      if (result.pendingAt !== undefined) pendingUnrelatedDeletes.current.set(id,
        Math.max(result.pendingAt, pendingUnrelatedDeletes.current.get(id) ?? 0))
      return 'Удаление не подтверждено. Рецепт оставлен; повторите после проверки хранилища.'
    }
    publishSavedDeleted(result.deleted)
    if (result.status === 'marker_only') return 'Метка удаления сохранена, но рецепт ещё остался. Повторите удаление.'
    setRecipes(result.recipes)
    try { clearActiveBrewSession(window.localStorage, id) }
    catch (error) { reportStorageError('brewmate.active-brew.v1', error) }
  }

  /* таймер → запись в журнал → экран записи (там оценка, зерно, заметки) */
  const addLog = (d: LogDraft, now: number): boolean => {
    const draft: BrewLog = {
      ...d,
      id: uid(),
      startedAt: now - d.durationS * 1000,
      createdAt: now,
    }
    const l: BrewLog = stamp({
      ...draft,
      provenance: createBrewLogProvenance(draft, now),
    })
    const current = confirmedLogs.current
    const nextLogs = [l, ...current]
    if (!saveJournalChange(current, nextLogs)) return false
    publishLogs(nextLogs)
    navigate({ name: 'entry', id: l.id })
    return true
  }
  const changeLog = (expected: BrewLog, patch: Partial<BrewLog>): boolean => {
    const current = confirmedLogs.current
    const previous = current.find(log => log.id === expected.id)
    if (!previous || previous.createdAt !== expected.createdAt || previous.startedAt !== expected.startedAt) return false
    const markers = readStoredDeleted()
    if (Object.hasOwn(markers, previous.id) && markers[previous.id] >= (previous.updatedAt ?? 0)) return false
    const updated = updateBrewLogWithProvenance(previous, patch)
    if (updated === previous) return false
    const edited = stamp(updated)
    const saved = previous.grind === edited.grind ? carryLogGrindSource(previous, edited) : edited
    const next = current.map(log => log === previous ? saved : log)
    if (!saveJournalChange(current, next)) return false
    publishLogs(next)
    return true
  }
  const delLog = (expected: BrewLog, requestedAt: number): boolean => {
    const current = confirmedLogs.current
    const parent = current.find(log => log.id === expected.id)
    if (!parent || parent.createdAt !== expected.createdAt || parent.startedAt !== expected.startedAt) return false
    const result = deleteJournalEntry(current, expected.id, requestedAt, pendingUnrelatedDeletes.current)
    if (result.status === 'failed') return false
    // A marker may be committed even when removing the entry fails.
    // Publish only the confirmed marker; keep the entry and route in place.
    publishSavedDeleted(result.deleted)
    if (result.status === 'marker_only') return false
    publishLogs(result.logs)
    return true
  }

  const content = () => {
    switch (route.name) {
      /* ⚙️ Данные и синхронизация — отдельный экран внутри вкладки «Заваривание» */
      case 'settings': return (
        <div>
          <SkillLevelPicker />
          <SyncSettings
          initial={loadSyncConfig()}
          local={{ recipes, sessions, beans, logs, grindChecks, dialInProfiles: loadDialInProfiles(), photoProfiles: loadPhotoProfiles(), deleted, extractionRecords: loadExtractionRecords() }}
          profile={profile}
          assertMergeReady={() => {
            assertBeanMergeReady()
            assertSessionMergeReady()
            const confirmed = readStoredDeleted()
            const covered = ([id, at]: [string, number]) => Number.isFinite(at) &&
              Object.hasOwn(confirmed, id) && confirmed[id] >= at
            if (!Object.entries(deleted).every(covered) || !Array.from(pendingUnrelatedDeletes.current).every(covered)) {
              throw new Error('Есть неподтверждённые или изменившиеся метки удаления. Сначала разрешите ошибку сохранения и обновите данные.')
            }
          }}
          assertProfileRestoreReady={profileEditor.assertRestoreReady}
          onProfile={() => {
            if (!profileEditor.refresh()) throw new Error('Восстановление записано, но профиль не удалось перечитать. Проверьте сохранённые данные.')
          }}
          onRecipesMerged={(next, confirmed) => {
            setRecipes(next)
            publishSavedDeleted(confirmed)
          }}
          onMerged={d => {
            /* профили помола уже записаны в SyncSettings до onMerged; повторная запись здесь
               маскировала бы сбой, поэтому только состояние интерфейса */
            if (!beanQueue.replace(d.beans)) throw new Error('Не удалось обновить список зерна: есть несохранённый черновик.')
            if (!sessionQueue.replace(d.sessions)) throw new Error('Не удалось обновить каппинги: есть несохранённый черновик.')
            setRecipes(d.recipes)
            publishLogs(d.logs); setGrindChecks(d.grindChecks)
            if (d.deleted !== deleted) publishSavedDeleted(d.deleted)
          }}
          onClose={() => goBack({ name: 'brew' })}
          onOpenGrinder={() => navigate({ name: 'grinder' })}
          onOpenAI={() => navigate({ name: 'ai' })}
        />
        </div>
      )

      case 'grinder': return (
        <GrinderSettings profile={profileState.draft ?? profile} onChange={next => { profileEditor.stage(next, profileState.draft ?? profile) }} editingDisabled={profileState.busy || !profileState.available || profileState.staleDraft} onBack={() => goBack({ name: 'settings' })} onOpenGrindHelp={() => navigate({ name: 'grind' })} />
      )

      case 'grind': return (
        <GrindHelp
          key={route.logId ?? 'free'}
          log={route.logId ? logs.find(x => x.id === route.logId) : undefined}
          profile={profile}
          checks={grindChecks}
          onAddCheck={c => setGrindChecks(cs => [...cs, c])}
          onDeleteCheck={id => { markDeleted(id); setGrindChecks(cs => cs.filter(c => c.id !== id)) }}
          onBack={() => goBack(route.logId ? { name: 'entry', id: route.logId } : { name: 'brew' })}
          onOpenGrinder={() => navigate({ name: 'grinder' })}
        />
      )

      case 'bench': return <VisionBench />

      case 'ai': return (
        <div>
          <button className="back" onClick={() => goBack({ name: 'settings' })}>← Настройки</button>
          <h1>Расширенные настройки AI</h1>
          <div className="small">
            Обычно это не нужно: «Сфоткать пачку» работает бесплатно без настройки, но несколько раз в день.
            Свой ключ снимает дневной лимит, и запросы идут напрямую в выбранный сервис.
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
        return r ? (
          <div>
            <button className="back" onClick={() => navigate({ name: 'brew' })}>← Рецепты</button>
            <h1 tabIndex={-1} ref={heading => {
              if (heading && repeatDestination.current === r.id) {
                repeatDestination.current = null
                heading.focus()
              }
            }}>{r.title}</h1>
            <button className="chip" onClick={() => navigate({ name: 'edit', id: r.id })}>✏️ Изменить рецепт</button>
            <BrewTimer key={r.id} recipe={r} onLog={addLog} />
          </div>
        ) : <NotFound to={{ name: 'brew' }} label="Рецепты" />
      }

      case 'edit': {
        const r = route.id ? recipes.find(x => x.id === route.id) : undefined
        if (route.id && !r) return <NotFound to={{ name: 'brew' }} label="Рецепты" />
        return (
          <RecipeEditor
            key={route.id ?? 'new'}
            initial={r}
            profile={profile}
            onSave={saveEditorRecipe}
            onSaveCommitted={() => navigate({ name: 'brew' }, { replace: true })}
            onCancel={() => goBack({ name: 'brew' })}
            onDelete={delRecipe}
            onDeleteCommitted={() => navigate({ name: 'brew' }, { replace: true })}
            pendingDeletion={!!r && Object.hasOwn(deleted, r.id) && deleted[r.id] >= (r.updatedAt ?? 0)}
          />
        )
      }

      case 'beans': return beanBoot.error ? <div role="alert">Список зерна недоступен до восстановления исходных данных.</div> : (
        <BeansList
          beans={beans}
          onOpen={id => navigate({ name: 'bean', id })}
          busy={beanActionBusy || beanState.pending > 0 || beanState.saving}
          onCreate={createBean}
          onDelete={removeBean}
        />
      )

      case 'bean': {
        if (beanBoot.error) return <div role="alert">Запись зерна недоступна до восстановления исходных данных.</div>
        const b = beans.find(x => x.id === route.id)
        return b ? (
          <BeanView
            key={b.id}
            bean={b}
            profile={profile}
            history={logs}
            onOpenGrinder={() => navigate({ name: 'grinder' })}
            onOpenGrindHelp={() => navigate({ name: 'grind' })}
            onOpenAI={() => navigate({ name: 'ai' })}
            onChange={(nb, expected) => editBean(expected ?? b, nb)}
            onBack={() => navigate({ name: 'beans' })}
            onRecommendationChange={setBeanRecipeSelection}
            selection={beanSelectionFor(beanRecipeSelection, b.id)}
            onMakeRecipe={r => queueRecipeChange({ kind: 'create', recipe: r }, { name: 'edit', id: r.id })}
          />
        ) : <NotFound to={{ name: 'beans' }} label="Зерно" />
      }

      case 'cupping': return sessionBoot.error ? <div role="alert">Список каппингов недоступен до восстановления исходных данных.</div> : (
        <CuppingList
          sessions={sessions}
          busy={sessionActionBusy || sessionState.pending > 0 || sessionState.saving}
          onOpen={id => navigate({ name: 'session', id })}
          onCreate={createSession}
          onDelete={removeSession}
        />
      )

      case 'session': {
        if (sessionBoot.error) return <div role="alert">Сессия каппинга недоступна до восстановления исходных данных.</div>
        const s = sessions.find(x => x.id === route.id)
        return s ? (
          <CuppingSessionView
            key={s.id}
            session={s}
            onBack={() => navigate({ name: 'cupping' })}
            onChange={ns => void editSession(s, ns)}
          />
        ) : <NotFound to={{ name: 'cupping' }} label="Каппинги" />
      }

      case 'journal': return (
        <JournalList logs={logs} onOpen={id => navigate({ name: 'entry', id })} />
      )

      case 'entry': {
        const l = logs.find(x => x.id === route.id)
        return l ? (
          <LogView
            key={l.id}
            log={l}
            sourceLog={l.trial ? logs.find(x => x.id === l.trial?.sourceLogId) : l.reference ? logs.find(x => x.id === l.reference?.sourceLogId) : undefined}
            history={logs}
            beans={beans}
            pendingDeletion={Object.hasOwn(deleted, l.id) && deleted[l.id] >= (l.updatedAt ?? 0)}
            onChange={changeLog}
            onBack={() => navigate({ name: 'journal' })}
            repeatPlanAvailable={canRepeatStoredPlan(l)}
            onRepeat={saveRepeatedRecipe}
            onRepeatCommitted={id => {
              repeatDestination.current = id
              navigate({ name: 'timer', id })
            }}
            check={[...grindChecks].filter(c => c.logId === l.id).sort((a, b) => b.at - a.at)[0]}
            onCheckGrind={() => navigate({ name: 'grind', logId: l.id })}
            onDelete={delLog}
            onDeleteCommitted={() => navigate({ name: 'journal' }, { replace: true })}
            onMakeTrial={r => queueRecipeChange({ kind: 'create', recipe: r }, { name: 'timer', id: r.id })}
          />
        ) : <NotFound to={{ name: 'journal' }} label="Журнал" />
      }

      case 'brew': return (
        <div>
          <div className="header">
            <h1>BrewMate ☕</h1>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn" style={{ width: 'auto', marginTop: 0, padding: '10px 14px' }}
                aria-label="Настройки" onClick={() => navigate({ name: 'settings' })}>⚙️</button>
              <button className="btn" style={{ width: 'auto', marginTop: 0, padding: '10px 18px' }}
                aria-label="Новый рецепт" onClick={() => navigate({ name: 'edit' })}>+</button>
            </div>
          </div>
          {recipes.length === 0 && <div className="small">Пока пусто — создай первый рецепт ☕️</div>}
          {recipes.map(r => {
            let draftStatus: 'run' | 'pause' | 'done' | null = null
            try { draftStatus = getActiveBrewSessionStatus(window.localStorage, r.id) } catch { /* Local storage may be unavailable. */ }
            return (
            <div className="card" key={r.id} {...clickableProps(() => navigate({ name: 'timer', id: r.id }))}>
              <div className="grow">
                <div>{r.title}</div>
                <div className="meta">{r.doseG} г · {r.waterG} г воды · {r.tempC}°C{r.grind ? ` · ${formatGrind(r.grind)}` : ''}</div>
                {draftStatus && <div className="small">
                  {draftStatus === 'done'
                    ? 'Чашка готова · Записать в журнал'
                    : 'Незавершённое заваривание · Продолжить'}
                </div>}
              </div>
              <button className={'heart' + (r.favorite ? ' on' : '')}
                aria-label={r.favorite ? 'Убрать из избранного' : 'В избранное'} aria-pressed={!!r.favorite}
                disabled={recipeActionBusy}
                onClick={e => {
                  e.stopPropagation()
                  queueRecipeChange({ kind: 'favorite', expected: r, favorite: !r.favorite })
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

  const activeBeanSelection = route.name === 'bean' && beanRecipeSelection?.beanId === route.id
    ? beanRecipeSelection
    : undefined
  const companionContext = buildContext(route, recipes, beans, logs, activeBeanSelection)
  const companionRecipe = route.name === 'timer'
    ? recipes.find(x => x.id === route.id)
    : undefined

  return (
    <div>
      <main>
        <StorageWarning
          backup={() => ({ recipes, sessions, beans, logs, grindChecks, dialInProfiles: loadDialInProfiles(), photoProfiles: loadPhotoProfiles(), deleted, extractionRecords: loadExtractionRecords() })}
          profile={profile}
        />
        <ProfileEditorControls editor={profileEditor} state={profileState} onExportSource={() => void exportRecordSource(GRINDER_KEY)} />
        {recipeActionBusy && <div className="small" role="status">Сохранение рецепта…</div>}
        {recipeActionError?.hash === location.hash && <div className="small" role="alert">{recipeActionError.message}</div>}
        {(beanState.saving || beanActionBusy) && <div className="small" role="status">Сохранение зерна…</div>}
        {beanState.error && <div className="small" role="alert">{beanState.error}</div>}
        {beanActionError && <div className="small" role="alert">{beanActionError}</div>}
        {beanState.pending > 0 && !beanState.saving && <div className="small">
          Изменения зерна ещё не сохранены. Не закрывайте приложение.
          <button className="btn secondary" onClick={() => void beanQueue.retry()}>Повторить сохранение зерна</button>
          {beanQueue.drafts().map(draft => {
            const name = draft.desired.name || 'Без названия'
            return <div key={draft.desired.id}>
              <div>Несохранённый черновик: {name}</div>
              <button className="btn secondary" onClick={() => {
                downloadText('brewmate-bean-draft.json', JSON.stringify({ kind: 'brewmate-bean-draft', version: 1, ...draft }, null, 2))
              }}>Скачать черновик: {name}</button>
              <button className="btn secondary" onClick={() => {
                if (window.confirm('Отбросить только этот несохранённый черновик и загрузить актуальное зерно? Сначала можно скачать черновик отдельно.')) {
                  void beanQueue.discard(draft.desired, readStoredBeans)
                }
              }}>Отбросить черновик: {name}</button>
              <div className="small">Файл черновика предназначен для просмотра и ручного восстановления, не для обычного импорта.</div>
            </div>
          })}
        </div>}
        {beanBoot.error && <div className="small" role="alert">
          Исходное зерно несовместимо или недоступно. Запись и слияние остановлены.
          <button className="btn secondary" onClick={() => void exportRecordSource('brewmate.beans.v1')}>Скачать исходное зерно</button>
        </div>}
        {sessionBoot.error && <div className="small" role="alert">
          Исходные каппинги несовместимы или недоступны. Запись и слияние остановлены.
          <button className="btn secondary" onClick={() => void exportRecordSource('brewmate.cupping.v1')}>Скачать исходные каппинги</button>
        </div>}
        {sourceExportNotice && <div role="status">{sourceExportNotice}</div>}
        {(sessionState.saving || sessionActionBusy) && <div className="small" role="status">Сохранение каппинга…</div>}
        {sessionState.error && <div className="small" role="alert">{sessionState.error}</div>}
        {sessionActionError && <div className="small" role="alert">{sessionActionError}</div>}
        {sessionState.pending > 0 && !sessionState.saving && <div className="small">
          Изменения каппинга ещё не сохранены. Не закрывайте приложение.
          <button className="btn secondary" onClick={() => void sessionQueue.retry()}>Повторить сохранение каппинга</button>
          {sessionQueue.drafts().map(draft => {
            const name = draft.desired.title || 'Без названия'
            return <div key={draft.desired.id}>
              <div>Несохранённый каппинг: {name} · ID {draft.desired.id}</div>
              <button className="btn secondary" onClick={() => downloadText('brewmate-cupping-draft.json',
                JSON.stringify({ kind: 'brewmate-cupping-draft', version: 1, ...draft }, null, 2))}>Скачать черновик каппинга: {name}</button>
              <button className="btn secondary" onClick={() => {
                if (window.confirm('Отбросить только этот черновик каппинга: ' + name + ' (ID ' + draft.desired.id + ')?')) {
                  void sessionQueue.discard(draft.desired, readStoredSessions)
                }
              }}>Отбросить черновик каппинга: {name}</button>
            </div>
          })}
          <div>Файл черновика предназначен для просмотра и ручного восстановления, не для обычного импорта.</div>
        </div>}
        {content()}
        <Companion context={companionContext}
          recipe={companionRecipe} recipeSelection={activeBeanSelection}
          bean={route.name === "bean" ? beans.find(x => x.id === route.id) : undefined}
          log={route.name === "entry" ? logs.find(x => x.id === route.id) : undefined}
          profile={profile} />
      </main>
      <nav className="tabs" aria-label="Основная навигация">
        <button className={tab === 'brew' ? 'on' : ''} onClick={() => navigate({ name: 'brew' })}>☕ Заваривание</button>
        <button className={tab === 'bean' ? 'on' : ''} onClick={() => navigate({ name: 'beans' })}>🫘 Зерно</button>
        <button className={tab === 'cup' ? 'on' : ''} onClick={() => navigate({ name: 'cupping' })}>🧪 Каппинг</button>
        <button className={tab === 'log' ? 'on' : ''} onClick={() => navigate({ name: 'journal' })}>📓 Журнал</button>
        <button className={tab === 'bench' ? 'on' : ''} onClick={() => navigate({ name: 'bench' })}>AI-тест</button>
      </nav>
    </div>
  )
}
