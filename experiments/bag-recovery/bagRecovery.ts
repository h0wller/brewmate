/**
 * Isolated prototype of local bag-accounting recovery (#454). It uses one
 * IndexedDB database and does not touch BrewMate runtime, AppData, backup/sync
 * or BrewLog. It does NOT provide cross-key atomicity or exactly-once delivery:
 * the cup record and the ledger are separate commits; recovery reconciles them.
 */

import { replayBagInventory, type BagEvent } from '../../src/beans/bagInventory'

export interface CupAnchor {
  cupId: string
  createdAt: number
  startedAt: number
}

export type DoseSource = 'actual-dry-dose' | 'user-confirmed' | 'unknown'

export interface ConfirmedCupRecord {
  key: string // exact anchor key
  anchor: CupAnchor
  bagId: string
  doseMg: number | null
  doseSource: DoseSource
  savedAt: number
  /** Captured atomically when the cup is first written, not supplied by caller. */
  confirmedReconcileCount?: number
  deletedAt?: number
}

export type IntentStatus = 'pending' | 'committed' | 'cancelled' | 'conflict'

export interface PendingIntent {
  operationId: string
  kind: 'saved-cup' | 'reconcile'
  bagId: string
  anchor?: CupAnchor
  doseMg?: number | null
  doseSource?: DoseSource
  observedRevision?: number
  reconcileCount?: number
  expectedRemainingMg?: number | null
  measuredMg?: number
  status: IntentStatus
  reason?: string
  createdAt: number
}

export interface LedgerEntry {
  operationId: string
  kind: 'saved-cup' | 'reconcile'
  status: 'pending' | 'committed' | 'cancelled' | 'conflict'
  anchorKey?: string
  doseMg?: number | null
  measuredMg?: number
  reason?: string
  incoming?: string
}

export interface LedgerRecord {
  bagId: string
  remainingMg: number | null
  initialMg: number | null
  events: BagEvent[]
  entries: LedgerEntry[]
}

export interface RecoveryOutcome {
  status: IntentStatus
  deducted: boolean
  reason?: string
  remainingMg: number | null
}

export type FaultPoint =
  | 'before-ledger'
  | 'after-ledger'
  | 'before-cup'
  | 'after-cup'
  | 'before-recover'
  | 'after-recover'

export interface SaveCupInput {
  operationId: string
  bagId: string
  anchor: CupAnchor
  doseMg: number | null
  doseSource: DoseSource
}

export const DB_NAME = 'brewmate-bag-recovery-v1'
export const DB_VERSION = 1

export function isValidCupAnchor(value: unknown): value is CupAnchor {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const v = value as Record<string, unknown>
  return typeof v.cupId === 'string' && v.cupId.trim().length > 0 && v.cupId.length <= 160 &&
    Number.isSafeInteger(v.createdAt) && (v.createdAt as number) > 0 &&
    Number.isSafeInteger(v.startedAt) && (v.startedAt as number) > 0
}

export const cupAnchorKey = (anchor: CupAnchor): string => {
  if (!isValidCupAnchor(anchor)) throw new Error('Invalid cup anchor')
  return JSON.stringify([anchor.cupId, anchor.createdAt, anchor.startedAt])
}

export const savedCupOperationId = (bagId: string, anchor: CupAnchor): string =>
  'cup:' + bagId + ':' + cupAnchorKey(anchor)

export const reconcileOperationId = (bagId: string, expectedRemainingMg: number | null, measuredMg: number, expectedRevision: number): string =>
  'reconcile:' + bagId + ':' + String(expectedRemainingMg) + ':' + measuredMg + ':' + expectedRevision

/** Stable global identity in the event stream; independent of operation/bag ID. */
export const savedCupEventId = (anchor: CupAnchor): string => 'cup-anchor:' + cupAnchorKey(anchor)

export function cupAnchorFromEventId(id: string): CupAnchor | null {
  if (!id.startsWith('cup-anchor:')) return null
  try {
    const parsed: unknown = JSON.parse(id.slice('cup-anchor:'.length))
    if (!Array.isArray(parsed) || parsed.length !== 3) return null
    const anchor = { cupId: parsed[0], createdAt: parsed[1], startedAt: parsed[2] }
    return isValidCupAnchor(anchor) && savedCupEventId(anchor) === id ? anchor : null
  } catch { return null }
}

function assertDose(doseMg: number | null, source: DoseSource) {
  if (!['actual-dry-dose', 'user-confirmed', 'unknown'].includes(source)) throw new Error('Invalid dose source')
  if (doseMg !== null && (!Number.isSafeInteger(doseMg) || doseMg <= 0)) throw new Error('Invalid dose mass')
  if (doseMg === null && source !== 'unknown') throw new Error('Unknown dose must have unknown source')
  if (doseMg !== null && source === 'unknown') throw new Error('Known dose needs a confirmed source')
}

export function confirmedCup(input: {
  bagId: string
  anchor: CupAnchor
  doseMg: number | null
  doseSource: DoseSource
  savedAt?: number
  deletedAt?: number
}): ConfirmedCupRecord {
  if (typeof input.bagId !== 'string' || !input.bagId.trim()) throw new Error('Invalid bag ID')
  if (input.savedAt !== undefined && (!Number.isSafeInteger(input.savedAt) || input.savedAt <= 0)) throw new Error('Invalid savedAt')
  const key = cupAnchorKey(input.anchor)
  assertDose(input.doseMg, input.doseSource)
  if (input.deletedAt !== undefined && (!Number.isSafeInteger(input.deletedAt) || input.deletedAt <= 0)) throw new Error('Invalid deletion time')
  return {
    key, anchor: input.anchor, bagId: input.bagId, doseMg: input.doseMg, doseSource: input.doseSource,
    savedAt: input.savedAt ?? Date.now(), ...(input.deletedAt === undefined ? {} : { deletedAt: input.deletedAt }),
  }
}

export function openBagRecoveryDb(name = DB_NAME): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains('cups')) {
        const cups = db.createObjectStore('cups', { keyPath: 'key' })
        cups.createIndex('cupId', 'anchor.cupId', { unique: false })
      }
      if (!db.objectStoreNames.contains('intents')) db.createObjectStore('intents', { keyPath: 'operationId' })
      if (!db.objectStoreNames.contains('ledgers')) db.createObjectStore('ledgers', { keyPath: 'bagId' })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'))
  })
}

export function deleteBagRecoveryDb(name = DB_NAME): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error ?? new Error('IndexedDB delete failed'))
    request.onblocked = () => reject(new Error('IndexedDB delete blocked by an open connection'))
  })
}

const requestResult = <T>(request: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'))
})

const transactionDone = (tx: IDBTransaction): Promise<void> => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve()
  tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'))
  tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'))
})

export async function seedLedger(db: IDBDatabase, bagId: string, remainingMg: number | null): Promise<void> {
  if (!bagId.trim()) throw new Error('Invalid bag ID')
  if (remainingMg !== null && (!Number.isSafeInteger(remainingMg) || remainingMg < 0)) throw new Error('Invalid opening mass')
  const tx = db.transaction('ledgers', 'readwrite')
  const completed = transactionDone(tx)
  const store = tx.objectStore('ledgers')
  if (!await requestResult(store.get(bagId))) store.add({ bagId, remainingMg, initialMg: remainingMg, events: [], entries: [] } satisfies LedgerRecord)
  await completed
}

const sameSavedCup = (intent: PendingIntent, input: SaveCupInput): boolean =>
  intent.kind === 'saved-cup' && intent.bagId === input.bagId &&
  intent.anchor !== undefined && cupAnchorKey(intent.anchor) === cupAnchorKey(input.anchor) &&
  intent.doseMg === input.doseMg && intent.doseSource === input.doseSource

const inputFingerprint = (input: SaveCupInput): string =>
  JSON.stringify([input.bagId, cupAnchorKey(input.anchor), input.doseMg, input.doseSource])

/** Atomic within IndexedDB: intent + pending ledger entry are written in one transaction. */
export async function beginSavedCup(db: IDBDatabase, input: SaveCupInput, now = Date.now()): Promise<{ status: IntentStatus; reason?: string; duplicate?: boolean }> {
  if (!isValidCupAnchor(input.anchor)) throw new Error('Invalid cup anchor')
  if (!input.operationId.trim() || !input.bagId.trim() || !Number.isSafeInteger(now) || now <= 0) throw new Error('Invalid intent')
  assertDose(input.doseMg, input.doseSource)
  const tx = db.transaction(['intents', 'ledgers'], 'readwrite')
  const completed = transactionDone(tx)
  const intents = tx.objectStore('intents')
  const ledgers = tx.objectStore('ledgers')
  const existing = await requestResult(intents.get(input.operationId)) as PendingIntent | undefined
  if (existing) {
    if (sameSavedCup(existing, input)) {
      await completed
      return { status: existing.status, reason: existing.reason, duplicate: true }
    }
    const ledger = await requestResult(ledgers.get(input.bagId)) as LedgerRecord | undefined
    if (ledger) {
      // The exact normalized conflicting payload is an evidence witness,
      // not a new event on each delivery attempt. Read and append share
      // the same native transaction; no clock or generated ID is needed.
      const incoming = inputFingerprint(input)
      const witnessed = ledger.entries.some(entry =>
        entry.operationId === input.operationId && entry.kind === 'saved-cup' &&
        entry.status === 'conflict' && entry.reason === 'payload-mismatch' &&
        entry.incoming === incoming)
      if (!witnessed) {
        ledger.entries.push({
          operationId: input.operationId, kind: 'saved-cup', status: 'conflict',
          reason: 'payload-mismatch', incoming,
        })
        ledgers.put(ledger)
      }
    }
    await completed
    return { status: 'conflict', reason: 'payload-mismatch' }
  }
  const all = await requestResult(intents.getAll()) as PendingIntent[]
  const duplicateAnchor = all.find(item => item.kind === 'saved-cup' && item.anchor && cupAnchorKey(item.anchor) === cupAnchorKey(input.anchor))
  if (duplicateAnchor) {
    await completed
    return { status: 'conflict', reason: 'duplicate-cup-anchor' }
  }
  const intent: PendingIntent = {
    operationId: input.operationId, kind: 'saved-cup', bagId: input.bagId,
    anchor: input.anchor, doseMg: input.doseMg, doseSource: input.doseSource, status: 'pending', createdAt: now,
  }
  intents.put(intent)
  const ledger = await requestResult(ledgers.get(input.bagId)) as LedgerRecord | undefined
  if (!ledger) {
    intent.reason = 'history-unavailable'
    intents.put(intent)
  } else if (!ledger.entries.some(entry => entry.operationId === input.operationId)) {
    intent.reconcileCount = ledger.events.filter(event => event.kind === 'reconcile').length
    intents.put(intent)
    ledger.entries.push({
      operationId: input.operationId, kind: 'saved-cup', status: 'pending',
      anchorKey: cupAnchorKey(input.anchor), doseMg: input.doseMg,
    })
    ledgers.put(ledger)
  }
  await completed
  return { status: 'pending' }
}

/** Atomic within IndexedDB: reconcile intent + pending ledger entry in one transaction. */
export async function beginReconcile(db: IDBDatabase, input: {
  operationId: string; bagId: string; expectedRemainingMg: number | null; measuredMg: number; expectedRevision: number
}, now = Date.now()): Promise<{ status: IntentStatus; reason?: string; duplicate?: boolean }> {
  if (!input.operationId.trim() || !input.bagId.trim() || !Number.isSafeInteger(now) || now <= 0) throw new Error('Invalid intent')
  if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) throw new Error('Invalid observed revision')
  if (!Number.isSafeInteger(input.measuredMg) || input.measuredMg < 0) throw new Error('Invalid measured mass')
  if (input.expectedRemainingMg !== null && !Number.isSafeInteger(input.expectedRemainingMg)) throw new Error('Invalid expected mass')
  const tx = db.transaction(['intents', 'ledgers'], 'readwrite')
  const completed = transactionDone(tx)
  const intents = tx.objectStore('intents')
  const ledgers = tx.objectStore('ledgers')
  const existing = await requestResult(intents.get(input.operationId)) as PendingIntent | undefined
  if (existing) {
    const same = existing.kind === 'reconcile' && existing.bagId === input.bagId &&
      existing.expectedRemainingMg === input.expectedRemainingMg && existing.measuredMg === input.measuredMg &&
      existing.observedRevision === input.expectedRevision
    if (same) { await completed; return { status: existing.status, reason: existing.reason, duplicate: true } }
    await completed
    return { status: 'conflict', reason: 'payload-mismatch' }
  }
  const intent: PendingIntent = {
    operationId: input.operationId, kind: 'reconcile', bagId: input.bagId,
    expectedRemainingMg: input.expectedRemainingMg, measuredMg: input.measuredMg, observedRevision: input.expectedRevision,
    status: 'pending', createdAt: now,
  }
  intents.put(intent)
  const ledger = await requestResult(ledgers.get(input.bagId)) as LedgerRecord | undefined
  if (!ledger) intent.reason = 'history-unavailable'
  else if (!ledger.entries.some(entry => entry.operationId === input.operationId)) {
    ledger.entries.push({ operationId: input.operationId, kind: 'reconcile', status: 'pending', measuredMg: input.measuredMg })
    ledgers.put(ledger)
  }
  if (intent.reason) intents.put(intent)
  await completed
  return { status: 'pending', reason: intent.reason }
}

export async function putConfirmedCup(db: IDBDatabase, record: ConfirmedCupRecord): Promise<void> {
  if (record.key !== cupAnchorKey(record.anchor)) throw new Error('Cup key does not match anchor')
  confirmedCup(record)
  const tx = db.transaction(['cups', 'ledgers'], 'readwrite')
  const completed = transactionDone(tx)
  const cups = tx.objectStore('cups')
  const existing = await requestResult(cups.get(record.key)) as ConfirmedCupRecord | undefined
  if (existing) {
    const same = existing.bagId === record.bagId && existing.doseMg === record.doseMg && existing.doseSource === record.doseSource
    await completed
    if (!same) throw new Error('Confirmed cup payload conflict')
    return
  }
  const ledger = await requestResult(tx.objectStore('ledgers').get(record.bagId)) as LedgerRecord | undefined
  // Reconciliation can only run before or after this transaction, never between
  // the witness read and cup write. Do not trust caller-provided witness fields.
  const { confirmedReconcileCount: _ignored, ...validatedRecord } = record
  cups.add({ ...validatedRecord, ...(ledger ? { confirmedReconcileCount: ledger.events.filter(event => event.kind === 'reconcile').length } : {}) })
  await completed
}

export async function markCupDeleted(db: IDBDatabase, key: string, deletedAt = Date.now()): Promise<void> {
  if (!Number.isSafeInteger(deletedAt) || deletedAt <= 0) throw new Error('Invalid deletion date')
  const tx = db.transaction('cups', 'readwrite')
  const completed = transactionDone(tx)
  const cups = tx.objectStore('cups')
  const record = await requestResult(cups.get(key)) as ConfirmedCupRecord | undefined
  if (!record) throw new Error('Cup not found')
  cups.put({ ...record, deletedAt })
  await completed
}

export async function updateCupDose(db: IDBDatabase, key: string, doseMg: number | null, doseSource: DoseSource): Promise<void> {
  assertDose(doseMg, doseSource)
  const tx = db.transaction('cups', 'readwrite')
  const completed = transactionDone(tx)
  const cups = tx.objectStore('cups')
  const record = await requestResult(cups.get(key)) as ConfirmedCupRecord | undefined
  if (!record) throw new Error('Cup not found')
  if (record.doseMg !== null && (record.doseMg !== doseMg || record.doseSource !== doseSource)) {
    await completed
    throw new Error('Confirmed dose is immutable')
  }
  cups.put({ ...record, doseMg, doseSource })
  await completed
}

export async function readLedger(db: IDBDatabase, bagId: string): Promise<LedgerRecord | undefined> {
  const tx = db.transaction('ledgers', 'readonly')
  const completed = transactionDone(tx)
  const ledger = await requestResult(tx.objectStore('ledgers').get(bagId)) as LedgerRecord | undefined
  await completed
  return ledger
}

export async function readIntent(db: IDBDatabase, operationId: string): Promise<PendingIntent | undefined> {
  const tx = db.transaction('intents', 'readonly')
  const completed = transactionDone(tx)
  const intent = await requestResult(tx.objectStore('intents').get(operationId)) as PendingIntent | undefined
  await completed
  return intent
}

export async function listCups(db: IDBDatabase, cupId: string): Promise<ConfirmedCupRecord[]> {
  const tx = db.transaction('cups', 'readonly')
  const completed = transactionDone(tx)
  const cups = await requestResult(tx.objectStore('cups').index('cupId').getAll(cupId)) as ConfirmedCupRecord[]
  await completed
  return cups
}

/**
 * One IndexedDB transaction reads the confirmed cup and updates intent+ledger.
 * The cup write itself is a separate transaction: no cross-key atomicity.
 */
export async function recoverIntent(
  db: IDBDatabase, operationId: string, options: { historyAvailable?: boolean; abortBeforeCommit?: boolean } = {},
): Promise<RecoveryOutcome> {
  const tx = db.transaction(['cups', 'intents', 'ledgers'], 'readwrite')
  const completed = transactionDone(tx)
  const intents = tx.objectStore('intents')
  const ledgers = tx.objectStore('ledgers')
  const cups = tx.objectStore('cups')
  const intent = await requestResult(intents.get(operationId)) as PendingIntent | undefined
  if (!intent) {
    await completed
    return { status: 'cancelled', deducted: false, reason: 'intent-missing', remainingMg: null }
  }
  const ledger = await requestResult(ledgers.get(intent.bagId)) as LedgerRecord | undefined
  if (intent.status !== 'pending') {
    await completed
    return { status: intent.status, deducted: false, reason: intent.reason, remainingMg: ledger?.remainingMg ?? null }
  }
  if (!ledger || options.historyAvailable === false) {
    intent.reason = 'history-unavailable'
    intents.put(intent)
    await completed
    return { status: 'pending', deducted: false, reason: 'history-unavailable', remainingMg: null }
  }
  const entry = ledger.entries.find(item => item.operationId === operationId && item.status !== 'conflict')
  const finish = async (status: IntentStatus, reason?: string, deducted = false): Promise<RecoveryOutcome> => {
    intent.status = status
    intent.reason = reason
    if (entry) { entry.status = status; entry.reason = reason }
    intents.put(intent)
    ledgers.put(ledger)
    if (options.abortBeforeCommit) tx.abort()
    await completed
    return { status, deducted, reason, remainingMg: ledger.remainingMg }
  }
  const originalRemaining = ledger.remainingMg
  const append = (event: BagEvent) => {
    const events = [...ledger.events, event]
    const balance = replayBagInventory({ bagId: ledger.bagId, beanId: ledger.bagId, initialMg: ledger.initialMg }, events)
    ledger.events = events
    ledger.remainingMg = balance.remainingMg
  }
  if (intent.kind === 'saved-cup') {
    if (!intent.anchor) return finish('conflict', 'missing-anchor')
    const byId = await requestResult(cups.index('cupId').getAll(intent.anchor.cupId)) as ConfirmedCupRecord[]
    if (byId.length > 1) return finish('conflict', 'same-id-multiple-anchors')
    const cup = byId.find(item => item.key === cupAnchorKey(intent.anchor!))
    if (!cup) return byId.length ? finish('conflict', 'anchor-mismatch') : finish('pending', 'cup-missing')
    if (cup.bagId !== intent.bagId) return finish('conflict', 'bag-mismatch')
    if (cup.doseMg !== null && intent.doseMg != null && cup.doseMg !== intent.doseMg) return finish('conflict', 'dose-mismatch')
    const anchorKey = cupAnchorKey(cup.anchor)
    // Existing prototype databases may hold pre-anchor event IDs. Preserve
    // their committed history locally rather than appending another movement.
    const legacyEventId = 'cup:' + JSON.stringify(operationId)
    const anchorEventId = savedCupEventId(cup.anchor)
    const legacyEvent = ledger.events.find(event => event.id === legacyEventId)
    if (legacyEvent && ledger.events.some(event => event.id === anchorEventId)) return finish('conflict', 'event-id-conflict')
    const eventId = legacyEvent ? legacyEventId : anchorEventId
    const previous = ledger.events.find(event => event.id === eventId)
    if (previous && previous.kind !== 'saved-cup') return finish('conflict', 'event-id-conflict')
    if (!previous) {
      // If the measured stock changed after this intent began, the ordering of
      // physical consumption relative to weighing is unknown. Refuse inference.
      const reconcileCount = ledger.events.filter(event => event.kind === 'reconcile').length
      if (intent.reconcileCount !== reconcileCount || cup.confirmedReconcileCount !== reconcileCount)
        return finish('conflict', 'reconcile-order-unknown')
      append({ id: eventId, kind: 'saved-cup', portionId: null, doseMg: cup.doseMg })
    } else if (previous.kind === 'saved-cup' && previous.doseMg === null && cup.doseMg !== null) {
      append({ id: 'correction:' + JSON.stringify(operationId), kind: 'correct-cup', cupId: eventId, expectedDoseMg: null, doseMg: cup.doseMg, reason: 'confirmed dose' })
    }
    if (!entry) ledger.entries.push({ operationId, kind: 'saved-cup', status: cup.doseMg === null ? 'pending' : 'committed', anchorKey, doseMg: cup.doseMg })
    else entry.doseMg = cup.doseMg
    if (cup.doseMg === null) return finish('pending', 'unknown-dose')
    return finish('committed', undefined, ledger.remainingMg !== originalRemaining)
  }
  const expected = intent.expectedRemainingMg ?? null
  if (ledger.remainingMg !== expected || ledger.events.length !== intent.observedRevision) return finish('conflict', 'stale-reconcile')
  append({ id: 'reconcile:' + JSON.stringify(operationId), kind: 'reconcile', portionId: null, expectedRemainingMg: expected, measuredMg: intent.measuredMg!, reason: 'weighed stock' })
  return finish('committed')

}

export interface SaveResult extends RecoveryOutcome { operationId: string }

/** Test-only fault injection around the separate commits. */
export async function saveCupWithFault(db: IDBDatabase, input: SaveCupInput, fault?: FaultPoint): Promise<SaveResult> {
  const fail = (point: FaultPoint) => { if (fault === point) throw new Error('injected:' + point) }
  try {
    fail('before-ledger')
    const begin = await beginSavedCup(db, input)
    if (begin.status === 'conflict') return { status: 'conflict', deducted: false, reason: begin.reason, remainingMg: (await readLedger(db, input.bagId))?.remainingMg ?? null, operationId: input.operationId }
    fail('after-ledger'); fail('before-cup')
    await putConfirmedCup(db, confirmedCup({
      bagId: input.bagId, anchor: input.anchor, doseMg: input.doseMg, doseSource: input.doseSource,
    }))
    fail('after-cup'); fail('before-recover')
    const outcome = await recoverIntent(db, input.operationId)
    fail('after-recover')
    return { ...outcome, operationId: input.operationId }
  } catch (error) {
    const ledger = await readLedger(db, input.bagId)
    return {
      status: 'pending', deducted: false,
      reason: error instanceof Error ? error.message : String(error),
      remainingMg: ledger?.remainingMg ?? null, operationId: input.operationId,
    }
  }
}
