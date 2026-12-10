import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { BeanProfile, BrewLog, CuppingSession, LogDraft, Recipe } from './types'
import {
  loadBeans, loadChecks, loadDeleted, loadLogs, loadRecipeListSnapshot, loadSessions,
  saveBeans, saveChecks, saveDeleted, saveLogs, saveRecipeListChange, saveSessions, uid,
  deleteJournalEntry, saveJournalChange, prependRepeatedRecipe, canRepeatStoredPlan,
} from './storage'
import { loadPhotoProfiles } from './grind/store'
import { loadDialInProfiles } from './beans/dialInProfile'
import { stamp } from './sync/merge'
import type { GrindCheck } from './grind/store'
import { StorageWarning } from './StorageWarning'
import type { Tombstones } from './sync/merge'
import { BrewTimer } from './BrewTimer'
import { RecipeEditor } from './RecipeEditor'
import { FirstBrewCard } from './FirstBrewCard'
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
import { withJournalRead } from './journalMutation'
import { downloadText } from './download'
import { shellSectionOf } from './route'
import { LiveNavigation, LabHome } from './ui/shell/LiveNavigation'
import type { Route } from './route'
import { goBack, navigate, useRoute } from './useRoute'
import { clickableProps } from './a11y'
import { VisionBench } from './VisionBench'
import { SkillLevelPicker } from './companion/SkillLevelPicker'
import { Companion } from './companion/Companion'
import { buildContext } from './companion/context'
import { clearActiveBrewSession, getActiveBrewSessionStatus } from './brewlog/activeSession'
import { createBrewLogProvenance } from './brewlog/provenance'
import { carryLogGrindSource } from './brewlog/grindSource'
import type { RepeatPlan } from './brewlog/repeatPlan'
import { reportStorageError } from './storageError'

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

export default function App() {
  const route = useRoute()
  const section = shellSectionOf(route)
  const recipesHeading = useRef<HTMLHeadingElement>(null)
  const focusRecipes = useRef(false)
  const openBrew = () => {
    if (route.name === 'brew') recipesHeading.current?.focus()
    else {
      focusRecipes.current = true
      navigate({ name: 'brew' })
    }
  }

  const [recipeSnapshot, setRecipeSnapshot] = useState(loadRecipeListSnapshot)
  const recipes = recipeSnapshot.recipes
  const rawRecipes = recipeSnapshot.raw
  const recipesAreEmpty = rawRecipes === null ||
    (typeof rawRecipes === 'string' && /^\[\s*\]$/.test(rawRecipes.trim()))
  const recipesUnavailable = recipes.length === 0 && !recipesAreEmpty
  const repeatDestination = useRef<string | null>(null)
  // Persist local changes before publishing the next projection. A rejected
  // stale snapshot must not navigate away or publish deletion intent.
  const saveRecipeChange = (next: Recipe[], favoriteId?: string): boolean => {
    const saved = saveRecipeListChange(recipeSnapshot, next, favoriteId)
    if (!saved) return false
    setRecipeSnapshot(saved)
    return true
  }

  const [sessions, setSessions] = useState<CuppingSession[]>(loadSessions)
  useEffect(() => { saveSessions(sessions) }, [sessions])

  const [beans, setBeans] = useState<BeanProfile[]>(loadBeans)
  const [beanRecipeSelection, setBeanRecipeSelection] = useState<BeanRecipeSelection | null>(null)
  useEffect(() => { saveBeans(beans) }, [beans])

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
  const exportProfileSource = async () => {
    try {
      const raw = await withJournalRead(() => localStorage.getItem(GRINDER_KEY))
      if (raw === null) throw new Error('Исходный профиль отсутствует.')
      downloadText(GRINDER_KEY + '.raw.txt', raw, 'text/plain')
    } catch (error) { reportStorageError(GRINDER_KEY, error) }
  }

  const [logs, setLogs] = useState<BrewLog[]>(loadLogs)
  const savedLogs = useRef<BrewLog[] | null>(null)
  useEffect(() => {
    if (savedLogs.current !== logs && saveLogs(logs)) savedLogs.current = logs
  }, [logs])
  const publishSavedLogs = (next: BrewLog[]) => {
    savedLogs.current = next
    setLogs(next)
  }

  /* замеры помола: входят в копию и синхронизацию, как журнал */
  const [grindChecks, setGrindChecks] = useState<GrindCheck[]>(loadChecks)
  useEffect(() => { saveChecks(grindChecks) }, [grindChecks])

  /* метки удалений: без них синхронизация вернёт удалённое обратно */
  const [deleted, setDeleted] = useState<Tombstones>(loadDeleted)
  const savedDeleted = useRef<Tombstones | null>(null)
  const pendingUnrelatedDeletes = useRef(new Map<string, number>())
  useEffect(() => {
    if (savedDeleted.current !== deleted && saveDeleted(deleted)) {
      savedDeleted.current = deleted
      acknowledgeDeletionIntents(pendingUnrelatedDeletes.current, deleted)
    }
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

  const upsertRecipe = (r: Recipe): boolean => {
    const s = stamp(r)
    if (!saveRecipeChange(recipes.some(x => x.id === s.id) ? recipes.map(x => x.id === s.id ? s : x) : [s, ...recipes])) return false
    navigate({ name: 'brew' }, { replace: true })
    return true
  }
  const saveRepeatedRecipe = (log: BrewLog, plan: RepeatPlan): string | undefined => {
    if (repeatDestination.current) return
    const recipe = stamp({ ...plan, id: uid(), createdAt: Date.now() })
    const result = prependRepeatedRecipe(recipe, log, deleted, pendingUnrelatedDeletes.current)
    if ('error' in result) return result.error
    // Publish the confirmed deletion map alongside the fresh recipes. Do not
    // re-write either key through an effect or acknowledge unconfirmed intent.
    publishSavedDeleted(result.deleted)
    setRecipeSnapshot({ recipes: result.recipes, raw: result.raw })
    repeatDestination.current = recipe.id
    navigate({ name: 'timer', id: recipe.id })
  }
  const delRecipe = (id: string) => {
    if (!saveRecipeChange(recipes.filter(x => x.id !== id))) return
    try { clearActiveBrewSession(window.localStorage, id) }
    catch (error) { reportStorageError('brewmate.active-brew.v1', error) }
    markDeleted(id)
    navigate({ name: 'brew' }, { replace: true })
  }

  /* таймер → запись в журнал → экран записи (там оценка, зерно, заметки) */
  const addLog = (d: LogDraft): boolean => {
    const now = Date.now()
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
    const nextLogs = [l, ...logs]
    if (!saveJournalChange(logs, nextLogs)) return false
    publishSavedLogs(nextLogs)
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
    publishSavedLogs(next)
    return true
  }
  const delLog = (id: string): boolean => {
    const result = deleteJournalEntry(logs, id, Date.now(), pendingUnrelatedDeletes.current)
    if (result.status === 'failed') return false
    // A marker may be committed even when removing the entry fails.
    // Publish only the confirmed marker; keep the entry and route in place.
    publishSavedDeleted(result.deleted)
    if (result.status === 'marker_only') return false
    publishSavedLogs(result.logs)
    navigate({ name: 'journal' }, { replace: true })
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
          local={{ recipes, sessions, beans, logs, grindChecks, dialInProfiles: loadDialInProfiles(), photoProfiles: loadPhotoProfiles(), deleted }}
          profile={profile}
          assertProfileRestoreReady={profileEditor.assertRestoreReady}
          onProfile={() => {
            if (!profileEditor.refresh()) throw new Error('Восстановление записано, но профиль не удалось перечитать. Проверьте сохранённые данные.')
          }}
          onMerged={d => {
            /* профили помола уже записаны в SyncSettings до onMerged; повторная запись здесь
               маскировала бы сбой, поэтому только состояние интерфейса */
            // Sync/import have already persisted this list before onMerged.
            setRecipeSnapshot({ recipes: d.recipes, raw: JSON.stringify(d.recipes) })
            setSessions(d.sessions); setBeans(d.beans)
            setLogs(d.logs); setGrindChecks(d.grindChecks); setDeleted(d.deleted)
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

      case 'lab': return <LabHome onOpen={navigate} />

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
            key={route.id ? 'existing:' + route.id : route.preset ? 'preset:' + route.preset : 'custom:new'}
            initial={r}
            preset={route.preset}
            profile={profile}
            onSave={upsertRecipe}
            onCancel={() => goBack({ name: 'brew' })}
            onDelete={delRecipe}
          />
        )
      }

      case 'beans': return (
        <BeansList
          beans={beans}
          onOpen={id => navigate({ name: 'bean', id })}
          onCreate={() => {
            const b: BeanProfile = stamp({ id: uid(), name: '', createdAt: Date.now() })
            setBeans(bs => [b, ...bs])
            navigate({ name: 'bean', id: b.id })
          }}
          onDelete={id => { markDeleted(id); setBeans(bs => bs.filter(x => x.id !== id)) }}
        />
      )

      case 'bean': {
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
            onChange={nb => setBeans(bs => bs.map(x => x.id === nb.id ? stamp(nb) : x))}
            onBack={() => navigate({ name: 'beans' })}
            onRecommendationChange={setBeanRecipeSelection}
            selection={beanSelectionFor(beanRecipeSelection, b.id)}
            onMakeRecipe={r => {
              if (!saveRecipeChange([stamp(r), ...recipes])) return
              navigate({ name: 'edit', id: r.id })
            }}
          />
        ) : <NotFound to={{ name: 'beans' }} label="Зерно" />
      }

      case 'cupping': return (
        <CuppingList
          sessions={sessions}
          onOpen={id => navigate({ name: 'session', id })}
          onCreate={s => { setSessions(ss => [stamp(s), ...ss]); navigate({ name: 'session', id: s.id }) }}
          onDelete={id => { markDeleted(id); setSessions(ss => ss.filter(x => x.id !== id)) }}
        />
      )

      case 'session': {
        const s = sessions.find(x => x.id === route.id)
        return s ? (
          <CuppingSessionView
            key={s.id}
            session={s}
            onBack={() => navigate({ name: 'cupping' })}
            onChange={ns => setSessions(ss => ss.map(x => x.id === ns.id ? stamp(ns) : x))}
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
            check={[...grindChecks].filter(c => c.logId === l.id).sort((a, b) => b.at - a.at)[0]}
            onCheckGrind={() => navigate({ name: 'grind', logId: l.id })}
            onDelete={delLog}
            onMakeTrial={r => {
              const saved = stamp(r)
              if (!saveRecipeChange([saved, ...recipes])) return
              navigate({ name: 'timer', id: saved.id })
            }}
          />
        ) : <NotFound to={{ name: 'journal' }} label="Журнал" />
      }

      case 'brew': return (
        <div>
          <div className="header">
            <div className="bmux-today-brand"><span className="bmux-kicker">BrewMate</span><h1>Сегодня</h1></div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn" style={{ width: 'auto', marginTop: 0, padding: '10px 14px' }}
                aria-label="Настройки" onClick={() => navigate({ name: 'settings' })}>⚙️</button>
              <button className="btn" style={{ width: 'auto', marginTop: 0, padding: '10px 18px' }}
                aria-label="Новый рецепт" onClick={() => navigate({ name: 'edit' })}>+</button>
            </div>
          </div>
          <div className="bmux-today-overview">
            <span className="bmux-kicker">Твоя кофейная лаборатория</span>
            <p>Рецептов: {recipesUnavailable ? 'не удалось прочитать' : recipes.length} · Записей: {logs.length}</p>
          </div>
          <h2 className="bmux-recipes-heading" tabIndex={-1} ref={node => {
            recipesHeading.current = node
            if (node && focusRecipes.current) {
              focusRecipes.current = false
              node.focus()
            }
          }}>Рецепты</h2>
          {recipesUnavailable && <p role="status">Не удалось прочитать список рецептов. Перезагрузите страницу и проверьте доступ к хранилищу.</p>}
          {recipesAreEmpty && <FirstBrewCard
            onStart={() => navigate({ name: 'edit', preset: 'v60-starter' })}
            onCreate={() => navigate({ name: 'edit' })}
          />}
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
                onClick={e => {
                  e.stopPropagation()
                  saveRecipeChange(recipes.map(x => x.id === r.id ? stamp({ ...x, favorite: !x.favorite }) : x), r.id)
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
          backup={() => ({ recipes, sessions, beans, logs, grindChecks, dialInProfiles: loadDialInProfiles(), photoProfiles: loadPhotoProfiles(), deleted })}
          profile={profile}
        />
        <ProfileEditorControls editor={profileEditor} state={profileState} onExportSource={() => void exportProfileSource()} />
        {content()}
        <Companion context={companionContext}
          recipe={companionRecipe} recipeSelection={activeBeanSelection}
          bean={route.name === "bean" ? beans.find(x => x.id === route.id) : undefined}
          log={route.name === "entry" ? logs.find(x => x.id === route.id) : undefined}
          profile={profile} />
      </main>
      <LiveNavigation section={section} onOpen={navigate} onBrew={openBrew} />
    </div>
  )
}
