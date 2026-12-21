import { useId, useRef, useState } from 'react'
import './settings.css'
import { genCode, saveSyncConfig, syncAll } from './sync/sync'
import type { SyncConfig, SyncData } from './sync/sync'
import { emptyData, mergeData, sanitizeData, stableJson } from './sync/merge'
import { CoffeeJSONError, COFFEEJSON_MEDIA_TYPE, parseCoffeeJSON, toCoffeeJSON } from './coffeejson/coffeejson'
import { downloadText } from './download'
import type { GrinderProfile, Recipe } from './types'
import { assertNoLiveBeanBackupCollision, assertNoLiveCupBackupCollision, assertOpaqueCupFieldsRetained, dialInProfilesToRestore, parseBackupJson, prepareLocalBackupDownload, profileToRestore } from './backup'
import { loadDialInProfiles, sanitizeDialInProfiles } from './beans/dialInProfile'
import { assertLocalJournalWritable, readJournalForBackup, readStoredBeans, readStoredDeleted, saveRecipes } from './storage'
import { runStorageWrites } from './storageError'
import { runSync } from './sync/runSync'
import { applyLocalData } from './sync/applyLocal'
import { loadWaterProfiles, mergeWaterProfiles, saveWaterProfiles, waterProfilesFrom } from './water/profiles'
import { bottlesFrom, loadBottles, mergeBottles, saveBottles } from './water/bottles'
import { withJournalMutation } from './journalMutation'
import { commitExtractionRestore, extractionImportRecords, planExtractionRestore } from './extraction/backupRecords'
import { EXTRACTION_RECORDS_KEY } from './extraction/storedHistoryReader'
import { applyPersonalRestore, collectPersonalBackup, localPersonalState, planPersonalRestore, readPersonalBackup, unreadableCva } from './backupPersonal'

export function SyncSettings({ initial, local, profile, onProfile, onMerged, onRecipesImported, assertBeansIdle, onClose, onOpenGrinder, onOpenAI }: {
  initial: SyncConfig | null
  local: SyncData
  profile: GrinderProfile
  onProfile: (p: GrinderProfile) => void
  onMerged: (d: SyncData) => void
  onRecipesImported: (recipes: Recipe[]) => void
  assertBeansIdle: () => void
  onClose: () => void
  onOpenGrinder: () => void
  onOpenAI: () => void
}) {
  const [c, setC] = useState<SyncConfig>(initial ?? { url: '', anonKey: '', code: '' })
  const id = useId()
  const [syncMsg, setSyncMsg] = useState('')
  const [backupMsg, setBackupMsg] = useState('')
  const [recipeMsg, setRecipeMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const [showMemoryCopy, setShowMemoryCopy] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const cjRef = useRef<HTMLInputElement>(null)
  const syncCodeRef = useRef<HTMLInputElement>(null)
  const ready = c.url && c.anonKey && c.code

  const freshBeanSnapshot = () => {
    assertBeansIdle()
    assertLocalJournalWritable()
    return { ...local, beans: readStoredBeans(), deleted: readStoredDeleted() }
  }
  const beanSignature = ({ beans, deleted }: SyncData) => stableJson({ beans, deleted })
  const doSync = async () => {
    setBusy(true); setSyncMsg('')
    try {
      const snapshot = await withJournalMutation(freshBeanSnapshot)
      const result = await runSync({
        fetchMerged: () => syncAll(c, snapshot),
        applyLocal: merged => withJournalMutation(() => {
          if (beanSignature(freshBeanSnapshot()) !== beanSignature(snapshot)) {
            throw new Error('Зерно или метки удаления изменились. Локальные данные не перезаписаны.')
          }
          const failures = applyLocalData(merged)
          if (!failures.length) onMerged(merged)
          return failures
        }),
        // The UI projection is already published under the same lock as the local write.
        onMerged: () => undefined,
        saveConfig: () => saveSyncConfig(c),
      })
      setSyncMsg(result.message)
    } catch (e) { setSyncMsg('❌ ' + (e as Error).message) }
    setBusy(false)
  }

  const exportJson = (memoryOnly = false) => {
    try {
      const file = prepareLocalBackupDownload(local, profile, new Date().toISOString(), loadDialInProfiles(), memoryOnly)
      downloadText(file.filename, file.text)
      if (file.recovery) setShowMemoryCopy(true)
      setBackupMsg(file.notice)
    } catch { setBackupMsg('❌ Не удалось скачать копию данных.') }
  }

  /* импорт сливается с текущими данными (как синхронизация), а не заменяет их */
  const importJson = async (f: File) => {
    setBackupMsg('')
    try {
      const raw = parseBackupJson(await f.text())
      const rawObject = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
      // A malformed v1 personal section throws here, before any write; an unknown version is ignored below.
      const personal = readPersonalBackup(rawObject.personal)
      const personalUnknown = rawObject.personal !== undefined && personal === undefined
      assertLocalJournalWritable()
      const incoming = sanitizeData(raw)
      const measurements = extractionImportRecords(raw, incoming.logs, incoming.deleted)
      const restored = profileToRestore(raw, profile)
      const rawProfiles = raw && typeof raw === 'object'
        ? sanitizeDialInProfiles((raw as Record<string, unknown>).dialInProfiles)
        : []
      const water = waterProfilesFrom(raw)
      const concentrates = bottlesFrom(raw)
      let waterAdded = 0
      let concentratesAdded = 0
      let personalReport: string[] = []
      let personalFailed: string[] = []
      let cvaUnreadable = false
      const onlyWater = !incoming.recipes.length && !incoming.sessions.length && !incoming.beans.length
        && !incoming.logs.length && !incoming.grindChecks.length && !incoming.dialInProfiles.length
        && !incoming.photoProfiles.length && !restored && !rawProfiles.length && !personal
      if (onlyWater && !water.length && !concentrates.length) throw new Error('в файле нет данных BrewMate')
      const failed = await withJournalMutation(() => {
        const currentWater = water.length ? loadWaterProfiles() : []
        const mergedWater = mergeWaterProfiles(currentWater, water)
        waterAdded = mergedWater.length - currentWater.length
        const currentBottles = concentrates.length ? loadBottles() : []
        const mergedBottles = mergeBottles(currentBottles, concentrates)
        concentratesAdded = mergedBottles.length - currentBottles.length
        // A file containing only water must not trigger writes to the journal,
        // even when an otherwise empty backup still contains deletion markers.
        if (onlyWater && !measurements?.length) {
          if (waterAdded) saveWaterProfiles(currentWater, mergedWater)
          if (concentratesAdded) saveBottles(currentBottles, mergedBottles)
          return []
        }
        const snapshot = freshBeanSnapshot()
        assertNoLiveBeanBackupCollision(snapshot, incoming)
        const currentJournal = readJournalForBackup()
        if (currentJournal.entries === null) throw new Error('Исходный журнал несовместим.')
        const merged = mergeData({ ...snapshot, logs: currentJournal.entries }, incoming)
        const measurementPlan = planExtractionRestore(
          localStorage.getItem(EXTRACTION_RECORDS_KEY), measurements, merged.logs, merged.deleted, currentJournal.entries,
        )
        assertNoLiveCupBackupCollision(currentJournal.entries, incoming.logs, merged.deleted)
        assertOpaqueCupFieldsRetained(currentJournal.entries, raw, merged)
        const dialInProfiles = rawProfiles.length
          ? dialInProfilesToRestore(raw, loadDialInProfiles())
          : merged.dialInProfiles
        const dataToApply = { ...merged, dialInProfiles }
        // Only exact IDs of records that exist on both sides: local personal values always win a conflict.
        cvaUnreadable = unreadableCva()
        const personalPlan = personal
          ? planPersonalRestore(cvaUnreadable ? { ...personal, cva: [] } : personal, localPersonalState(collectPersonalBackup()),
            { logs: merged.logs, recipes: merged.recipes, deleted: merged.deleted })
          : null
        const failures = applyLocalData(dataToApply, restored ?? undefined)
        if (!failures.length && measurementPlan) {
          try {
            const confirmed = readJournalForBackup()
            if (confirmed.entries === null ||
                !commitExtractionRestore(measurementPlan, localStorage, confirmed.entries, readStoredDeleted())) {
              failures.push(EXTRACTION_RECORDS_KEY)
            }
          } catch {
            failures.push(EXTRACTION_RECORDS_KEY)
          }
        }
        if (failures.length) return failures
        if (personalPlan) {
          personalReport = personalPlan.report
          personalFailed = applyPersonalRestore(personalPlan).failed
        }

        // These keys are already persisted. A separate water write cannot undo them.
        onMerged(dataToApply)
        if (restored) onProfile(restored)
        if (waterAdded) {
          try { saveWaterProfiles(currentWater, mergedWater) }
          catch {
            throw new Error('Не удалось восстановить только профили воды. Остальные данные сохранены. Повторите импорт этого файла, чтобы добавить воду.')
          }
        }
        if (concentratesAdded) {
          try { saveBottles(currentBottles, mergedBottles) }
          catch {
            throw new Error('Не удалось восстановить только концентраты. Остальные данные сохранены. Повторите импорт этого файла, чтобы добавить концентраты.')
          }
        }
        return []
      })
      if (failed.length) {
        setBackupMsg('❌ Импорт не применён в интерфейсе. Ошибка локальной записи: ' + failed.join(', ') + '. Часть ключей могла сохраниться; проверьте резервную копию.')
        return
      }
      setBackupMsg(
        `✅ Импортировано: рецептов ${incoming.recipes.length}, зерна ${incoming.beans.length}, ` +
        `каппингов ${incoming.sessions.length}, завариваний ${incoming.logs.length}, замеров напитка ${measurements?.length ?? 0}, ` +
        `замеров помола ${incoming.grindChecks.length}, dial-in-профилей ${incoming.dialInProfiles.length}, ` +
        `фото-профилей ${incoming.photoProfiles.length}, профилей настройки ${rawProfiles.length}${restored ? ', кофемолка восстановлена' : ''} (слито с текущими данными)` +
        (water.length ? `. Добавлено профилей воды: ${waterAdded}. Уже сохранённые профили оставлены без изменений.` : '') +
        (concentrates.length ? ` Добавлено концентратов: ${concentratesAdded}. Уже сохранённые концентраты оставлены без изменений.` : '') +
        (personalReport.length ? `. ${personalReport.join('. ')}${personalFailed.length ? `. Не удалось записать личных ключей: ${personalFailed.length}; остальные данные сохранены.` : ''}` : '') +
        (personalUnknown ? ' Личные данные неизвестного формата не импортированы.' : '') +
        (cvaUnreadable ? ' CVA не импортирована: локальный ключ повреждён и оставлен без изменений.' : ''),
      )
    } catch (e) { setBackupMsg('❌ Импорт: ' + (e as Error).message) }
  }

  /* обмен рецептами с другими приложениями (формат CoffeeJSON) */
  const exportCoffeeJSON = () => {
    if (!local.recipes.length) { setRecipeMsg('❌ Нет рецептов для экспорта'); return }
    downloadText(`brewmate-recipes-${new Date().toISOString().slice(0, 10)}.json`, toCoffeeJSON(local.recipes), COFFEEJSON_MEDIA_TYPE)
    setRecipeMsg(`✅ Экспортировано рецептов: ${local.recipes.length} (CoffeeJSON)`)
  }

  const importCoffeeJSON = async (f: File) => {
    setRecipeMsg('')
    try {
      if (f.size > 2_000_000) throw new CoffeeJSONError('not_a_document', 'файл больше 2 МБ — это не рецепты')
      const res = parseCoffeeJSON(await f.text())
      if (res.recipes.length) {
        const merged = mergeData(local, { ...emptyData(), recipes: res.recipes })
        const failed = runStorageWrites([{ key: 'рецепты', write: () => saveRecipes(merged.recipes) }])
        if (failed.length) {
          setRecipeMsg('❌ Импорт CoffeeJSON не применён: не удалось сохранить рецепты на устройстве. Проверьте резервную копию.')
          return
        }
        onRecipesImported(merged.recipes)
      }
      const lines = [
        res.recipes.length ? `✅ Импортировано рецептов: ${res.recipes.length}` : '❌ Ни один рецепт не подошёл',
        ...res.skipped.map(x => `пропущен «${x.title}»: ${x.reason}`),
        ...res.notes,
      ]
      setRecipeMsg(lines.join('\n'))
    } catch (e) { setRecipeMsg('❌ Импорт CoffeeJSON: ' + (e as Error).message) }
  }

  return (
    <div className="settings-page">
      <button className="back" onClick={onClose}>← Назад</button>
      <h1>Настройки</h1>

      <section className="settings-section" aria-labelledby={id + '-backup'}>
        <h2 id={id + '-backup'}>Резервная копия</h2>
        <p>Переходите на другой телефон или хотите сохранить свои записи? Для этого не нужен аккаунт.</p>
        <ol className="settings-backup-steps">
          <li>На старом устройстве нажмите «Скачать копию». Сохраните файл у себя или отправьте себе.</li>
          <li>На новом откройте BrewMate → Настройки → «Загрузить из файла» и выберите этот файл.</li>
        </ol>
        <p>Профили воды входят в копию. Копия не обновляется сама. При загрузке BrewMate объединит записи из файла с теми, что уже есть на устройстве.</p>
        <input ref={fileRef} type="file" accept="application/json,.json" hidden
          onChange={e => { const f = e.target.files?.[0]; if (f) importJson(f); e.currentTarget.value = '' }} />
        <button className="btn secondary" onClick={() => exportJson()}>⬇️ Скачать копию</button>
        {showMemoryCopy && <button className="btn secondary" onClick={() => exportJson(true)}>Скачать отдельную копию из памяти</button>}
        <button className="btn secondary" onClick={() => fileRef.current?.click()}>⬆️ Загрузить из файла</button>

        <p className="settings-feedback small" role="status">{backupMsg}</p>
      </section>

      <section className="settings-section" aria-labelledby={id + '-recipes'}>
        <h2 id={id + '-recipes'}>Перенос рецептов</h2>
        <p>CoffeeJSON переносит только рецепты. Зерно, журнал и каппинги в этот файл не входят.</p>
        <input ref={cjRef} type="file" accept="application/json,.json" hidden
          onChange={e => { const f = e.target.files?.[0]; if (f) importCoffeeJSON(f); e.currentTarget.value = '' }} />
        <button className="btn secondary" onClick={exportCoffeeJSON}>⬇️ Рецепты в CoffeeJSON</button>
        <button className="btn secondary" onClick={() => cjRef.current?.click()}>⬆️ Рецепты из CoffeeJSON</button>
        <p className="settings-feedback small" role="status">{recipeMsg}</p>
      </section>

      <section className="settings-section" aria-labelledby={id + '-tools'}>
        <h2 id={id + '-tools'}>Кофемолка и AI</h2>
        <button className="btn secondary" style={{ marginTop: 0 }} onClick={onOpenGrinder}>🔧 Моя кофемолка</button>
        <button className="btn secondary" onClick={onOpenAI}>🤖 AI: свой ключ (для продвинутых)</button>
      </section>

      <section className="settings-section" aria-labelledby={id + '-cloud'}>
        <h2 id={id + '-cloud'}>Один журнал на двух устройствах</h2>
        <p>{initial
          ? 'Нажмите «Обновить журнал», чтобы обменяться записями с другим подключённым устройством.'
          : 'BrewMate хранит записи здесь, даже без интернета. Обмен записями между устройствами работает только со своим сервером.'}</p>
        {!initial && <p>Если вам нужно просто перенести записи на новый телефон, используйте «Резервную копию» выше.</p>}
        {initial && <button className="btn" disabled={!ready || busy} onClick={doSync}>
          {busy ? 'Обновляю журнал…' : 'Обновить журнал'}
        </button>}
        <details>
          <summary>{initial ? 'Настройки своего сервера' : 'Подключить свой сервер (необязательно)'}</summary>
          <p>Нужен уже настроенный проект Supabase. Откройте его и нажмите Connect, чтобы скопировать адрес и публичный ключ.</p>

          <div className="settings-sync-fields">
            <label htmlFor={id + '-url'}>Адрес проекта Supabase</label>
            <input id={id + '-url'} type="url" inputMode="url" autoCapitalize="none" spellCheck={false}
              aria-describedby={id + '-url-help'} value={c.url} onChange={e => setC({ ...c, url: e.target.value })} placeholder="https://xxx.supabase.co" />
            <small id={id + '-url-help'}>Вставьте Project URL из окна Connect.</small>

            <label htmlFor={id + '-key'}>Публичный ключ Supabase</label>
            <input id={id + '-key'} autoCapitalize="none" spellCheck={false}
              aria-describedby={id + '-key-help'} value={c.anonKey} onChange={e => setC({ ...c, anonKey: e.target.value })} placeholder="sb_publishable_…" />
            <small id={id + '-key-help'}>Вставьте Publishable key или старый ключ anon. Не вставляйте Secret key или service_role.</small>

            <label htmlFor={id + '-code'}>Код подключения</label>
            <input ref={syncCodeRef} id={id + '-code'} autoCapitalize="characters" spellCheck={false} autoComplete="off"
              aria-describedby={id + '-code-help'} value={c.code} onChange={e => setC({ ...c, code: e.target.value })} placeholder="BM-…" />
            <small id={id + '-code-help'}>На первом устройстве создайте код. На втором введите тот же код, адрес и публичный ключ. Не отправляйте код посторонним.</small>
            {!c.code && <button type="button" className="btn secondary" onClick={() => {
              const code = genCode()
              syncCodeRef.current?.focus()
              setC({ ...c, code })
            }}>Создать код подключения</button>}
          </div>
          <p>Сохранение не отправляет записи. Для обмена нажмите «Обновить журнал» на каждом устройстве.</p>
          <button className="btn secondary" disabled={!ready || busy}
            onClick={() => {
              if (!saveSyncConfig(c)) {
                setSyncMsg('❌ Настройки подключения не сохранились на устройстве.')
                return
              }
              setSyncMsg('✅ Настройки сохранены') }}>
            Сохранить настройки
          </button>
          {!initial && <button className="btn" disabled={!ready || busy} onClick={doSync}>
            {busy ? 'Обновляю журнал…' : 'Обновить журнал'}
          </button>}
        </details>
        <p className="settings-feedback small" role="status">{syncMsg}</p>
      </section>
    </div>
  )
}
