import { useRef, useState } from 'react'
import { genCode, saveSyncConfig, syncAll } from './sync/sync'
import type { SyncConfig, SyncData } from './sync/sync'
import { emptyData, mergeData, sanitizeData, stableJson } from './sync/merge'
import { CoffeeJSONError, COFFEEJSON_MEDIA_TYPE, parseCoffeeJSON, toCoffeeJSON } from './coffeejson/coffeejson'
import { downloadText } from './download'
import type { GrinderProfile } from './types'
import { assertBeanBackupSnapshotContainsDrafts, assertNoLiveBeanBackupCollision, dialInProfilesToRestore, parseBackupJson, prepareLocalBackupDownload, profileToRestore } from './backup'
import { loadDialInProfiles, sanitizeDialInProfiles } from './beans/dialInProfile'
import { assertLocalJournalWritable, loadRecipeListSnapshot, readStoredBeans, readStoredDeleted, saveRecipeListChange, saveRecipes } from './storage'
import { runStorageWrites } from './storageError'
import { runSync } from './sync/runSync'
import { applyLocalData } from './sync/applyLocal'
import type { RecipeListSnapshot } from './recipeListStorage'

export function SyncSettings({ initial, local, profile, onProfile, onMerged, onRecipesImported, onClose, onOpenGrinder, onOpenAI }: {
  initial: SyncConfig | null
  local: SyncData
  profile: GrinderProfile
  onProfile: (p: GrinderProfile) => void
  onMerged: (d: SyncData) => void
  onRecipesImported: (snapshot: RecipeListSnapshot) => void
  onClose: () => void
  onOpenGrinder: () => void
  onOpenAI: () => void
}) {
  const [c, setC] = useState<SyncConfig>(initial ?? { url: '', anonKey: '', code: '' })
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const [showMemoryCopy, setShowMemoryCopy] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const cjRef = useRef<HTMLInputElement>(null)
  const ready = c.url && c.anonKey && c.code

  const doSync = async () => {
    setBusy(true); setMsg('')
    try {
      assertLocalJournalWritable()
      const result = await runSync({
        fetchMerged: () => syncAll(c, local),
        applyLocal: applyLocalData,
        /* интерфейс обновляем до записи конфига: сырой setItem конфига может бросить,
           и тогда данные на диске новее состояния экрана */
        onMerged,
        saveConfig: () => saveSyncConfig(c),
      })
      setMsg(result.message)
    } catch (e) { setMsg('❌ ' + (e as Error).message) }
    setBusy(false)
  }

  const exportJson = (memoryOnly = false) => {
    try {
      const file = prepareLocalBackupDownload(local, profile, new Date().toISOString(), loadDialInProfiles(), memoryOnly)
      downloadText(file.filename, file.text)
      if (file.recovery) setShowMemoryCopy(true)
      setMsg(file.notice)
    } catch { setMsg('❌ Не удалось скачать копию данных.') }
  }

  /* импорт сливается с текущими данными (как синхронизация), а не заменяет их */
  const importJson = async (f: File) => {
    setMsg('')
    try {
      const raw = parseBackupJson(await f.text())
      assertLocalJournalWritable()
      const incoming = sanitizeData(raw)
      const restored = profileToRestore(raw, profile)
      const rawProfiles = raw && typeof raw === 'object'
        ? sanitizeDialInProfiles((raw as Record<string, unknown>).dialInProfiles)
        : []
      if (!incoming.recipes.length && !incoming.sessions.length && !incoming.beans.length
        && !incoming.logs.length && !incoming.grindChecks.length && !incoming.dialInProfiles.length
        && !incoming.photoProfiles.length && !restored && !rawProfiles.length) {
        throw new Error('в файле нет данных BrewMate')
      }
      // A tab can outlive the snapshot it rendered. Verify and merge the same
      // persisted Bean list rather than overwriting a sibling's saved record.
      const current = { ...local, beans: readStoredBeans() }
      assertBeanBackupSnapshotContainsDrafts(local.beans, current.beans)
      assertNoLiveBeanBackupCollision(current, incoming)
      // A v1 file that only adds fresh recipes must not write unrelated collections.
      const recipeOnlyKeys = ['app', 'version', 'exportedAt', 'recipes', 'sessions', 'beans',
        'logs', 'grindChecks', 'dialInProfiles', 'photoProfiles', 'deleted', 'grinderProfile']
      if (raw && typeof raw === 'object' &&
        'app' in raw && raw.app === 'brewmate' && 'version' in raw && raw.version === 1 &&
        Object.keys(raw).every(key => recipeOnlyKeys.includes(key)) &&
        incoming.recipes.length && !incoming.sessions.length && !incoming.beans.length &&
        !incoming.logs.length && !incoming.grindChecks.length && !incoming.dialInProfiles.length &&
        !incoming.photoProfiles.length && !Object.keys(incoming.deleted).length && !restored && !rawProfiles.length) {
        const previous = loadRecipeListSnapshot()
        const knownIds = new Set(previous.recipes.map(recipe => recipe.id))
        // Updating an existing recipe or replaying a marked ID stays outside this slice.
        const confirmedDeleted = readStoredDeleted()
        if (incoming.recipes.every(recipe => !knownIds.has(recipe.id) &&
          !Object.hasOwn(confirmedDeleted, recipe.id) && !Object.hasOwn(local.deleted, recipe.id))) {
          const next = [...previous.recipes, ...incoming.recipes].sort((a, b) => b.createdAt - a.createdAt)
          const saved = saveRecipeListChange(previous, next)
          if (!saved) throw new Error('Не удалось сохранить список рецептов. Остальные данные не изменились.')
          onRecipesImported(saved)
          setMsg(`✅ Импортировано: рецептов ${incoming.recipes.length} (добавлено к текущим рецептам)`)
          return
        }
      }
      // Full imports write the entire marker map. An unseen committed deletion,
      // or a local intent whose write failed, must not be replaced by this import.
      const confirmedDeleted = readStoredDeleted()
      if (stableJson(local.deleted) !== stableJson(confirmedDeleted)) {
        throw new Error('Состояние удалений изменилось или не сохранено. Проверьте изменения в открытых вкладках. Импорт остановлен до записи.')
      }
      const merged = mergeData({ ...current, deleted: confirmedDeleted }, incoming)
      const dialInProfiles = rawProfiles.length
        ? dialInProfilesToRestore(raw, loadDialInProfiles())
        : merged.dialInProfiles
      const dataToApply = { ...merged, dialInProfiles }
      const failed = applyLocalData(dataToApply, restored ?? undefined)
      if (failed.length) {
        setMsg('❌ Импорт не применён в интерфейсе. Ошибка локальной записи: ' + failed.join(', ') + '. Часть ключей могла сохраниться; проверьте резервную копию.')
        return
      }
      onMerged(dataToApply)
      if (restored) onProfile(restored)
      setMsg(
        `✅ Импортировано: рецептов ${incoming.recipes.length}, зерна ${incoming.beans.length}, ` +
        `каппингов ${incoming.sessions.length}, завариваний ${incoming.logs.length}, ` +
        `замеров помола ${incoming.grindChecks.length}, dial-in-профилей ${incoming.dialInProfiles.length}, ` +
        `фото-профилей ${incoming.photoProfiles.length}, профилей настройки ${rawProfiles.length}${restored ? ', кофемолка восстановлена' : ''} (слито с текущими данными)`,
      )
    } catch (e) { setMsg('❌ Импорт: ' + (e as Error).message) }
  }

  /* обмен рецептами с другими приложениями (формат CoffeeJSON) */
  const exportCoffeeJSON = () => {
    if (!local.recipes.length) { setMsg('❌ Нет рецептов для экспорта'); return }
    downloadText(`brewmate-recipes-${new Date().toISOString().slice(0, 10)}.json`, toCoffeeJSON(local.recipes), COFFEEJSON_MEDIA_TYPE)
    setMsg(`✅ Экспортировано рецептов: ${local.recipes.length} (CoffeeJSON)`)
  }

  const importCoffeeJSON = async (f: File) => {
    setMsg('')
    try {
      if (f.size > 2_000_000) throw new CoffeeJSONError('not_a_document', 'файл больше 2 МБ — это не рецепты')
      const res = parseCoffeeJSON(await f.text())
      if (res.recipes.length) {
        const merged = mergeData(local, { ...emptyData(), recipes: res.recipes })
        const failed = runStorageWrites([{ key: 'рецепты', write: () => saveRecipes(merged.recipes) }])
        if (failed.length) {
          setMsg('❌ Импорт CoffeeJSON не применён: не удалось сохранить рецепты на устройстве. Проверьте резервную копию.')
          return
        }
        onMerged(merged)
      }
      const lines = [
        res.recipes.length ? `✅ Импортировано рецептов: ${res.recipes.length}` : '❌ Ни один рецепт не подошёл',
        ...res.skipped.map(x => `пропущен «${x.title}»: ${x.reason}`),
        ...res.notes,
      ]
      setMsg(lines.join('\n'))
    } catch (e) { setMsg('❌ Импорт CoffeeJSON: ' + (e as Error).message) }
  }

  return (
    <div>
      <button className="back" onClick={onClose}>← Назад</button>
      <h1>Настройки</h1>

      <button className="btn secondary" style={{ marginTop: 0 }} onClick={onOpenGrinder}>🔧 Моя кофемолка</button>
      <button className="btn secondary" onClick={onOpenAI}>🤖 AI: свой ключ (для продвинутых)</button>

      <div className="small">Данные и синхронизация ☁️</div>

      <div className="small">
        Один код — общие данные на всех устройствах. На втором телефоне введи те же URL, key и код.
      </div>

      <div className="row"><label>URL</label>
        <input value={c.url} onChange={e => setC({ ...c, url: e.target.value })} placeholder="https://xxx.supabase.co" /></div>
      <div className="row"><label>anon key</label>
        <input value={c.anonKey} onChange={e => setC({ ...c, anonKey: e.target.value })} placeholder="eyJ…" /></div>
      <div className="row"><label>Код</label>
        <input value={c.code} onChange={e => setC({ ...c, code: e.target.value })} placeholder="BM-…" />
        <button className="btn secondary" style={{ width: 'auto', margin: 0, padding: '10px 14px' }}
          aria-label="Сгенерировать код" onClick={() => setC({ ...c, code: genCode() })}>🎲</button>
      </div>

      {msg && <div className="small" style={{ wordBreak: 'break-word', whiteSpace: 'pre-line' }}>{msg}</div>}

      <button className="btn" disabled={!ready || busy} onClick={doSync}>
        {busy ? 'Синхронизирую…' : '🔄 Синхронизировать'}
      </button>
      <button className="btn secondary" disabled={!ready}
        onClick={() => {
          if (!saveSyncConfig(c)) {
            setMsg('❌ Настройки подключения не сохранились на устройстве.')
            return
          }
          setMsg('✅ Настройки сохранены') }}>
        Сохранить настройки
      </button>

      <div className="small">Резервная копия (JSON: рецепты, зерно, каппинги, журнал, замеры помола, «Моя кофемолка» и профили настройки)</div>
      <input ref={fileRef} type="file" accept="application/json,.json" hidden
        onChange={e => { const f = e.target.files?.[0]; if (f) importJson(f); e.currentTarget.value = '' }} />
      <button className="btn secondary" onClick={() => exportJson()}>⬇️ Скачать копию</button>
      {showMemoryCopy && <button className="btn secondary" onClick={() => exportJson(true)}>Скачать отдельную копию из памяти</button>}
      <button className="btn secondary" onClick={() => fileRef.current?.click()}>⬆️ Загрузить из файла</button>

      <div className="small">
        Обмен рецептами с другими приложениями — открытый формат CoffeeJSON (рецепты, без журнала и зерна)
      </div>
      <input ref={cjRef} type="file" accept="application/json,.json" hidden
        onChange={e => { const f = e.target.files?.[0]; if (f) importCoffeeJSON(f); e.currentTarget.value = '' }} />
      <button className="btn secondary" onClick={exportCoffeeJSON}>⬇️ Рецепты в CoffeeJSON</button>
      <button className="btn secondary" onClick={() => cjRef.current?.click()}>⬆️ Рецепты из CoffeeJSON</button>
    </div>
  )
}
