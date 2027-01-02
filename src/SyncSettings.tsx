import { BAG_KEY, assertBagBaseline, assertBagCupAnchors, planBagRestore } from './bagBackup'
import {assertShotUses,readEspressoBackupFile} from './extraction/espresso/shotBackup'
import {ESPRESSO_SHOTS_KEY,assertEspressoBaseline,planEspressoRestore,withEspressoShotGate} from './extraction/espresso/shotJournalStorage'
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { PairingSettings } from './PairingSettings'
import { pairingEnabled } from './pairingFlag'
import { SkillLevelPicker } from './companion/SkillLevelPicker'
import { CheckForUpdate } from './pwa/PWAUpdatePrompt'
import './settings.css'
import type { SettingsOperationOwner } from './settingsOperation'
import { genCode, readSyncConfigWitness, requireSyncTarget, sameSyncTarget, saveSyncConfig, stampSyncConfig, syncAll, SyncJournalUnavailableError } from './sync/sync'
import type { SyncConfig, SyncData } from './sync/sync'
import { emptyData, mergeData, sanitizeData, stableJson } from './sync/merge'
import { CoffeeJSONError, COFFEEJSON_MEDIA_TYPE, parseCoffeeJSON, toCoffeeJSON } from './coffeejson/coffeejson'
import { downloadText } from './download'
import type { GrinderProfile, Recipe } from './types'
import { assertNoLiveBeanBackupCollision, assertNoLiveCupBackupCollision, assertOpaqueCupFieldsRetained, dialInProfilesToRestore, profileToRestore } from './backup'
import { loadDialInProfiles, sanitizeDialInProfiles } from './beans/dialInProfile'
import { assertLocalJournalWritable, readJournalForBackup, readStoredDeleted, saveRecipes } from './storage'
import { runStorageWrites } from './storageError'
import { runSync } from './sync/runSync'
import { applyLocalData } from './sync/applyLocal'
import { loadWaterProfiles, mergeWaterProfiles, saveWaterProfiles, waterProfilesFrom } from './water/profiles'
import { bottlesFrom, loadBottles, mergeBottles, saveBottles } from './water/bottles'
import { canUseJournalMutation, withJournalMutation, withJournalRead } from './journalMutation'
import { captureJournalSnapshot, appliedBaselineChanged, captureFreshProfile, strictRecipes } from './journalSnapshot'
import { commitExtractionRestore, extractionImportRecords, planExtractionRestore } from './extraction/backupRecords'
import { EXTRACTION_RECORDS_KEY } from './extraction/storedHistoryReader'
import { assertObservationRestoreUnchanged, commitObservationRestore, planObservationRestore, readObservationImport } from './brewlog/backupObservations'
import { captureOutcomeSnapshot, commitTemperatureOutcomeRestore, hasTemperatureOutcomeBytes,
  outcomeFileSnapshot, outcomeRestoreBeforePersonalMatches, outcomeRestoreBaselineMatches, outcomeRestoreProjectionMatches, outcomeSnapshotsMatch,
  planTemperatureOutcomeRestore, projectOutcomeDependencies } from './brewlog/backupTemperatureOutcomes'
import { downloadProtectedBackup } from './protectedBackupDownload'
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

export function SyncSettings({ initial, local, profile, onProfile, onMerged, onRecipesImported, assertBeansIdle, onClose, onOpenGrinder, onOpenAI, operationOwner }: {
  operationOwner: SettingsOperationOwner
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
  const operation = useSyncExternalStore(operationOwner.subscribe, operationOwner.getSnapshot, operationOwner.getSnapshot)
  const ownOperation = useRef<number | undefined>(undefined)
  const seenResult = useRef(operation.result?.id)
  const { backup: backupMsg, sync: syncMsg, recipes: recipeMsg } = operation.messages
  const busy = operation.active?.kind === 'sync'
  const savingConnection = operation.active?.kind === 'connection'
  const anyBusy = operation.active !== null
  const showMemoryCopy = operation.memoryCopyAvailable
  const [createOffer, setCreateOffer] = useState<{config: SyncConfig} | null>(null)
  const createConsent = useRef<{config: SyncConfig} | null>(null)
  const offerCreate = (config: SyncConfig | null) => {
    // Each newly offered action has its own identity, even for the same saved connection.
    const offer = config ? { config } : null
    createConsent.current = offer
    setCreateOffer(offer)
  }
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

  // A new Settings mount may be observing an operation started by the
  // previous mount. Refresh its connection only when that operation settles;
  // the new mount's controls were disabled while it was running.
  useEffect(() => {
    const result = operation.result
    if (!result || seenResult.current === result.id) return
    seenResult.current = result.id
    if (result.group !== 'sync' || ownOperation.current === result.id) return
    const current = readSyncConfigWitness()?.config ?? null
    setSaved(current)
    setC(current ?? { url: '', anonKey: '', code: '' })
    createConsent.current = null
    setCreateOffer(null)
  }, [operation.result])

  const saveConnection = async () => {
    if (!ready || !changed) return
    const task = operationOwner.begin('connection', 'Сохраняю настройки…')
    if (!task) return
    ownOperation.current = task.id
    offerCreate(null)
    const config = { url: c.url.trim(), anonKey: c.anonKey.trim(), code: c.code.trim() }
    try {
      // Settings-only persistence remains available even without Web Locks,
      // but sync itself already requires the journal lock.
      const ok = canUseJournalMutation()
        ? await withJournalMutation(() => saveSyncConfig(config))
        : saveSyncConfig(config)
      if (!ok) {
        task.message('❌ Настройки подключения не сохранились на устройстве.')
        return
      }
      showConnection(config)
      task.message('Настройки сохранены на этом устройстве. Сервер ещё не проверен.')
    } catch (e) { task.message('❌ ' + (e as Error).message) }
    finally { task.finish() }
  }

  const doSync = async (allowCreate = false) => {
    if (!saved || changed || operationOwner.isBusy() || (allowCreate && (createOffer?.config !== saved || createConsent.current !== createOffer))) return
    if (allowCreate) {
      // Consume authorization synchronously: two clicks can arrive before React re-renders.
      createConsent.current = null
      const current = readSyncConfigWitness()?.config ?? null
      if (!sameSyncTarget(saved, current)) {
        offerCreate(null)
        showConnection(current)
        operationOwner.note('sync', '❌ Настройки подключения изменились на устройстве. Проверьте текущий код.')
        return
      }
    }
    const task = operationOwner.begin('sync', allowCreate ? 'Создаю новый журнал…' : 'Обмен записями…', allowCreate)
    if (!task) return
    ownOperation.current = task.id
    // Keep an explicit Create panel and its preceding message in place, disabled,
    // while publishing. Removing it immediately lets a second physical click hit another control.
    if (!allowCreate) offerCreate(null)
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
      task.message(result.message + (result.apply && (preserved || switched)
        ? ' Настройки подключения или время другого обмена изменились; текущие настройки не перезаписаны.'
        : !result.apply && switched ? ' Сервер подтвердил обмен по прежнему подключению.' : ''))
    } catch (e) {
      const current = readSyncConfigWitness()?.config ?? null
      showConnection(current)
      if (e instanceof SyncJournalUnavailableError && sameSyncTarget(saved, current)) nextOffer = current
      task.message('❌ ' + (e as Error).message + (!sameSyncTarget(saved, current)
        ? ' Настройки подключения изменились на устройстве. Проверьте текущий код.'
        : ''))
    } finally {
      offerCreate(nextOffer)
      task.finish()
    }
  }

  const exportJson = async (memoryOnly = false) => {
    const task = operationOwner.begin('export', 'Подготавливаю копию…')
    if (!task) return
    try {
      const file = await downloadProtectedBackup(()=>local,profile,memoryOnly)
      if (file.recovery) task.allowMemoryCopy()
      task.message(file.notice)
    } catch (error) { task.allowMemoryCopy(); task.message('❌ Полная копия не создана: ' + (error instanceof Error ? error.message : 'не удалось прочитать данные') + ' Можно отдельно скачать неполную копию из памяти.') }
    finally { task.finish() }
  }

  /* импорт сливается с текущими данными (как синхронизация), а не заменяет их */
  const importJson = async (f: File) => {
    const task = operationOwner.begin('import', 'Импорт файла…')
    if (!task) return
    try {
      const {core:raw,outcomes:incomingOutcomes,ledger,espressoShots} = await readEspressoBackupFile(f)
      const restore=async()=>{
      const espressoBefore=espressoShots===null?null:localStorage.getItem(ESPRESSO_SHOTS_KEY)
      const bagBefore=localStorage.getItem(BAG_KEY)
      const effectiveHistory=ledger??bagBefore
      let published=false
      const rawObject = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
      // A malformed v1 personal section throws here, before any write; an unknown version is ignored below.
      const personal = readPersonalBackup(rawObject.personal)
      const personalUnknown = rawObject.personal !== undefined && personal === undefined
      assertLocalJournalWritable()
      const incoming = sanitizeData(raw)
      const measurements = extractionImportRecords(raw, incoming.logs, incoming.deleted)
      const brewObservations = readObservationImport(raw)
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
      let observationReport = brewObservations?.archived.length ? ' Наблюдения удалённых чашек остались в исходном файле и не применены. Сохраните файл.' : ''
      let cvaUnreadable = false
      let outcomeReport=incomingOutcomes?.archived.length?' Архивные результаты Enso остались в исходном файле и не применены. Сохраните файл.':''
      const onlyWater = !incoming.recipes.length && !incoming.sessions.length && !incoming.beans.length
        && !incoming.logs.length && !incoming.grindChecks.length && !incoming.dialInProfiles.length
        && !incoming.photoProfiles.length && !incomingProfile && !rawProfiles.length && !personal
      if (!ledger && espressoShots===null && onlyWater && !water.length && !concentrates.length) throw new Error(incomingOutcomes?.archived.length?'В файле только архивные результаты сравнения Enso. Они не применены; сохраните файл.':brewObservations?.archived.length
        ? 'В файле только архивные наблюдения Enso. Они не применены; сохраните исходный файл.' : 'в файле нет данных BrewMate')
      type OutcomePlan=Awaited<ReturnType<typeof planTemperatureOutcomeRestore>>
      type Prepared={local:ReturnType<typeof captureOutcomeSnapshot>;projected:ReturnType<typeof projectOutcomeDependencies>}
      const performImport = (outcomePlan?:OutcomePlan):string[]|Prepared => {
        assertBagBaseline(bagBefore)
        if(bagBefore!==null)assertShotUses(bagBefore,localStorage.getItem(ESPRESSO_SHOTS_KEY))
        const commitBag=planBagRestore(bagBefore,ledger)
        const commitEspresso=planEspressoRestore(espressoBefore,espressoShots)
        const outcomeBefore=captureOutcomeSnapshot(localStorage)
        const protectOutcomes=!!incomingOutcomes||hasTemperatureOutcomeBytes(outcomeBefore)
        if(outcomePlan&&!outcomeRestoreBaselineMatches(outcomePlan,outcomeBefore))throw new Error('Исходные данные сравнения Enso изменились. Повторите импорт.')
        const currentWater = water.length ? loadWaterProfiles() : []
        const mergedWater = mergeWaterProfiles(currentWater, water)
        waterAdded = mergedWater.length - currentWater.length
        const currentBottles = concentrates.length ? loadBottles() : []
        const mergedBottles = mergeBottles(currentBottles, concentrates)
        concentratesAdded = mergedBottles.length - currentBottles.length
        const finishWithProtectedSections=()=>{
          try{
            if(waterAdded)saveWaterProfiles(currentWater,mergedWater)
            if(concentratesAdded)saveBottles(currentBottles,mergedBottles)
          }catch{return [espressoShots===null?'вода или концентраты не подтверждены, история пачек не применена':'вода или концентраты не подтверждены, защищённые разделы не применены']}
          if(commitEspresso&&!commitEspresso())return ['журнал эспрессо не подтверждён. Сохраните исходный файл и повторите импорт']
          // Persist the source first. A partial restore may leave an uncharged shot, never an orphan charge.
          if(commitBag&&!commitBag())return ['история пачек не подтверждена. Сохраните исходный файл и повторите импорт']
          return []
        }
        // A file containing only water must not trigger writes to the journal,
        // even when an otherwise empty backup still contains deletion markers.
        if (onlyWater && !measurements?.length) {
          if(incomingOutcomes)throw new Error('Файл результатов Enso не содержит полного журнала. Сохраните исходный файл.')
          if(effectiveHistory!==null)assertBagCupAnchors(effectiveHistory,captureJournalSnapshot(assertBeansIdle).data.logs)
          assertBagBaseline(bagBefore)
          if(ledger||espressoShots!==null)return finishWithProtectedSections()
          if (waterAdded) saveWaterProfiles(currentWater, mergedWater)
          if (concentratesAdded) saveBottles(currentBottles, mergedBottles)
          return []
        }
        const snapshot = captureJournalSnapshot(assertBeansIdle)
        const before = snapshot.data
        if(effectiveHistory!==null)assertBagCupAnchors(effectiveHistory,before.logs)
        const profileBefore = incomingProfile ? localStorage.getItem('brewmate.grinder.v1') : null
        restored = incomingProfile ? profileToRestore(raw, captureFreshProfile()) : null
        assertNoLiveBeanBackupCollision(before, incoming)
        const merged = mergeData(before, incoming)
        if(effectiveHistory!==null)assertBagCupAnchors(effectiveHistory,merged.logs)
        const measurementPlan = planExtractionRestore(
          localStorage.getItem(EXTRACTION_RECORDS_KEY), measurements, merged.logs, merged.deleted, before.logs,
        )
        assertNoLiveCupBackupCollision(before.logs, incoming.logs, merged.deleted)
        assertOpaqueCupFieldsRetained(before.logs, raw, merged)
        const observationPlan = planObservationRestore(localStorage, brewObservations, merged)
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
        if(protectOutcomes){
          const projected=projectOutcomeDependencies(outcomeBefore,{
            logs:dataToApply.logs,deleted:dataToApply.deleted,
            grinderRaw:restored?JSON.stringify(restored):outcomeBefore.get('brewmate.grinder.v1')??null,
          },personalPlan?{...personalPlan.decisions.write,...personalPlan.cleared.write,...personalPlan.trialSources.write}:{},observationPlan?.writes??[])
          if(!outcomeSnapshotsMatch(outcomeBefore,captureOutcomeSnapshot(localStorage)))throw new Error('Данные сравнения Enso изменились. Повторите импорт.')
          if(!outcomePlan)return {local:outcomeBefore,projected}
          if(!outcomeRestoreProjectionMatches(outcomePlan,projected))throw new Error('План восстановления Enso изменился. Повторите импорт.')
        }
        if (appliedBaselineChanged(snapshot.baseline) || (incomingProfile && localStorage.getItem('brewmate.grinder.v1') !== profileBefore)) throw new Error('Данные изменились во время импорта. Повторите действие.')
        if (observationPlan) assertObservationRestoreUnchanged(localStorage, observationPlan)
        assertBagBaseline(bagBefore)
        if(espressoShots!==null)assertEspressoBaseline(espressoBefore)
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
        if (!failures.length && observationPlan) {
          const result = commitObservationRestore(localStorage, observationPlan)
          if (!result.ok) {
            failures.push(`наблюдения Enso: подтверждено при записи ${result.written} из ${result.total} новых записей. Сохраните исходный файл и повторите импорт`)
          } else if (brewObservations?.active.length) {
            observationReport += ` Наблюдения Enso: добавлено ${result.written}, уже сохранено ${brewObservations.active.length - result.written}.`
          }
        }
        if (failures.length) return failures
        if(outcomePlan){
          let confirmed=false
          try{confirmed=outcomeRestoreBeforePersonalMatches(outcomePlan,captureOutcomeSnapshot(localStorage))}
          catch{/* Core writes already happened; report uncertain readback, not a preflight failure. */}
          if(!confirmed)return ['после записи журнала не удалось подтвердить исходные данные сравнения Enso; личные данные и результаты не записаны. Сохраните исходный файл и повторите импорт']
        }
        if (personalPlan) {
          const applied=applyPersonalRestore(personalPlan)
          personalReport = personalRestoreReport(personalPlan, applied)
          if((ledger||espressoShots!==null)&&applied.failed.length)return [espressoShots===null?'личные данные не подтверждены, история пачек не применена':'личные данные не подтверждены, защищённые разделы не применены']
          if(outcomePlan&&applied.failed.length)return ['личные данные: не все подтверждены; результаты Enso не записаны. Сохраните исходный файл и повторите импорт']
        }
        if(outcomePlan){
          const result=commitTemperatureOutcomeRestore(outcomePlan,localStorage)
          if(!result.ok)return [`результаты сравнения Enso: подтверждено ${result.written} из ${result.total} новых записей. Сохраните исходный файл и повторите импорт`]
          if(incomingOutcomes?.active.length) outcomeReport += ` Результаты сравнения Enso: добавлено ${result.written}, уже сохранено ${incomingOutcomes.active.length-result.written}.`
        }

        // These keys are already persisted. A separate water write cannot undo them.
        const protectedRestore=ledger!==null||espressoShots!==null
        const protectedFailures=protectedRestore?finishWithProtectedSections():[]
        onMerged(dataToApply)
        if (restored) onProfile(restored)
        published=true
        if(protectedFailures.length)return protectedFailures
        if (!protectedRestore && waterAdded) {
          try { saveWaterProfiles(currentWater, mergedWater) }
          catch {
            throw new Error('Не удалось восстановить только профили воды. Остальные данные сохранены. Повторите импорт этого файла, чтобы добавить воду.')
          }
        }
        if (!protectedRestore && concentratesAdded) {
          try { saveBottles(currentBottles, mergedBottles) }
          catch {
            throw new Error('Не удалось восстановить только концентраты. Остальные данные сохранены. Повторите импорт этого файла, чтобы добавить концентраты.')
          }
        }
        return []
      }
      const initial=await withJournalMutation(()=>performImport())
      let failed:string[]
      if(Array.isArray(initial))failed=initial
      else{
        const incomingSource=incomingOutcomes?outcomeFileSnapshot(raw):undefined
        const plan=await planTemperatureOutcomeRestore(initial.local,initial.projected,incomingOutcomes,globalThis.crypto?.subtle,incomingSource)
        const result=await withJournalMutation(()=>performImport(plan))
        if(!Array.isArray(result))throw new Error('План восстановления Enso не подтверждён.')
        failed=result
      }
      if (failed.length) {
        if(published){
          task.message('❌ Импорт частичный. Журнал сохранён и обновлён в приложении. Ошибка записи: '+failed.join(', ')+'.')
          return
        }
        task.message('❌ Импорт не применён в интерфейсе. Ошибка локальной записи: ' + failed.join(', ') + '. Часть ключей могла сохраниться; проверьте резервную копию.')
        return
      }
      task.message(
        `✅ Импорт завершён. ${journalReport || 'Журнал не менялся.'}\nВ файле: рецептов ${incoming.recipes.length}, зерна ${incoming.beans.length}, ` +
        `каппингов ${incoming.sessions.length}, завариваний ${incoming.logs.length}, замеров напитка ${measurements?.length ?? 0}, ` +
        `замеров помола ${incoming.grindChecks.length}, dial-in-профилей ${incoming.dialInProfiles.length}, ` +
        `фото-профилей ${incoming.photoProfiles.length}, профилей настройки ${rawProfiles.length}${restored ? '. Настройки кофемолки применены' : ''}.` +
        (water.length ? ` Добавлено профилей воды: ${waterAdded}. Уже сохранённые профили оставлены без изменений.` : '') +
        (concentrates.length ? ` Добавлено концентратов: ${concentratesAdded}. Уже сохранённые концентраты оставлены без изменений.` : '') +
        (personalReport.length ? `\n${personalReport.join('. ')}` : '') +
        (personalUnknown ? ' Личные данные неизвестного формата не импортированы.' : '') +
        (cvaUnreadable ? ' CVA не импортирована: локальный ключ повреждён и оставлен без изменений.' : '') + observationReport + outcomeReport + (ledger?' История пачек подтверждена.':'') + (espressoShots!==null?' Журнал эспрессо подтверждён.':''),
      )
      }
      if(espressoShots===null)await restore()
      else await withEspressoShotGate(restore)
    } catch (e) { task.message('❌ Импорт: ' + (e as Error).message) }
    finally { task.finish() }
  }

  /* обмен рецептами с другими приложениями (формат CoffeeJSON) */
  const exportCoffeeJSON = async () => {
    const task = operationOwner.begin('export-recipes', 'Экспорт рецептов…')
    if (!task) return
    try {
      const recipes = await withJournalRead(() => strictRecipes(true))
      if (!recipes.length) { task.message('❌ Нет рецептов для экспорта'); return }
      downloadText(`brewmate-recipes-${new Date().toISOString().slice(0, 10)}.json`, toCoffeeJSON(recipes), COFFEEJSON_MEDIA_TYPE)
      task.message(`✅ Экспортировано рецептов: ${recipes.length} (CoffeeJSON)`)
    } catch (error) { task.message('❌ Экспорт: ' + (error as Error).message) }
    finally { task.finish() }
  }

  const importCoffeeJSON = async (f: File) => {
    const task = operationOwner.begin('import-recipes', 'Импорт рецептов…')
    if (!task) return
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
          task.message('❌ Импорт CoffeeJSON не применён: не удалось сохранить рецепты на устройстве. Проверьте резервную копию.')
          return
        }
      }
      const lines = [
        res.recipes.length ? `✅ Импортировано рецептов: ${res.recipes.length}` : '❌ Ни один рецепт не подошёл',
        ...res.skipped.map(x => `пропущен «${x.title}»: ${x.reason}`),
        ...res.notes,
      ]
      task.message(lines.join('\n'))
    } catch (e) { task.message('❌ Импорт CoffeeJSON: ' + (e as Error).message) }
    finally { task.finish() }
  }

  return (
    <div className="settings-page">
      <button className="back" onClick={onClose}>← Назад</button>
      <h1>Настройки</h1>

      <section className="settings-section settings-transfer" aria-label="Резервная копия">
        <h2>Копия файлом</h2>
        <p className="settings-summary">Журнал, эспрессо, рецепты, зерно, замеры, вода и концентраты, кофемолка, личные оценки и наблюдения Enso. Без сервера.</p>
        <input ref={fileRef} type="file" accept="application/json,.json" disabled={anyBusy} hidden
          onChange={e => { const f = e.target.files?.[0]; if (f) importJson(f); e.currentTarget.value = '' }} />
        <div className="settings-file-actions">
          <div>
            <small hidden id={id + '-download-help'}>Где есть записи</small>
            <button className="btn" aria-describedby={id + '-download-help'} disabled={anyBusy} onClick={() => exportJson()}>Скачать копию</button>
          </div>
          <div>
            <small hidden id={id + '-upload-help'}>Куда перенести</small>
            <button className="btn secondary" aria-describedby={id + '-upload-help ' + id + '-merge-help'} disabled={anyBusy} onClick={() => fileRef.current?.click()}>Загрузить из файла</button>
          </div>
        </div>
        <p className="settings-summary settings-merge-note" id={id + '-merge-help'}>Объединяет, не заменяет журнал. Учитывает удаления из файла.</p>
        {showMemoryCopy && <button className="btn secondary" disabled={anyBusy} onClick={() => exportJson(true)}>Скачать отдельную копию из памяти</button>}

        <p className="settings-feedback small" role="status">{backupMsg}</p>
        <details>
          <summary>Как перенести и что в копии</summary>
          <ol className="settings-backup-steps">
            <li>На старом устройстве нажмите «Скачать копию» и передайте файл себе.</li>
            <li>На новом откройте настройки BrewMate, нажмите «Загрузить из файла» и выберите копию.</li>
          </ol>
          <p>В полной копии: заваривания и каппинги, рецепты и зерно, замеры напитка и помола, профили помола (включая фото- и dial-in-профили), настройки кофемолки, вода и концентраты, сохранённые личные оценки, итоги комнат, решения и связи проб.</p>
          <p>Не входят настройки подключения к серверу и AI, ключи доступа к комнатам и незаписанные черновики. Если часть данных недоступна, приложение отдельно сообщит о неполной копии или предложит файл восстановления.</p>
        </details>
      </section>

      <section className="settings-section settings-exchange" aria-labelledby={id + '-cloud'}>
        <p className="settings-kicker">Для продвинутых</p>
        <h2 id={id + '-cloud'}>Ручная синхронизация</h2>
        <p className="settings-summary">Нужен свой Supabase. Нет сервера? Используйте копию файлом.</p>
        {saved && <p>{hasSyncDate
          ? `Последний успешный обмен: ${lastSync.toLocaleString('ru-RU')}.`
          : 'Настройки сохранены. Последний успешный обмен не записан.'}</p>}
        {saved && <p className="small">Чтобы получить свежие записи, нажмите «Обновить журнал» и на втором устройстве.</p>}
        {saved && <button className="btn" disabled={!ready || anyBusy || changed} onClick={() => void doSync()}>
          {busy ? 'Обновляю журнал…' : 'Обновить журнал'}
        </button>}
        {saved && changed && <p>Сохраните изменения, прежде чем обновлять журнал.</p>}
        <p className="settings-feedback small" role="status">{syncMsg}</p>
        {saved && !changed && createOffer?.config === saved && <div aria-busy={anyBusy}>
          <p>Проверьте адрес, ключ и код; чтобы повторить обмен, нажмите «Обновить журнал». Создавайте новый журнал только на первом устройстве, если на сервере ещё нет вашего журнала.</p>
          <p>На втором устройстве введите те же адрес, ключ и код и обновите журнал.</p>
          <button type="button" className="btn secondary" disabled={anyBusy} onClick={() => void doSync(true)}>Создать новый журнал на сервере</button>
          <button type="button" className="btn secondary" disabled={anyBusy} onClick={() => {
            if (operationOwner.isBusy()) return
            offerCreate(null)
            operationOwner.note('sync', 'Создание нового журнала отменено. Записи остались на устройстве.')
          }}>Не создавать</button>
          {busy && <p className="small" aria-live="polite">Создаю новый журнал…</p>}
        </div>}
        <details>
          <summary>{saved ? 'Настройки своего сервера' : 'Настроить свой сервер'}</summary>
          <p>Нужен уже настроенный проект Supabase. Откройте его и нажмите Connect, чтобы скопировать адрес и публичный ключ.</p>

          <fieldset className="settings-sync-fields" disabled={anyBusy} aria-label="Подключение к своему серверу">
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
          {!ready && <p className="small" id={id + '-save-help'}>Для сохранения заполните адрес проекта, публичный ключ и код подключения.</p>}
          <button className="btn secondary" aria-describedby={!ready ? id + '-save-help' : undefined} disabled={!ready || anyBusy || !changed} onClick={saveConnection}>
            {savingConnection ? 'Сохраняю настройки…' : 'Сохранить настройки'}
          </button>
        </details>
        <details>
          <summary>Что синхронизируется</summary>
          <p>Журнал завариваний, рецепты, зерно, сессии каппинга, замеры помола и фото- и dial-in-профили. Копию файлом это не заменяет: вода, концентраты, личные оценки CVA, итоги комнат, решения и связи проб, отдельная история замеров напитка и настройки кофемолки не синхронизируются.</p>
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
            <input ref={cjRef} type="file" accept="application/json,.json" disabled={anyBusy} hidden
              onChange={e => { const f = e.target.files?.[0]; if (f) importCoffeeJSON(f); e.currentTarget.value = '' }} />
            <button className="btn secondary" disabled={anyBusy} onClick={exportCoffeeJSON}>Рецепты в CoffeeJSON</button>
            <button className="btn secondary" disabled={anyBusy} onClick={() => cjRef.current?.click()}>Рецепты из CoffeeJSON</button>
            <p className="settings-feedback small" role="status">{recipeMsg}</p>
          </div>
        </details>
        <CheckForUpdate />
      </section>
    </div>
  )
}
