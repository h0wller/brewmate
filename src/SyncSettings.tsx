import { useRef, useState } from 'react'
import { withJournalMutation, withJournalRead } from './journalMutation'
import { emptyProfile } from './grinders/profile'
import { confirmProfileRestoreUnderLock, planProfileRestoreUnderLock } from './grinders/profileEditor'
import { genCode, saveSyncConfig, syncAll } from './sync/sync'
import type { SyncConfig, SyncData } from './sync/sync'
import { emptyData, mergeData, sanitizeData } from './sync/merge'
import { CoffeeJSONError, COFFEEJSON_MEDIA_TYPE, parseCoffeeJSON, toCoffeeJSON } from './coffeejson/coffeejson'
import { downloadText } from './download'
import type { GrinderProfile } from './types'
import { assertNoLiveBeanBackupCollision, dialInProfilesToRestore, parseBackupJson, prepareLocalBackupDownload, profileToRestore } from './backup'
import { loadDialInProfiles, sanitizeDialInProfiles } from './beans/dialInProfile'
import { readStoredDeleted, readStoredRecipes, saveRecipes } from './storage'
import { migrateGrind } from './grinders/grind'
import { runStorageWrites } from './storageError'
import { runSync } from './sync/runSync'
import { applyLocalData, mergeLocalBackup, readLocalSyncData } from './sync/applyLocal'
import { captureMergeInput } from './sync/mergeInputGuard'

export function SyncSettings({ initial, local, profile, assertMergeReady, assertProfileRestoreReady, onProfile, onMerged, onRecipesMerged, onClose, onOpenGrinder, onOpenAI }: {
  initial: SyncConfig | null
  local: SyncData
  profile: GrinderProfile
  assertMergeReady: () => void
  assertProfileRestoreReady: () => void
  onProfile: (p: GrinderProfile) => void
  onMerged: (d: SyncData) => void
  onRecipesMerged: (recipes: SyncData['recipes'], deleted: SyncData['deleted']) => void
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
      // Refuse rather than overwrite uncoordinated collections after network I/O.
      let expected: ReturnType<typeof captureMergeInput> | undefined
      const checkSnapshot = () => {
        const snapshot = captureMergeInput(local)
        if (expected && (expected.sessions !== snapshot.sessions || expected.beans !== snapshot.beans || expected.deleted !== snapshot.deleted)) {
          throw new Error('Локальные данные изменились. Обновите данные и повторите синхронизацию.')
        }
        expected ??= snapshot
      }
      const readLocal = () => {
        assertMergeReady()
        checkSnapshot()
        return readLocalSyncData(local)
      }
      await withJournalMutation(readLocal) // Reject protected data before touching the network.
      const result = await runSync({
        fetchMerged: () => syncAll(c, readLocal),
        withLocalMutation: withJournalMutation,
        applyLocal: merged => {
          assertMergeReady()
          checkSnapshot()
          return applyLocalData(merged)
        },
        // Publish the confirmed fresh local projection, not the network snapshot.
        onMerged: merged => onMerged(readLocalSyncData(merged)),
        saveConfig: () => saveSyncConfig(c),
      })
      setMsg(result.message)
    } catch (error) {
      setMsg('❌ ' + (error instanceof Error ? error.message : String(error)))
    }
    setBusy(false)
  }

  const exportJson = async (memoryOnly = false) => {
    try {
      const file = await withJournalRead(() => prepareLocalBackupDownload(local, profile, new Date().toISOString(), loadDialInProfiles(), memoryOnly))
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
      const incoming = sanitizeData(raw)
      const hasIncomingProfile = profileToRestore(raw, emptyProfile()) !== null
      const rawProfiles = raw && typeof raw === 'object'
        ? sanitizeDialInProfiles((raw as Record<string, unknown>).dialInProfiles)
        : []
      await withJournalMutation(() => {
        assertMergeReady()
        const restored = hasIncomingProfile ? planProfileRestoreUnderLock(raw, profileToRestore) : null
        if (restored) assertProfileRestoreReady()
        if (!incoming.recipes.length && !incoming.sessions.length && !incoming.beans.length
          && !incoming.logs.length && !incoming.grindChecks.length && !incoming.dialInProfiles.length
          && !incoming.photoProfiles.length && !incoming.extractionRecords?.length && !restored && !rawProfiles.length) {
          throw new Error('в файле нет данных BrewMate для восстановления; настроенная кофемолка не заменяется')
        }
        captureMergeInput(local)
        assertNoLiveBeanBackupCollision(readLocalSyncData(local), incoming)
        const merged = mergeLocalBackup(local, incoming)
        const dialInProfiles = rawProfiles.length
          ? dialInProfilesToRestore(raw, loadDialInProfiles())
          : merged.dialInProfiles
        const dataToApply = { ...merged, dialInProfiles }
        const failed = applyLocalData(dataToApply, restored ?? undefined, incoming.logs)
        if (restored && !failed.includes('профиль кофемолки') && !confirmProfileRestoreUnderLock(restored)) failed.push('профиль кофемолки: запись не подтверждена')
        if (failed.length) {
          setMsg('❌ Импорт не применён в интерфейсе. Ошибка локальной записи: ' + failed.join(', ') + '. Часть ключей могла сохраниться; проверьте резервную копию.')
          return
        }
        onMerged(readLocalSyncData(dataToApply))
        if (restored) onProfile(restored)
        setMsg(
          `✅ Импортировано: рецептов ${incoming.recipes.length}, зерна ${incoming.beans.length}, ` +
          `каппингов ${incoming.sessions.length}, завариваний ${incoming.logs.length}, ` +
          `замеров помола ${incoming.grindChecks.length}, dial-in-профилей ${incoming.dialInProfiles.length}, ` +
          `фото-профилей ${incoming.photoProfiles.length}, профилей настройки ${rawProfiles.length}${restored ? ', кофемолка восстановлена' : ''} (слито с текущими данными)`,
        )
      })
    } catch (e) { setMsg('❌ Импорт: ' + (e as Error).message) }
  }

  /* обмен рецептами с другими приложениями (формат CoffeeJSON) */
  const exportCoffeeJSON = async () => {
    try {
      const recipes = await withJournalRead(() => {
        const deleted = readStoredDeleted()
        return readStoredRecipes().filter(r => !Object.hasOwn(deleted, r.id) || (r.updatedAt ?? 0) > deleted[r.id]).map(migrateGrind)
      })
      if (!recipes.length) { setMsg('❌ Нет рецептов для экспорта'); return }
      downloadText(`brewmate-recipes-${new Date().toISOString().slice(0, 10)}.json`, toCoffeeJSON(recipes), COFFEEJSON_MEDIA_TYPE)
      setMsg(`✅ Экспортировано рецептов: ${recipes.length} (CoffeeJSON)`)
    } catch { setMsg('❌ Не удалось прочитать сохранённые рецепты для экспорта.') }
  }

  const importCoffeeJSON = async (f: File) => {
    setMsg('')
    try {
      if (f.size > 2_000_000) throw new CoffeeJSONError('not_a_document', 'файл больше 2 МБ — это не рецепты')
      const res = parseCoffeeJSON(await f.text())
      if (res.recipes.length) {
        await withJournalMutation(() => {
          assertMergeReady()
          // CoffeeJSON creates new IDs. Reject collisions; never overwrite a
          // current entity or reuse a confirmed deletion ID as a new recipe.
          const recipes = readStoredRecipes()
          const deleted = readStoredDeleted()
          const ids = new Set(recipes.map(r => r.id))
          for (const recipe of res.recipes) {
            if (!recipe.id || ids.has(recipe.id) || Object.hasOwn(deleted, recipe.id)) {
              throw new Error('конфликт идентификаторов рецептов; импорт остановлен')
            }
            ids.add(recipe.id)
          }
          const merged = mergeData({ ...emptyData(), recipes, deleted }, { ...emptyData(), recipes: res.recipes })
          const failed = runStorageWrites([{ key: 'рецепты', write: () => saveRecipes(merged.recipes) }])
          if (failed.length) {
            throw new Error('не удалось сохранить рецепты на устройстве. Проверьте резервную копию.')
          }
          onRecipesMerged(merged.recipes.map(migrateGrind), deleted)
        })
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
