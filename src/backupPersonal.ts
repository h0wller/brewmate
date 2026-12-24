import type { BrewLog, Recipe } from './types'
import type { CvaRecord } from './cupping/cva'
import { CVA_STORAGE, readCva } from './cupping/cva'
import { collectRoomReports, parseRoomReport, roomReportKey, sameRoomReport, ROOM_REPORT_PREFIX, type RoomReport } from './cupping/roomReportArchive'
import type { Decision } from './brewlog/cupDecision'
import { DECISION_CLEARED_VALUE, decisionKey, decisions, sourceKey } from './brewlog/cupDecision'
import { stableJson } from './sync/merge'

/* Personal intent (repeat decisions, trial links) and private CVA sessions are
   not part of AppData or sync, but must survive a device move through a backup. */

export const PERSONAL_BACKUP_VERSION = 1 as const

export interface PersonalDecisionV1 {
  logId: string
  logCreatedAt: number
  decision: 'Повторить' | 'Доработать' | 'Не повторять'
}

export interface PersonalTrialSourceV1 {
  recipeId: string
  logId: string
  logCreatedAt: number
  repeat?: true
}

export interface PersonalClearedDecisionV1 {
  logId: string
  logCreatedAt: number
}

export interface PersonalBackupV1 {
  version: 1
  decisions: PersonalDecisionV1[]
  trialSources: PersonalTrialSourceV1[]
  cva: CvaRecord[]
  roomReports?: RoomReport[]
  /** Явные снятия отметок; отсутствует в старых копиях. */
  clearedDecisions?: PersonalClearedDecisionV1[]
}

export class PersonalBackupError extends Error {
  readonly reasons: readonly string[]
  constructor(reasons: string[]) {
    super('Некорректный раздел личных данных: ' + reasons.join('; '))
    this.name = 'PersonalBackupError'
    this.reasons = reasons
  }
}

// Storage key layout is owned by cupDecision; these prefixes mirror it and the
// tests build keys with the real helpers so a format change cannot go unnoticed.
const DECISION_PREFIX = 'brewmate.decision.v1.'
const SOURCE_PREFIX = 'brewmate.trial-source.v1.'

const compareText = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0

const validCreatedAt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0

const hasLoneSurrogate = (value: string) => {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
      index++
    } else if (code >= 0xdc00 && code <= 0xdfff) return true
  }
  return false
}

const validId = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0 && !hasLoneSurrogate(value)

const decisionIdentity = (entry: { logId: string; logCreatedAt: number }) =>
  JSON.stringify([entry.logId, entry.logCreatedAt])

const cupRef = (logId: string, logCreatedAt: number) => ({ id: logId, createdAt: logCreatedAt }) as BrewLog

// Mirrors cupDecision's private source identity: [logId, createdAt] or the repeat marker.
const sourceValue = (entry: Pick<PersonalTrialSourceV1, 'logId' | 'logCreatedAt' | 'repeat'>) =>
  JSON.stringify(entry.repeat ? [entry.logId, entry.logCreatedAt, 'repeat'] : [entry.logId, entry.logCreatedAt])

const sortDecisions = (list: PersonalDecisionV1[]): PersonalDecisionV1[] =>
  [...list].sort((a, b) =>
    compareText(a.logId, b.logId) || a.logCreatedAt - b.logCreatedAt || compareText(a.decision, b.decision))

const sortTrialSources = (list: PersonalTrialSourceV1[]): PersonalTrialSourceV1[] =>
  [...list].sort((a, b) =>
    compareText(a.recipeId, b.recipeId) || compareText(a.logId, b.logId) ||
    a.logCreatedAt - b.logCreatedAt || Number(a.repeat ?? false) - Number(b.repeat ?? false))

const sortCva = (list: CvaRecord[]): CvaRecord[] =>
  [...list].sort((a, b) => compareText(stableJson(a), stableJson(b)))

const dedupeDecisions = (list: PersonalDecisionV1[]): PersonalDecisionV1[] => {
  const seen = new Set<string>()
  return sortDecisions(list).filter(entry => {
    const identity = decisionIdentity(entry)
    if (seen.has(identity)) return false
    seen.add(identity)
    return true
  })
}

const sortCleared = (list: PersonalClearedDecisionV1[]): PersonalClearedDecisionV1[] =>
  [...list].sort((a, b) => compareText(a.logId, b.logId) || a.logCreatedAt - b.logCreatedAt)

const dedupeCleared = (list: PersonalClearedDecisionV1[]): PersonalClearedDecisionV1[] => {
  const seen = new Set<string>()
  return sortCleared(list).filter(entry => {
    const identity = decisionIdentity(entry)
    if (seen.has(identity)) return false
    seen.add(identity)
    return true
  })
}

const dedupeTrialSources = (list: PersonalTrialSourceV1[]): PersonalTrialSourceV1[] => {
  const seen = new Set<string>()
  return sortTrialSources(list).filter(entry => {
    if (seen.has(entry.recipeId)) return false
    seen.add(entry.recipeId)
    return true
  })
}

function parseDecisionKey(key: string): { logId: string; logCreatedAt: number } | undefined {
  let parsed: unknown
  try { parsed = JSON.parse(key.slice(DECISION_PREFIX.length)) } catch { return }
  if (!Array.isArray(parsed) || parsed.length !== 2) return
  const [logId, logCreatedAt] = parsed
  return validId(logId) && validCreatedAt(logCreatedAt) ? { logId, logCreatedAt } : undefined
}

function parseSourceValue(raw: string | null): Omit<PersonalTrialSourceV1, 'recipeId'> | undefined {
  if (raw === null) return
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return }
  if (!Array.isArray(parsed) || (parsed.length !== 2 && parsed.length !== 3)) return
  const [logId, logCreatedAt, kind] = parsed
  if (!validId(logId) || !validCreatedAt(logCreatedAt)) return
  if (kind !== undefined && kind !== 'repeat') return
  return kind === 'repeat' ? { logId, logCreatedAt, repeat: true } : { logId, logCreatedAt }
}

/** Reads only the three personal key families and drops malformed values. */
export function collectPersonalBackup(
  storage: Pick<Storage, 'length' | 'key' | 'getItem'> = localStorage,
): PersonalBackupV1 {
  const decisionList: PersonalDecisionV1[] = []
  const clearedList: PersonalClearedDecisionV1[] = []
  const trialSourceList: PersonalTrialSourceV1[] = []
  let cva: CvaRecord[] = []
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index)
    if (key === null) continue
    if (key.startsWith(DECISION_PREFIX)) {
      const identity = parseDecisionKey(key)
      if (!identity) continue
      const value = storage.getItem(key)
      if (value === DECISION_CLEARED_VALUE) { clearedList.push(identity); continue }
      if (!decisions.includes(value as Decision)) continue
      decisionList.push({ ...identity, decision: value as Decision })
    } else if (key.startsWith(SOURCE_PREFIX)) {
      const recipeId = key.slice(SOURCE_PREFIX.length)
      if (!validId(recipeId)) continue
      const value = parseSourceValue(storage.getItem(key))
      if (value) trialSourceList.push({ recipeId, ...value })
    } else if (key === CVA_STORAGE) {
      try { cva = readCva(storage.getItem(key)) } catch { cva = [] }
    }
  }
  const roomReports = collectRoomReports(storage).reports
  return {
    version: PERSONAL_BACKUP_VERSION,
    decisions: dedupeDecisions(decisionList),
    trialSources: dedupeTrialSources(trialSourceList),
    cva: sortCva(cva),
    ...(roomReports.length ? {roomReports} : {}),
    ...(clearedList.length ? { clearedDecisions: dedupeCleared(clearedList) } : {}),
  }
}

function readDecisions(raw: unknown, reasons: string[]): PersonalDecisionV1[] {
  if (!Array.isArray(raw)) {
    reasons.push('решения: раздел отсутствует или не массив')
    return []
  }
  const result: PersonalDecisionV1[] = []
  raw.forEach((value, index) => {
    const label = `решения[${index}]`
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      reasons.push(`${label}: запись не объект`)
      return
    }
    const entry = value as Record<string, unknown>
    const logId = validId(entry.logId) ? entry.logId : undefined
    if (logId === undefined) reasons.push(`${label}: logId пустой или содержит суррогат`)
    if (!validCreatedAt(entry.logCreatedAt)) reasons.push(`${label}: logCreatedAt должен быть целым числом больше 0`)
    if (!decisions.includes(entry.decision as Decision)) reasons.push(`${label}: неизвестное решение`)
    if (logId !== undefined && validCreatedAt(entry.logCreatedAt) && decisions.includes(entry.decision as Decision)) {
      result.push({ logId, logCreatedAt: entry.logCreatedAt, decision: entry.decision as Decision })
    }
  })
  const byIdentity = new Map<string, string>()
  for (const entry of result) {
    const identity = decisionIdentity(entry)
    const previous = byIdentity.get(identity)
    if (previous !== undefined && previous !== entry.decision) {
      reasons.push(`решения: для одной чашки указаны разные решения (${entry.logId})`)
    }
    byIdentity.set(identity, previous ?? entry.decision)
  }
  return result
}

function readClearedDecisions(raw: unknown, reasons: string[]): PersonalClearedDecisionV1[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) {
    reasons.push('снятые отметки: раздел не массив')
    return []
  }
  const result: PersonalClearedDecisionV1[] = []
  raw.forEach((value, index) => {
    const label = `снятые отметки[${index}]`
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      reasons.push(`${label}: запись не объект`)
      return
    }
    const entry = value as Record<string, unknown>
    const logId = validId(entry.logId) ? entry.logId : undefined
    if (logId === undefined) reasons.push(`${label}: logId пустой или содержит суррогат`)
    if (!validCreatedAt(entry.logCreatedAt)) reasons.push(`${label}: logCreatedAt должен быть целым числом больше 0`)
    if (logId !== undefined && validCreatedAt(entry.logCreatedAt)) result.push({ logId, logCreatedAt: entry.logCreatedAt })
  })
  return result
}

function readTrialSources(raw: unknown, reasons: string[]): PersonalTrialSourceV1[] {
  if (!Array.isArray(raw)) {
    reasons.push('связи: раздел отсутствует или не массив')
    return []
  }
  const result: PersonalTrialSourceV1[] = []
  raw.forEach((value, index) => {
    const label = `связи[${index}]`
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      reasons.push(`${label}: запись не объект`)
      return
    }
    const entry = value as Record<string, unknown>
    const recipeId = validId(entry.recipeId) ? entry.recipeId : undefined
    const logId = validId(entry.logId) ? entry.logId : undefined
    if (recipeId === undefined) reasons.push(`${label}: recipeId пустой или содержит суррогат`)
    if (logId === undefined) reasons.push(`${label}: logId пустой или содержит суррогат`)
    if (!validCreatedAt(entry.logCreatedAt)) reasons.push(`${label}: logCreatedAt должен быть целым числом больше 0`)
    if (entry.repeat !== undefined && entry.repeat !== true) reasons.push(`${label}: repeat допускается только как true`)
    if (recipeId !== undefined && logId !== undefined && validCreatedAt(entry.logCreatedAt) &&
        (entry.repeat === undefined || entry.repeat === true)) {
      result.push(entry.repeat === true
        ? { recipeId, logId, logCreatedAt: entry.logCreatedAt, repeat: true }
        : { recipeId, logId, logCreatedAt: entry.logCreatedAt })
    }
  })
  const byRecipe = new Map<string, PersonalTrialSourceV1>()
  for (const entry of result) {
    const previous = byRecipe.get(entry.recipeId)
    if (previous && stableJson(previous) !== stableJson(entry)) {
      reasons.push(`связи: для рецепта ${entry.recipeId} указаны разные источники`)
    }
    byRecipe.set(entry.recipeId, previous ?? entry)
  }
  return result
}

function readCvaSection(raw: unknown, reasons: string[]): CvaRecord[] {
  if (!Array.isArray(raw)) {
    reasons.push('CVA: раздел отсутствует или не массив')
    return []
  }
  try {
    return readCva(JSON.stringify(raw))
  } catch (error) {
    reasons.push('CVA: запись не прошла проверку формата' +
      (error instanceof Error && error.message ? ` (${error.message})` : ''))
    return []
  }
}

/** Strict v1 reader. Unknown versions are ignored; a broken v1 is never partly accepted. */
export function readPersonalBackup(raw: unknown): PersonalBackupV1 | undefined {
  if (raw === null || raw === undefined) return undefined
  if (typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const root = raw as Record<string, unknown>
  if (root.version !== PERSONAL_BACKUP_VERSION) return undefined
  // A v1-shaped object without any personal section is some other file (for
  // example a whole app backup) and must not stop the import.
  if (!('decisions' in root) && !('trialSources' in root) && !('cva' in root)) return undefined
  const reasons: string[] = []
  const roomReports:RoomReport[] = []
  const reportsById = new Map<string,RoomReport>()
  if (root.roomReports !== undefined) {
    if (!Array.isArray(root.roomReports)) reasons.push('итоги каппинга: не массив')
    else for (const raw of root.roomReports) {
      const report = parseRoomReport(raw)
      if (!report) { reasons.push('итоги каппинга: некорректный отчёт'); continue }
      const previous = reportsById.get(report.id)
      if (previous && !sameRoomReport(previous,report)) reasons.push('итоги каппинга: конфликт ID')
      else if (!previous) { reportsById.set(report.id,report); roomReports.push(report) }
    }
  }
  const decisionList = readDecisions(root.decisions, reasons)
  const trialSourceList = readTrialSources(root.trialSources, reasons)
  const cvaList = readCvaSection(root.cva, reasons)
  const clearedList = readClearedDecisions(root.clearedDecisions, reasons)
  if (reasons.length) throw new PersonalBackupError(reasons)
  return {
    version: PERSONAL_BACKUP_VERSION,
    decisions: dedupeDecisions(decisionList),
    trialSources: dedupeTrialSources(trialSourceList),
    cva: sortCva(cvaList),
    ...(roomReports.length ? {roomReports} : {}),
    ...(clearedList.length ? { clearedDecisions: dedupeCleared(clearedList) } : {}),
  }
}

export interface PersonalRestoreEntry {
  key: string
  reason: string
}

export interface PersonalRestoreSection {
  /** Storage key → value to write. */
  write: Record<string, string>
  /** Storage keys left untouched because the local value wins or already matches. */
  kept: string[]
  /** Entries not restored, with a short Russian reason. */
  skipped: PersonalRestoreEntry[]
  /** Entries where a different local value wins, with a short Russian reason. */
  conflicts: PersonalRestoreEntry[]
}

export interface PersonalRestorePlan {
  decisions: PersonalRestoreSection
  trialSources: PersonalRestoreSection
  cva: PersonalRestoreSection
  roomReports: PersonalRestoreSection
  cleared: PersonalRestoreSection
  /** Сколько записей CVA планировалось добавить (для отчёта по успешным записям). */
  cvaAdded: number
  /** Плановый отчёт (если бы все записи удались). Итоговый для UI — personalRestoreReport. */
  report: string[]
}

export interface PersonalRestoreLocal {
  /** Key suffix → value: `JSON.stringify([logId, logCreatedAt])` → decision. */
  decisions: Map<string, string>
  /** Recipe ID → raw trial-source value. */
  trialSources: Map<string, string>
  cva: CvaRecord[]
  roomReports?: RoomReport[]
  /** Идентичности чашек, где отметка снята явно; локальное снятие побеждает старую копию. */
  cleared?: Set<string>
}

export interface PersonalRestoreRecords {
  logs: readonly BrewLog[]
  recipes: readonly Recipe[]
  deleted: Readonly<Record<string, number>>
}

const emptySection = (): PersonalRestoreSection => ({ write: {}, kept: [], skipped: [], conflicts: [] })

// Same tombstone rule as merge: a record is dropped when deletedAt >= updatedAt.
const isLive = (record: { id: string; updatedAt?: number }, deleted: Readonly<Record<string, number>>) => {
  const deletedAt = Object.hasOwn(deleted, record.id) ? deleted[record.id] : undefined
  return !(deletedAt !== undefined && deletedAt >= (record.updatedAt ?? 0))
}

function indexById<T extends { id: string }>(list: readonly T[]): Map<string, T[]> {
  const map = new Map<string, T[]>()
  for (const item of list) {
    const bucket = map.get(item.id)
    if (bucket) bucket.push(item)
    else map.set(item.id, [item])
  }
  return map
}

type CupState = 'ok' | 'missing' | 'deleted' | 'mismatch'
const CUP_REASON: Record<Exclude<CupState, 'ok'>, string> = {
  missing: 'чашки нет',
  deleted: 'чашка удалена',
  mismatch: 'ID совпал, запись другая',
}

function cupState(
  entry: { logId: string; logCreatedAt: number },
  logsById: Map<string, BrewLog[]>,
  deleted: Readonly<Record<string, number>>,
): CupState {
  const sameId = logsById.get(entry.logId)
  if (!sameId?.length) return 'missing'
  const live = sameId.filter(log => isLive(log, deleted))
  if (!live.length) return 'deleted'
  return live.every(log => log.createdAt === entry.logCreatedAt) ? 'ok' : 'mismatch'
}

function recipeState(
  recipeId: string,
  recipesById: Map<string, Recipe[]>,
  deleted: Readonly<Record<string, number>>,
): 'ok' | 'missing' | 'deleted' {
  const sameId = recipesById.get(recipeId)
  if (!sameId?.length) return 'missing'
  return sameId.some(recipe => isLive(recipe, deleted)) ? 'ok' : 'deleted'
}

const unique = (values: string[]) => [...new Set(values)]

/** Pure conflict resolution: local personal data is never overwritten. */
export function planPersonalRestore(
  personal: PersonalBackupV1,
  local: PersonalRestoreLocal,
  records: PersonalRestoreRecords,
): PersonalRestorePlan {
  const logsById = indexById(records.logs)
  const recipesById = indexById(records.recipes)
  const decisionsSection = emptySection()
  const trialSourcesSection = emptySection()
  const cvaSection = emptySection()
  const roomReportsSection = emptySection()
  const clearedSection = emptySection()
  const fileCleared = new Set((personal.clearedDecisions ?? []).map(decisionIdentity))

  for (const entry of personal.decisions) {
    const key = decisionKey(cupRef(entry.logId, entry.logCreatedAt))
    const identity = decisionIdentity(entry)
    if (local.decisions.has(identity) || local.cleared?.has(identity) || fileCleared.has(identity)) {
      decisionsSection.kept.push(key)
      continue
    }
    const state = cupState(entry, logsById, records.deleted)
    if (state !== 'ok') {
      decisionsSection.skipped.push({ key, reason: CUP_REASON[state] })
      continue
    }
    decisionsSection.write[key] = entry.decision
  }

  for (const entry of personal.clearedDecisions ?? []) {
    const key = decisionKey(cupRef(entry.logId, entry.logCreatedAt))
    const identity = decisionIdentity(entry)
    if (local.decisions.has(identity) || local.cleared?.has(identity)) {
      clearedSection.kept.push(key)
      continue
    }
    const state = cupState(entry, logsById, records.deleted)
    if (state !== 'ok') {
      clearedSection.skipped.push({ key, reason: CUP_REASON[state] })
      continue
    }
    clearedSection.write[key] = DECISION_CLEARED_VALUE
  }

  for (const entry of personal.trialSources) {
    const key = sourceKey(entry.recipeId)
    const value = sourceValue(entry)
    const existing = local.trialSources.get(entry.recipeId)
    if (existing !== undefined) {
      if (existing === value) trialSourcesSection.kept.push(key)
      else trialSourcesSection.conflicts.push({ key, reason: 'локальная связь другая' })
      continue
    }
    const recipe = recipeState(entry.recipeId, recipesById, records.deleted)
    if (recipe !== 'ok') {
      trialSourcesSection.skipped.push({ key, reason: recipe === 'missing' ? 'рецепта нет' : 'рецепт удалён' })
      continue
    }
    const cup = cupState(entry, logsById, records.deleted)
    if (cup !== 'ok') {
      trialSourcesSection.skipped.push({ key, reason: CUP_REASON[cup] })
      continue
    }
    trialSourcesSection.write[key] = value
  }

  const localCvaById = new Map<string, CvaRecord>()
  const localCvaByJson = new Map<string, CvaRecord>()
  for (const record of local.cva) {
    if (record.id) localCvaById.set(record.id, record)
    localCvaByJson.set(stableJson(record), record)
  }
  const addedCva: CvaRecord[] = []
  for (const record of personal.cva) {
    const json = stableJson(record)
    const match = record.id ? localCvaById.get(record.id) : localCvaByJson.get(json)
    if (match) {
      if (stableJson(match) === json) cvaSection.kept.push(record.id || json)
      else cvaSection.conflicts.push({ key: record.id || json, reason: 'тот же ID, другое содержимое' })
      continue
    }
    addedCva.push(record)
    localCvaByJson.set(json, record)
    if (record.id) localCvaById.set(record.id, record)
  }
  if (addedCva.length) cvaSection.write[CVA_STORAGE] = JSON.stringify([...local.cva, ...addedCva])

  const byRoom = new Map((local.roomReports ?? []).map(item => [item.id,item]))
  for (const item of personal.roomReports ?? []) {
    const key = roomReportKey(item.id)
    const previous = byRoom.get(item.id)
    if (!previous) roomReportsSection.write[key] = JSON.stringify(item)
    else if (sameRoomReport(previous,item)) roomReportsSection.kept.push(key)
    else roomReportsSection.conflicts.push({key,reason:'тот же ID итогов каппинга, другое содержимое'})
  }
  const report = ['Личные данные']
  if (Object.keys(decisionsSection.write).length) report.push(`Добавлено решений: ${Object.keys(decisionsSection.write).length}`)
  if (Object.keys(trialSourcesSection.write).length) report.push(`Добавлено связей: ${Object.keys(trialSourcesSection.write).length}`)
  if (Object.keys(roomReportsSection.write).length) report.push(`Добавлено итогов каппинга: ${Object.keys(roomReportsSection.write).length}`)
  if (addedCva.length) report.push(`Добавлено записей CVA: ${addedCva.length}`)
  const kept = decisionsSection.kept.length + trialSourcesSection.kept.length + cvaSection.kept.length + roomReportsSection.kept.length
  if (kept) report.push(`Сохранено локальных: ${kept}`)
  for (const reason of unique([...decisionsSection.skipped, ...trialSourcesSection.skipped].map(entry => entry.reason))) {
    report.push(`Пропущено: ${reason}`)
  }
  for (const reason of unique([...trialSourcesSection.conflicts, ...cvaSection.conflicts, ...roomReportsSection.conflicts].map(entry => entry.reason))) {
    report.push(`Конфликт: ${reason}`)
  }

  return { decisions: decisionsSection, trialSources: trialSourcesSection, cva: cvaSection, roomReports:roomReportsSection, cleared: clearedSection, cvaAdded: addedCva.length, report }
}

/** Writes only the planned keys; a failed write is reported, never thrown. */
export function applyPersonalRestore(
  plan: PersonalRestorePlan,
  storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage,
): { written: string[]; failed: string[] } {
  const written: string[] = []
  const failed: string[] = []
  for (const section of [plan.decisions, plan.trialSources, plan.cva, plan.cleared, plan.roomReports]) {
    for (const [key, value] of Object.entries(section.write)) {
      try {
        if (key.startsWith(ROOM_REPORT_PREFIX)) {
          const previous = storage.getItem(key)
          if (previous !== null) {
            if (previous === value) written.push(key)
            else failed.push(key)
            continue
          }
        }
        storage.setItem(key, value)
        if (storage.getItem(key) === value) written.push(key)
        else failed.push(key)
      } catch { failed.push(key) }
    }
  }
  return { written, failed }
}

/** Итоговый отчёт по фактически записанным ключам, а не по плану. Атомарность не обещается. */
export function personalRestoreReport(
  plan: PersonalRestorePlan,
  result: { written: string[]; failed: string[] },
): string[] {
  const written = new Set(result.written)
  const added = (section: PersonalRestoreSection) =>
    Object.keys(section.write).filter(key => written.has(key)).length
  const decisionsAdded = added(plan.decisions)
  const linksAdded = added(plan.trialSources)
  const clearedAdded = added(plan.cleared)
  const cvaAdded = written.has(CVA_STORAGE) ? plan.cvaAdded : 0
  const report = ['Личные данные']
  if (decisionsAdded) report.push(`Добавлено решений: ${decisionsAdded}`)
  if (linksAdded) report.push(`Добавлено связей: ${linksAdded}`)
  if (added(plan.roomReports)) report.push(`Добавлено итогов каппинга: ${added(plan.roomReports)}`)
  if (cvaAdded) report.push(`Добавлено записей CVA: ${cvaAdded}`)
  if (clearedAdded) report.push(`Восстановлено снятий: ${clearedAdded}`)
  const kept = plan.decisions.kept.length + plan.trialSources.kept.length + plan.cva.kept.length + plan.cleared.kept.length + plan.roomReports.kept.length
  if (kept) report.push(`Сохранено локальных: ${kept}`)
  for (const reason of unique([...plan.decisions.skipped, ...plan.trialSources.skipped, ...plan.cleared.skipped].map(entry => entry.reason))) {
    report.push(`Пропущено: ${reason}`)
  }
  for (const reason of unique([...plan.trialSources.conflicts, ...plan.cva.conflicts, ...plan.roomReports.conflicts].map(entry => entry.reason))) {
    report.push(`Конфликт: ${reason}`)
  }
  if (result.failed.length) {
    const failedNames: string[] = []
    const failedCount = (section: PersonalRestoreSection, label: string) => {
      const count = Object.keys(section.write).filter(key => !written.has(key)).length
      if (count) failedNames.push(`${label} (${count})`)
    }
    failedCount(plan.decisions, 'решения')
    failedCount(plan.trialSources, 'связи')
    failedCount(plan.cleared, 'снятия')
    failedCount(plan.roomReports, 'итоги каппинга')
    if (Object.keys(plan.cva.write).length && !written.has(CVA_STORAGE)) failedNames.push('CVA')
    report.push(`Не удалось записать личных ключей: ${result.failed.length}; остальные данные сохранены.`)
    report.push(`Не перенеслось: ${failedNames.join(', ')}`)
  }
  return report
}

/** Current-device state in the shape planPersonalRestore expects. */
export function localPersonalState(personal: PersonalBackupV1): PersonalRestoreLocal {
  return {
    decisions: new Map(personal.decisions.map(entry => [decisionIdentity(entry), entry.decision])),
    trialSources: new Map(personal.trialSources.map(entry => [entry.recipeId, sourceValue(entry)])),
    cva: personal.cva,
    roomReports:personal.roomReports,
    cleared: new Set((personal.clearedDecisions ?? []).map(decisionIdentity)),
  }
}

/** A stored CVA blob exists but cannot be read: an import must not overwrite it. */
export function unreadableCva(storage: Pick<Storage, 'getItem'> = localStorage): boolean {
  const raw = storage.getItem(CVA_STORAGE)
  if (raw === null) return false
  try { readCva(raw); return false } catch { return true }
}
