import { useId, useRef, useState } from 'react'
import { PairingSettings } from './PairingSettings'
import { pairingEnabled } from './pairingFlag'
import { SkillLevelPicker } from './companion/SkillLevelPicker'
import { CheckForUpdate } from './pwa/PWAUpdatePrompt'
import './settings.css'
import { genCode, readSyncConfigWitness, requireSyncTarget, sameSyncTarget, saveSyncConfig, stampSyncConfig, syncAll, SyncJournalUnavailableError } from './sync/sync'
import type { SyncConfig, SyncData } from './sync/sync'
import { emptyData, mergeData, sanitizeData, stableJson } from './sync/merge'
import { CoffeeJSONError, COFFEEJSON_MEDIA_TYPE, parseCoffeeJSON, toCoffeeJSON } from './coffeejson/coffeejson'
import { downloadText } from './download'
import type { GrinderProfile, Recipe } from './types'
import { assertNoLiveBeanBackupCollision, assertNoLiveCupBackupCollision, assertOpaqueCupFieldsRetained, dialInProfilesToRestore, readBackupFile, profileToRestore } from './backup'
import { loadDialInProfiles, sanitizeDialInProfiles } from './beans/dialInProfile'
import { assertLocalJournalWritable, readJournalForBackup, readStoredDeleted, saveRecipes } from './storage'
import { runStorageWrites } from './storageError'
import { runSync } from './sync/runSync'
import { applyLocalData } from './sync/applyLocal'
import { loadWaterProfiles, mergeWaterProfiles, saveWaterProfiles, waterProfilesFrom } from './water/profiles'
import { bottlesFrom, loadBottles, mergeBottles, saveBottles } from './water/bottles'
import { canUseJournalMutation, withJournalMutation, withJournalRead } from './journalMutation'
import { captureJournalSnapshot, appliedBaselineChanged, captureFreshProfile, prepareFreshBackup, strictRecipes } from './journalSnapshot'
import { commitExtractionRestore, extractionImportRecords, planExtractionRestore } from './extraction/backupRecords'
import { EXTRACTION_RECORDS_KEY } from './extraction/storedHistoryReader'
import { applyPersonalRestore, collectPersonalBackup, localPersonalState, personalRestoreReport, planPersonalRestore, readPersonalBackup, unreadableCva } from './backupPersonal'

function backupChanges(before: SyncData, after: SyncData) {
  let added = 0, updated = 0, removed = 0
  for (const section of ['recipes', 'beans', 'logs', 'sessions'] as const) {
    const previous = new Map<string, unknown>(before[section].map(record => [record.id, record]))
    for (const record of after[section]) {
      if (!previous.has(record.id)) added++
      else if (stableJson(previous.get(record.id)) !== stableJson(record)) updated++
      previous.delete(record.id)
    }
    removed += previous.size
  }
  return `Рецепты, зерно, заваривания и каппинги: добавлено ${added}, обновлено ${updated}, удалено ${removed}.`
}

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
  const [saved, setSaved] = useState(initial)
  const [c, setC] = useState<SyncConfig>(initial ?? { url: '', anonKey: '', code: '' })
  const id = useId()
  const [syncMsg, setSyncMsg] = useState('')
  const [createOffer, setCreateOffer] = useState<{config: SyncConfig} | null>(null)
  const createConsent = useRef<{config: SyncConfig} | null>(null)
  const syncBusy = useRef(false)
  const offerCreate = (config: SyncConfig | null) => {
    // Each newly offered action has its own identity, even for the same saved connection.
    const offer = config ? { config } : null
    createConsent.current = offer
    setCreateOffer(offer)
  }
  const [backupMsg, setBackupMsg] = useState('')
  const [recipeMsg, setRecipeMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const [savingConnection, setSavingConnection] = useState(false)
  const [showMemoryCopy, setShowMemoryCopy] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const cjRef = useRef<HTMLInputElement>(null)
  const syncCodeRef = useRef<HTMLInputElement>(null)
  const ready = c.url.trim() && c.anonKey.trim() && c.code.trim()
  const changed = !saved || c.url !== saved.url || c.anonKey !== saved.anonKey || c.code !== saved.code
  const lastSync = saved?.lastSyncAt ? new Date(saved.lastSyncAt) : null
  const hasSyncDate = lastSync !== null && Number.isFinite(lastSync.getTime())
  const showConnection = (config: SyncConfig | null) => {
    setSaved(config)
    setC(config ?? { url: '', anonKey: '', code: '' })
  }

  const saveConnection = async () => {
    if (busy || savingConnection || syncBusy.current) return
    offerCreate(null)
    const config = { url: c.url.trim(), anonKey: c.anonKey.trim(), code: c.code.trim() }
    syncBusy.current = true
    setSavingConnection(true)
    try {
      // Settings-only persistence remains available even without Web Locks,
      // but sync itself already requires the journal lock.
      const ok = canUseJournalMutation()
        ? await withJournalMutation(() => saveSyncConfig(config))
        : saveSyncConfig(config)
      if (!ok) {
        setSyncMsg('❌ Настройки подключения не сохранились на устройстве.')
        return
      }
      showConnection(config)
      setSyncMsg('Настройки сохранены на этом устройстве. Сервер ещё не проверен.')
    } catch (e) { setSyncMsg('❌ ' + (e as Error).message) }
    finally { syncBusy.current = false; setSavingConnection(false) }
  }

  const doSync = async (allowCreate = false) => {
    if (!saved || changed || syncBusy.current || (allowCreate && (createOffer?.config !== saved || createConsent.current !== createOffer))) return
    if (allowCreate) {
      // Consume authorization synchronously: two clicks can arrive before React re-renders.
      createConsent.current = null
      const current = readSyncConfigWitness()?.config ?? null
      if (!sameSyncTarget(saved, current)) {
        offerCreate(null)
        showConnection(current)
        setSyncMsg('❌ Настройки подключения изменились на устройстве. Проверьте текущий код.')
        return
      }
    }
    syncBusy.current = true
    // Keep an explicit Create panel and its preceding message in place, disabled,
    // while publishing. Removing it immediately lets a second physical click hit another control.
    if (!allowCreate) { offerCreate(null); setSyncMsg('Обмениваюсь записями…') }
    setBusy(true)
    let nextOffer: SyncConfig | null = null
    let stamp: ReturnType<typeof stampSyncConfig> | undefined
    try {
      const { connection, snapshot } = await withJournalMutation(() => ({
        connection: requireSyncTarget(saved),
        snapshot: captureJournalSnapshot(assertBeansIdle),
      }))
      const result = await runSync({
        fetchMerged: () => {
          requireSyncTarget(saved)
          // Recheck after each awaited read, immediately before dispatching a write.
          return syncAll(saved, snapshot.data, allowCreate, () => { requireSyncTarget(saved) })
        },
        applyLocal: merged => withJournalMutation(() => {
          assertBeansIdle()
          assertLocalJournalWritable()
          // The remote write is already acknowledged; do not apply its data
          // to a local journal whose saved connection now points elsewhere.
          requireSyncTarget(saved)
          if (appliedBaselineChanged(snapshot.baseline)) {
            throw new Error('Данные изменились во время обмена. Локальные записи не перезаписаны. Повторите обмен.')
          }
          const failures = applyLocalData(merged)
          if (!failures.length) {
            onMerged(merged)
            stamp = stampSyncConfig(connection, new Date().toISOString())
          }
          return failures
        }),
        // Projection and conditional timestamp are committed under the same lock.
        onMerged: () => undefined,
        // Intentionally preserved newer settings are not a persistence failure.
        saveConfig: () => stamp?.status === 'saved' || stamp?.status === 'preserved',
      })
      const current = readSyncConfigWitness()?.config ?? null
      showConnection(current)
      const preserved = stamp?.status === 'preserved'
      const switched = !sameSyncTarget(saved, current)
      setSyncMsg(result.message + (result.apply && (preserved || switched)
        ? ' Настройки подключения или время другого обмена изменились; текущие настройки не перезаписаны.'
        : !result.apply && switched ? ' Сервер подтвердил обмен по прежнему подключению.' : ''))
    } catch (e) {
      const current = readSyncConfigWitness()?.config ?? null
      showConnection(current)
      if (e instanceof SyncJournalUnavailableError && sameSyncTarget(saved, current)) nextOffer = current
      setSyncMsg('❌ ' + (e as Error).message + (!sameSyncTarget(saved, current)
        ? ' Настройки подключения изменились на устройстве. Проверьте текущий код.'
        : ''))
    } finally {
      offerCreate(nextOffer)
      syncBusy.current = false
      setBusy(false)
    }
  }

  const exportJson = async (memoryOnly = false) => {
    try {
      const file = await withJournalRead(() => prepareFreshBackup(local, profile, memoryOnly))
      downloadText(file.filename, file.text)
      if (file.recovery) setShowMemoryCopy(true)
      setBackupMsg(file.notice)
    } catch (error) { setShowMemoryCopy(true); setBackupMsg('❌ Полная копия не создана: ' + (error instanceof Error ? error.message : 'не удалось прочитать данные') + ' Можно отдельно скачать неполную копию из памяти.') }
  }

  /* импорт сливается с текущими данными (как синхронизация), а не заменяет их */
  const importJson = async (f: File) => {
    setBackupMsg('')
    try {
      const raw = await readBackupFile(f)
      const rawObject = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
      // A malformed v1 personal section throws here, before any write; an unknown version is ignored below.
      const personal = readPersonalBackup(rawObject.personal)
      const personalUnknown = rawObject.personal !== undefined && personal === undefined
      assertLocalJournalWritable()
      const incoming = sanitizeData(raw)
      const measurements = extractionImportRecords(raw, incoming.logs, incoming.deleted)
      let restored: GrinderProfile | null = null
      const incomingProfile = profileToRestore(raw, { calibration: {} })
      const rawProfiles = raw && typeof raw === 'object'
        ? sanitizeDialInProfiles((raw as Record<string, unknown>).dialInProfiles)
        : []
      const water = waterProfilesFrom(raw)
      const concentrates = bottlesFrom(raw)
      let waterAdded = 0
      let concentratesAdded = 0
      let journalReport = ''
      let personalReport: string[] = []
      let cvaUnreadable = false
      const onlyWater = !incoming.recipes.length && !incoming.sessions.length && !incoming.beans.length
        && !incoming.logs.length && !incoming.grindChecks.length && !incoming.dialInProfiles.length
        && !incoming.photoProfiles.length && !incomingProfile && !rawProfiles.length && !personal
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
        const snapshot = captureJournalSnapshot(assertBeansIdle)
        const before = snapshot.data
        const profileBefore = incomingProfile ? localStorage.getItem('brewmate.grinder.v1') : null
        restored = incomingProfile ? profileToRestore(raw, captureFreshProfile()) : null
        assertNoLiveBeanBackupCollision(before, incoming)
        const merged = mergeData(before, incoming)
        const measurementPlan = planExtractionRestore(
          localStorage.getItem(EXTRACTION_RECORDS_KEY), measurements, merged.logs, merged.deleted, before.logs,
        )
        assertNoLiveCupBackupCollision(before.logs, incoming.logs, merged.deleted)
        assertOpaqueCupFieldsRetained(before.logs, raw, merged)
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
        journalReport = backupChanges(before, dataToApply)
        if (appliedBaselineChanged(snapshot.baseline) || (incomingProfile && localStorage.getItem('brewmate.grinder.v1') !== profileBefore)) throw new Error('Данные изменились во время импорта. Повторите действие.')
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
          personalReport = personalRestoreReport(personalPlan, applyPersonalRestore(personalPlan))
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
        `✅ Импорт завершён. ${journalReport || 'Журнал не менялся.'}\nВ файле: рецептов ${incoming.recipes.length}, зерна ${incoming.beans.length}, ` +
        `каппингов ${incoming.sessions.length}, завариваний ${incoming.logs.length}, замеров напитка ${measurements?.length ?? 0}, ` +
        `замеров помола ${incoming.grindChecks.length}, dial-in-профилей ${incoming.dialInProfiles.length}, ` +
        `фото-профилей ${incoming.photoProfiles.length}, профилей настройки ${rawProfiles.length}${restored ? '. Настройки кофемолки применены' : ''}.` +
        (water.length ? ` Добавлено профилей воды: ${waterAdded}. Уже сохранённые профили оставлены без изменений.` : '') +
        (concentrates.length ? ` Добавлено концентратов: ${concentratesAdded}. Уже сохранённые концентраты оставлены без изменений.` : '') +
        (personalReport.length ? `\n${personalReport.join('. ')}` : '') +
        (personalUnknown ? ' Личные данные неизвестного формата не импортированы.' : '') +
        (cvaUnreadable ? ' CVA не импортирована: локальный ключ повреждён и оставлен без изменений.' : ''),
      )
    } catch (e) { setBackupMsg('❌ Импорт: ' + (e as Error).message) }
  }

  /* обмен рецептами с другими приложениями (формат CoffeeJSON) */
  const exportCoffeeJSON = async () => {
    try {
      const recipes = await withJournalRead(() => strictRecipes(true))
      if (!recipes.length) { setRecipeMsg('❌ Нет рецептов для экспорта'); return }
      downloadText(`brewmate-recipes-${new Date().toISOString().slice(0, 10)}.json`, toCoffeeJSON(recipes), COFFEEJSON_MEDIA_TYPE)
      setRecipeMsg(`✅ Экспортировано рецептов: ${recipes.length} (CoffeeJSON)`)
    } catch (error) { setRecipeMsg('❌ Экспорт: ' + (error as Error).message) }
  }

  const importCoffeeJSON = async (f: File) => {
    setRecipeMsg('')
    try {
      if (f.size > 2_000_000) throw new CoffeeJSONError('not_a_document', 'файл больше 2 МБ — это не рецепты')
      const res = parseCoffeeJSON(await f.text())
      if (res.recipes.length) {
        const failed = await withJournalMutation(() => {
          const baseline = localStorage.getItem('brewmate.recipes.v1')
          const deletionBaseline = localStorage.getItem('brewmate.deleted.v1')
          const merged = mergeData({ ...emptyData(), recipes: strictRecipes(), deleted: readStoredDeleted() }, { ...emptyData(), recipes: res.recipes })
          if (localStorage.getItem('brewmate.recipes.v1') !== baseline || localStorage.getItem('brewmate.deleted.v1') !== deletionBaseline) throw new Error('Рецепты изменились во время импорта. Повторите действие.')
          const failures = runStorageWrites([{ key: 'рецепты', write: () => saveRecipes(merged.recipes) }])
          if (!failures.length) onRecipesImported(merged.recipes)
          return failures
        })
        if (failed.length) {
          setRecipeMsg('❌ Импорт CoffeeJSON не применён: не удалось сохранить рецепты на устройстве. Проверьте резервную копию.')
          return
        }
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

      <section className="settings-section settings-transfer" aria-labelledby={id + '-backup'}>
        <p className="settings-kicker">Сохранить или перенести один раз</p>
        <h2 id={id + '-backup'}>Резервная копия</h2>
        <p>Журнал, рецепты и вода в файле. Без сервера.</p>
        <input ref={fileRef} type="file" accept="application/json,.json" hidden
          onChange={e => { const f = e.target.files?.[0]; if (f) importJson(f); e.currentTarget.value = '' }} />
        <div className="settings-file-actions">
          <div>
            <small id={id + '-download-help'}>Где есть записи</small>
            <button className="btn" aria-describedby={id + '-download-help'} onClick={() => exportJson()}>Скачать копию</button>
          </div>
          <div>
            <small id={id + '-upload-help'}>Куда перенести</small>
            <button className="btn secondary" aria-describedby={id + '-upload-help'} onClick={() => fileRef.current?.click()}>Загрузить из файла</button>
          </div>
        </div>
        {showMemoryCopy && <button className="btn secondary" onClick={() => exportJson(true)}>Скачать отдельную копию из памяти</button>}

        <p className="settings-feedback small" role="status">{backupMsg}</p>
        <details>
          <summary>Как перенести и что в копии</summary>
          <ol className="settings-backup-steps">
            <li>На старом устройстве нажмите «Скачать копию» и передайте файл себе.</li>
            <li>На новом откройте настройки BrewMate, нажмите «Загрузить из файла» и выберите копию.</li>
          </ol>
          <p>Файл включает журнал, рецепты, зерно, личные оценки, профили воды и концентраты. Загрузка объединяет записи, а не заменяет журнал целиком. Сохранённые в файле удаления тоже учитываются.</p>
        </details>
      </section>

      <section className="settings-section settings-exchange" aria-labelledby={id + '-cloud'}>
        <p className="settings-kicker">Один журнал на двух устройствах</p>
        <h2 id={id + '-cloud'}>Ручная синхронизация</h2>
        <p>Только вручную, через свой сервер.</p>
        {saved && <p>{hasSyncDate
          ? `Последний успешный обмен: ${lastSync.toLocaleString('ru-RU')}.`
          : 'Настройки сохранены. Последний успешный обмен не записан.'}</p>}
        {saved && <p className="small">Чтобы получить свежие записи, нажмите «Обновить журнал» и на втором устройстве.</p>}
        {saved && <button className="btn" disabled={!ready || busy || savingConnection || changed} onClick={() => void doSync()}>
          {busy ? 'Обновляю журнал…' : 'Обновить журнал'}
        </button>}
        {saved && changed && <p>Сохраните изменения, прежде чем обновлять журнал.</p>}
        <p className="settings-feedback small" role="status">{syncMsg}</p>
        {saved && !changed && createOffer?.config === saved && <div aria-busy={busy}>
          <p>На втором устройстве откройте «Настройки своего сервера», введите код первого устройства, сохраните настройки и нажмите «Обновить журнал». Если это первое устройство и вы хотите начать новый журнал, подтвердите его создание на сервере.</p>
          <button type="button" className="btn secondary" disabled={busy} onClick={() => void doSync(true)}>Создать новый журнал на сервере</button>
          <button type="button" className="btn secondary" disabled={busy} onClick={() => {
            if (syncBusy.current) return
            offerCreate(null)
            setSyncMsg('Создание нового журнала отменено. Записи остались на устройстве.')
          }}>Не создавать</button>
          {busy && <p className="small" aria-live="polite">Создаю новый журнал…</p>}
        </div>}
        <details>
          <summary>{saved ? 'Настройки своего сервера' : 'Настроить свой сервер'}</summary>
          <p>Нужен уже настроенный проект Supabase. Откройте его и нажмите Connect, чтобы скопировать адрес и публичный ключ.</p>

          <fieldset className="settings-sync-fields" disabled={busy || savingConnection} aria-label="Подключение к своему серверу">
            <label htmlFor={id + '-url'}>Адрес проекта Supabase</label>
            <input id={id + '-url'} type="url" inputMode="url" autoCapitalize="none" spellCheck={false}
              aria-describedby={id + '-url-help'} value={c.url} onChange={e => { offerCreate(null); setC({ ...c, url: e.target.value }) }} placeholder="https://xxx.supabase.co" />
            <small id={id + '-url-help'}>Вставьте Project URL из окна Connect.</small>

            <label htmlFor={id + '-key'}>Публичный ключ Supabase</label>
            <input id={id + '-key'} autoCapitalize="none" spellCheck={false}
              aria-describedby={id + '-key-help'} value={c.anonKey} onChange={e => { offerCreate(null); setC({ ...c, anonKey: e.target.value }) }} placeholder="sb_publishable_…" />
            <small id={id + '-key-help'}>Вставьте Publishable key или старый ключ anon. Не вставляйте Secret key или service_role.</small>

            <label htmlFor={id + '-code'}>Код подключения</label>
            <input ref={syncCodeRef} id={id + '-code'} autoCapitalize="characters" spellCheck={false} autoComplete="off"
              aria-describedby={id + '-code-help'} value={c.code} onChange={e => { offerCreate(null); setC({ ...c, code: e.target.value }) }} placeholder="BM-…" />
            <small id={id + '-code-help'}>На первом устройстве создайте код. На втором введите тот же код, адрес и публичный ключ. Не отправляйте код посторонним.</small>
            {!c.code && <button type="button" className="btn secondary" onClick={() => {
              const code = genCode()
              syncCodeRef.current?.focus()
              setC({ ...c, code })
            }}>Создать код подключения</button>}
          </fieldset>
          <p>Сохранение не отправляет записи. Для обмена нажмите «Обновить журнал» на каждом устройстве.</p>
          <button className="btn secondary" disabled={!ready || busy || savingConnection || !changed} onClick={saveConnection}>
            {savingConnection ? 'Сохраняю настройки…' : 'Сохранить настройки'}
          </button>
        </details>
        <details>
          <summary>Что синхронизируется</summary>
          <p>Журнал завариваний, рецепты, зерно и сессии каппинга. Отдельные профили воды, концентраты, личные оценки CVA и отметки «Повторить / Доработать» переносите через копию.</p>
        </details>
      </section>

      {pairingEnabled() && <PairingSettings assertBeansIdle={assertBeansIdle} onMerged={onMerged} />}

      <section className="settings-section settings-other" aria-labelledby={id + '-other'}>
        <h2 id={id + '-other'}>Остальные настройки</h2>
        <button className="settings-row" onClick={onOpenGrinder}>Моя кофемолка <span aria-hidden="true">›</span></button>
        <button className="settings-row" onClick={onOpenAI}>Распознавание этикеток и AI <span aria-hidden="true">›</span></button>
        <details>
          <summary>Подробность подсказок</summary>
          <SkillLevelPicker />
        </details>
        <details>
          <summary>Только рецепты (CoffeeJSON)</summary>
          <div role="region" aria-label="Только рецепты (CoffeeJSON)">
            <p>Файл для обмена рецептами с другими приложениями. Журнала в нём нет.</p>
            <input ref={cjRef} type="file" accept="application/json,.json" hidden
              onChange={e => { const f = e.target.files?.[0]; if (f) importCoffeeJSON(f); e.currentTarget.value = '' }} />
            <button className="btn secondary" onClick={exportCoffeeJSON}>Рецепты в CoffeeJSON</button>
            <button className="btn secondary" onClick={() => cjRef.current?.click()}>Рецепты из CoffeeJSON</button>
            <p className="settings-feedback small" role="status">{recipeMsg}</p>
          </div>
        </details>
        <CheckForUpdate />
      </section>
    </div>
  )
}
