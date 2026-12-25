/**
 * Synthetic IndexedDB orchestration for the #454 bag-lab pilot.
 * Uses the exact ordered reducer from src/beans/bagInventory.ts and the exact
 * anchor/operation IDs from experiments/bag-recovery/bagRecovery.ts.
 * It never touches BrewMate AppData, BrewLog, sync/backup or the product app.
 */
import { replayBagInventory, type BagEvent, type BagInventory } from '../../src/beans/bagInventory'
import {
  cupAnchorKey,
  isValidCupAnchor,
  savedCupEventId,
  savedCupOperationId,
  type CupAnchor,
  type DoseSource,
  type FaultPoint,
} from '../bag-recovery/bagRecovery'
import {
  BAG_ID,
  BEAN_ID,
  buildBagCopy,
  deriveCupViews,
  deriveView,
  mergeBagCopy,
  readBagCopy,
  stableStringify,
  type BagCopy,
  type LabCup,
  type LabLedger,
  type LabOperation,
  type LabSnapshot,
  type OperationStatus,
} from './labPure'

export const LAB_ORIGIN = 'http://127.0.0.1:43150'
export const LAB_DB_NAME = 'bm454-pilot-lab-v1'

const STORES = ['ledgers', 'cups', 'operations'] as const
type StoreName = (typeof STORES)[number]

export interface MutateResult {
  status: 'committed' | 'conflict'
  reason?: string
  message?: string
  remainingMg?: number | null
  operationId?: string
  added?: number
  idempotent?: boolean
}

export interface CupOutcome {
  status: OperationStatus
  deducted: boolean
  reason?: string
  remainingMg: number | null
  operationId: string
  anchor?: CupAnchor
  cupKey?: string
  message?: string
}

export interface CupLost {
  status: 'response-lost'
  boundary: FaultPoint
  operationId: string
  anchor: CupAnchor
  cupKey: string
}

export type CupResult = CupOutcome | CupLost

export interface SaveCupRequest {
  bagId: string
  anchor?: CupAnchor
  cupId?: string
  createdAt?: number
  startedAt?: number
  portionId: string | null
  doseMg: number | null
  doseSource: DoseSource
  fault?: FaultPoint | null
}

export interface CopyExportResult {
  status: 'ok' | 'blocked'
  reason?: string
  copy?: BagCopy
  json?: string
  message?: string
}

export interface CopyImportResult {
  status: 'imported' | 'noop' | 'refused'
  reason?: string
  message?: string
  preserveSource?: boolean
  addedEvents?: number
  addedCups?: number
  remainingMg?: number | null
}

export function guard(): void {
  if (typeof location === 'undefined' || location.origin !== LAB_ORIGIN) {
    throw new Error('UNSAFE_SYNTHETIC_ORIGIN')
  }
  const controller = globalThis.navigator?.serviceWorker?.controller
  if (controller && !controller.scriptURL.startsWith(LAB_ORIGIN + '/sw.mjs')) {
    throw new Error('UNSAFE_SERVICE_WORKER')
  }
}

const isSafeInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value)

const isText = (value: unknown, max = 300): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max

function randomId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IDB_REQUEST_FAILED'))
  })
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error ?? new Error('IDB_TRANSACTION_ABORTED'))
    tx.onerror = () => reject(tx.error ?? new Error('IDB_TRANSACTION_FAILED'))
  })
}

async function runTx<T>(
  db: IDBDatabase,
  stores: readonly StoreName[],
  mode: IDBTransactionMode,
  run: (tx: IDBTransaction) => Promise<T>,
): Promise<T> {
  const tx = db.transaction([...stores], mode)
  const completed = txDone(tx)
  try {
    const result = await run(tx)
    await completed
    return result
  } catch (error) {
    try { tx.abort() } catch { /* already completed or aborting */ }
    try { await completed } catch { /* expected abort */ }
    throw error
  }
}

function openingOf(ledger: LabLedger) {
  return { bagId: ledger.bagId, beanId: ledger.beanId, initialMg: ledger.initialMg }
}

function replayLedger(ledger: LabLedger): BagInventory {
  return replayBagInventory(openingOf(ledger), ledger.events)
}

function remainingOf(ledger: LabLedger | undefined): number | null {
  if (!ledger) return null
  try { return replayLedger(ledger).remainingMg } catch { return null }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function openLabDb(): Promise<IDBDatabase> {
  guard()
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(LAB_DB_NAME, 1)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains('ledgers')) db.createObjectStore('ledgers', { keyPath: 'bagId' })
      if (!db.objectStoreNames.contains('cups')) db.createObjectStore('cups', { keyPath: 'key' })
      if (!db.objectStoreNames.contains('operations')) db.createObjectStore('operations', { keyPath: 'operationId' })
    }
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => db.close()
      resolve(db)
    }
    request.onerror = () => reject(request.error ?? new Error('IDB_OPEN_FAILED'))
  })
}

export function deleteLabDb(): Promise<void> {
  guard()
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(LAB_DB_NAME)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error ?? new Error('IDB_DELETE_FAILED'))
    request.onblocked = () => reject(new Error('IDB_DELETE_BLOCKED'))
  })
}

export async function withLabDb<T>(run: (db: IDBDatabase) => Promise<T>): Promise<T> {
  const db = await openLabDb()
  try { return await run(db) } finally { db.close() }
}

export async function readSnapshot(db: IDBDatabase): Promise<LabSnapshot> {
  return runTx(db, STORES, 'readonly', async tx => {
    const ledgers = await requestResult(tx.objectStore('ledgers').getAll()) as LabLedger[]
    const cups = await requestResult(tx.objectStore('cups').getAll()) as LabCup[]
    const operations = await requestResult(tx.objectStore('operations').getAll()) as LabOperation[]
    return { ledgers, cups, operations }
  })
}

export async function readView(db: IDBDatabase, bagId = BAG_ID) {
  return deriveView(await readSnapshot(db), bagId)
}

export async function seedBag(
  db: IDBDatabase, bagId: string, initialMg: number | null,
): Promise<{ status: 'seeded' | 'exists'; remainingMg: number | null }> {
  if (!isText(bagId, 160)) throw new Error('Invalid bag ID')
  if (initialMg !== null && (!isSafeInt(initialMg) || initialMg < 0)) throw new Error('Invalid opening mass')
  return runTx(db, ['ledgers'], 'readwrite', async tx => {
    const store = tx.objectStore('ledgers')
    const existing = await requestResult(store.get(bagId)) as LabLedger | undefined
    if (existing) return { status: 'exists' as const, remainingMg: replayLedger(existing).remainingMg }
    const ledger: LabLedger = {
      bagId,
      beanId: bagId === BAG_ID ? BEAN_ID : bagId,
      initialMg,
      events: [],
    }
    const remainingMg = replayLedger(ledger).remainingMg
    store.put(ledger)
    return { status: 'seeded' as const, remainingMg }
  })
}

function maxPortionIndex(events: readonly BagEvent[]): number {
  let max = 0
  for (const event of events) {
    if (event.kind !== 'freeze') continue
    const match = /^p(\d+)$/.exec(event.portionId)
    if (match) max = Math.max(max, Number(match[1]))
  }
  return max
}

export async function freezePortions(db: IDBDatabase, input: {
  bagId: string
  count: number
  massMg: number
  atMs?: number
  operationId?: string
}): Promise<MutateResult> {
  const bagId = input.bagId
  if (!isText(bagId, 160)) throw new Error('Explicit bag ID is required')
  if (!isSafeInt(input.count) || input.count < 1 || input.count > 20) throw new Error('Invalid portion count')
  if (!isSafeInt(input.massMg) || input.massMg <= 0) throw new Error('Invalid portion mass')
  if (input.atMs !== undefined && (!isSafeInt(input.atMs) || input.atMs <= 0)) throw new Error('Invalid freeze time')
  const now = Date.now()
  return runTx(db, ['ledgers', 'operations'], 'readwrite', async tx => {
    const ledgers = tx.objectStore('ledgers')
    const operations = tx.objectStore('operations')
    const ledger = await requestResult(ledgers.get(bagId)) as LabLedger | undefined
    if (!ledger) return { status: 'conflict', reason: 'bag-missing', message: 'Сначала создайте пачку', remainingMg: null }

    if (input.operationId) {
      const prior = await requestResult(operations.get(input.operationId)) as LabOperation | undefined
      if (prior) {
        const same = prior.bagId === bagId && prior.kind === 'freeze' && prior.batchCount === input.count &&
          prior.batchMassMg === input.massMg && prior.atMs === (input.atMs ?? prior.atMs)
        if (!same) return { status: 'conflict', reason: 'operation-mismatch', message: 'Операция уже существует с другими данными', remainingMg: remainingOf(ledger) }
        if (prior.status === 'committed') {
          return { status: 'committed', operationId: prior.operationId, remainingMg: prior.resultRemainingMg ?? remainingOf(ledger), idempotent: true, added: 0 }
        }
        return { status: 'conflict', reason: prior.reason ?? 'operation-conflict', remainingMg: remainingOf(ledger) }
      }
    }

    const atMs = input.atMs ?? now
    const start = maxPortionIndex(ledger.events) + 1
    const nextEvents: BagEvent[] = []
    for (let index = 0; index < input.count; index += 1) {
      const portionId = `p${start + index}`
      nextEvents.push({ id: `freeze:${portionId}`, kind: 'freeze', portionId, massMg: input.massMg, atMs })
    }
    const candidate: LabLedger = { ...ledger, events: [...ledger.events, ...nextEvents] }
    let inventory: BagInventory
    try {
      inventory = replayLedger(candidate)
    } catch (error) {
      return { status: 'conflict', reason: 'replay-rejected', message: errorMessage(error), remainingMg: remainingOf(ledger) }
    }
    const operationId = input.operationId ?? `freeze:${bagId}:${nextEvents.map(event =>
      event.kind === 'freeze' ? event.portionId : '').join(',')}`
    const prior = await requestResult(operations.get(operationId)) as LabOperation | undefined
    if (prior) {
      if (prior.bagId === bagId && prior.kind === 'freeze' && prior.status === 'committed' && prior.batchCount === input.count && prior.batchMassMg === input.massMg) {
        return { status: 'committed', operationId, remainingMg: prior.resultRemainingMg ?? inventory.remainingMg, idempotent: true, added: 0 }
      }
      return { status: 'conflict', reason: 'operation-mismatch', message: 'Операция уже существует с другими данными', remainingMg: remainingOf(ledger) }
    }
    const payload = stableStringify({ count: input.count, massMg: input.massMg, atMs })
    const operation: LabOperation = {
      operationId, kind: 'freeze', bagId, status: 'committed', createdAt: now, payload,
      batchCount: input.count, batchMassMg: input.massMg, atMs,
      portionId: nextEvents[0]?.kind === 'freeze' ? nextEvents[0].portionId : null,
      resultRemainingMg: inventory.remainingMg,
    }
    ledgers.put(candidate)
    operations.put(operation)
    return { status: 'committed', operationId, remainingMg: inventory.remainingMg, added: nextEvents.length }
  })
}

export async function adjustStock(db: IDBDatabase, input: {
  bagId: string
  portionId: string | null
  deltaMg: number
  reason: string
  operationId?: string
}): Promise<MutateResult> {
  const bagId = input.bagId
  if (!isText(bagId, 160)) throw new Error('Explicit bag ID is required')
  if (!isSafeInt(input.deltaMg) || input.deltaMg === 0) throw new Error('Invalid mass adjustment')
  if (!isText(input.reason)) throw new Error('Adjustment reason is required')
  if (input.portionId !== null && !isText(input.portionId, 160)) throw new Error('Invalid portion ID')
  const operationId = input.operationId ?? `adjust:${randomId()}`
  const payload = stableStringify({ portionId: input.portionId, deltaMg: input.deltaMg, reason: input.reason })
  const now = Date.now()
  return runTx(db, ['ledgers', 'operations'], 'readwrite', async tx => {
    const ledgers = tx.objectStore('ledgers')
    const operations = tx.objectStore('operations')
    const existing = await requestResult(operations.get(operationId)) as LabOperation | undefined
    if (existing) {
      if (existing.bagId !== bagId || existing.kind !== 'adjust' || existing.payload !== payload) {
        return { status: 'conflict', reason: 'operation-mismatch', message: 'Операция уже существует с другими данными' }
      }
      return { status: 'committed', operationId, remainingMg: existing.resultRemainingMg ?? null, idempotent: true }
    }
    const ledger = await requestResult(ledgers.get(bagId)) as LabLedger | undefined
    if (!ledger) return { status: 'conflict', reason: 'bag-missing', message: 'Пачка не найдена', remainingMg: null }
    const candidate: LabLedger = {
      ...ledger,
      events: [...ledger.events, {
        id: `adjust:${operationId}`, kind: 'adjust', portionId: input.portionId,
        deltaMg: input.deltaMg, reason: input.reason,
      }],
    }
    let inventory: BagInventory
    try { inventory = replayLedger(candidate) } catch (error) {
      return { status: 'conflict', reason: 'replay-rejected', message: errorMessage(error), remainingMg: remainingOf(ledger) }
    }
    const operation: LabOperation = {
      operationId, kind: 'adjust', bagId, status: 'committed', createdAt: now, payload,
      portionId: input.portionId, deltaMg: input.deltaMg, resultRemainingMg: inventory.remainingMg,
    }
    ledgers.put(candidate)
    operations.put(operation)
    return { status: 'committed', operationId, remainingMg: inventory.remainingMg }
  })
}

export async function reconcileStock(db: IDBDatabase, input: {
  bagId: string
  portionId: string | null
  measuredMg: number
  reason: string
  expectedRemainingMg?: number | null
  expectedRevision?: number
  operationId?: string
}): Promise<MutateResult> {
  const bagId = input.bagId
  if (!isText(bagId, 160)) throw new Error('Explicit bag ID is required')
  if (!isSafeInt(input.measuredMg) || input.measuredMg < 0) throw new Error('Invalid measured mass')
  if (!isText(input.reason)) throw new Error('Reconciliation reason is required')
  if (input.portionId !== null && !isText(input.portionId, 160)) throw new Error('Invalid portion ID')
  if (input.expectedRevision !== undefined && (!isSafeInt(input.expectedRevision) || input.expectedRevision < 0)) {
    throw new Error('Invalid expected revision')
  }
  const hasExpected = Object.prototype.hasOwnProperty.call(input, 'expectedRemainingMg')
  const operationId = input.operationId ?? `reconcile:${randomId()}`
  const payload = stableStringify({ portionId: input.portionId, measuredMg: input.measuredMg, reason: input.reason })
  const now = Date.now()
  return runTx(db, ['ledgers', 'operations'], 'readwrite', async tx => {
    const ledgers = tx.objectStore('ledgers')
    const operations = tx.objectStore('operations')
    const existing = await requestResult(operations.get(operationId)) as LabOperation | undefined
    if (existing) {
      if (existing.bagId !== bagId || existing.kind !== 'reconcile' || existing.payload !== payload ||
          (hasExpected && existing.expectedRemainingMg !== input.expectedRemainingMg) ||
          (input.expectedRevision !== undefined && existing.expectedRevision !== input.expectedRevision)) {
        return { status: 'conflict', reason: 'operation-mismatch', message: 'Операция уже существует с другими данными' }
      }
      if (existing.status === 'committed') {
        return { status: 'committed', operationId, remainingMg: existing.resultRemainingMg ?? null, idempotent: true }
      }
      return { status: 'conflict', reason: existing.reason ?? 'operation-conflict', message: existing.reason }
    }
    const ledger = await requestResult(ledgers.get(bagId)) as LabLedger | undefined
    if (!ledger) return { status: 'conflict', reason: 'bag-missing', message: 'Пачка не найдена', remainingMg: null }
    let inventory: BagInventory
    try { inventory = replayLedger(ledger) } catch (error) {
      return { status: 'conflict', reason: 'invalid-local', message: errorMessage(error), remainingMg: null }
    }
    let current: number | null | undefined
    if (input.portionId === null) current = inventory.freeMg
    else {
      const portion = inventory.portions.find(row => row.id === input.portionId)
      current = portion ? portion.remainingMg : undefined
    }
    if (current === undefined) {
      return { status: 'conflict', reason: 'portion-missing', message: 'Порция не найдена', remainingMg: inventory.remainingMg }
    }
    if (hasExpected && input.expectedRemainingMg !== current) {
      return { status: 'conflict', reason: 'stale-reconcile', message: 'Остаток уже изменился — обновите и повторите сверку', remainingMg: inventory.remainingMg }
    }
    if (input.expectedRevision !== undefined && input.expectedRevision !== ledger.events.length) {
      return { status: 'conflict', reason: 'stale-reconcile', message: 'Журнал уже изменился — обновите и повторите сверку', remainingMg: inventory.remainingMg }
    }
    const candidate: LabLedger = {
      ...ledger,
      events: [...ledger.events, {
        id: `reconcile:${operationId}`, kind: 'reconcile', portionId: input.portionId,
        expectedRemainingMg: current, measuredMg: input.measuredMg, reason: input.reason,
      }],
    }
    let nextInventory: BagInventory
    try { nextInventory = replayLedger(candidate) } catch (error) {
      return { status: 'conflict', reason: 'reconcile-rejected', message: errorMessage(error), remainingMg: inventory.remainingMg }
    }
    const operation: LabOperation = {
      operationId, kind: 'reconcile', bagId, status: 'committed', createdAt: now, payload,
      portionId: input.portionId, measuredMg: input.measuredMg, expectedRemainingMg: current,
      expectedRevision: ledger.events.length, resultRemainingMg: nextInventory.remainingMg,
    }
    ledgers.put(candidate)
    operations.put(operation)
    return { status: 'committed', operationId, remainingMg: nextInventory.remainingMg }
  })
}

function buildAnchor(input: SaveCupRequest, now: number): CupAnchor {
  if (input.anchor) {
    if (!isValidCupAnchor(input.anchor)) throw new Error('Invalid cup anchor')
    return { ...input.anchor }
  }
  const cupId = input.cupId ?? `cup-${randomId().slice(0, 8)}`
  if (typeof cupId !== 'string' || cupId.trim().length === 0 || cupId.length > 160) {
    throw new Error('Invalid cup ID')
  }
  const createdAt = input.createdAt ?? now
  const startedAt = input.startedAt ?? createdAt
  const anchor = { cupId, createdAt, startedAt }
  if (!isValidCupAnchor(anchor)) throw new Error('Invalid cup anchor')
  return anchor
}

function assertCupDose(doseMg: number | null, doseSource: DoseSource): void {
  if (doseSource !== 'actual-dry-dose' && doseSource !== 'user-confirmed' && doseSource !== 'unknown') {
    throw new Error('Invalid dose source')
  }
  if (doseMg === null && doseSource !== 'unknown') throw new Error('Unknown dose must have unknown source')
  if (doseMg !== null) {
    if (!isSafeInt(doseMg) || doseMg <= 0) throw new Error('Invalid dose mass')
    if (doseSource === 'unknown') throw new Error('Known dose needs a confirmed source')
  }
}

const cupPayload = (
  bagId: string, anchor: CupAnchor, portionId: string | null, doseMg: number | null, doseSource: DoseSource,
): string => stableStringify({ bagId, anchor, portionId, doseMg, doseSource })

interface BeginInternal {
  status: OperationStatus
  reason?: string
  remainingMg: number | null
  duplicate?: boolean
}

async function beginCup(db: IDBDatabase, input: {
  bagId: string
  anchor: CupAnchor
  operationId: string
  portionId: string | null
  doseMg: number | null
  doseSource: DoseSource
  payload: string
}, now: number): Promise<BeginInternal> {
  const { bagId, anchor, operationId, portionId, doseMg, doseSource, payload } = input
  const anchorKey = cupAnchorKey(anchor)
  const cupKey = anchorKey
  return runTx(db, ['ledgers', 'cups', 'operations'], 'readwrite', async tx => {
    const ledgers = tx.objectStore('ledgers')
    const cups = tx.objectStore('cups')
    const operations = tx.objectStore('operations')
    const ledger = await requestResult(ledgers.get(bagId)) as LabLedger | undefined
    if (!ledger) return { status: 'conflict' as const, reason: 'bag-missing', remainingMg: null }

    const existing = await requestResult(operations.get(operationId)) as LabOperation | undefined
    if (existing) {
      if (existing.kind !== 'saved-cup' || existing.payload !== payload) {
        return { status: 'conflict' as const, reason: 'payload-mismatch', remainingMg: remainingOf(ledger) }
      }
      return { status: existing.status, reason: existing.reason, remainingMg: remainingOf(ledger), duplicate: true }
    }

    const allLedgers = await requestResult(ledgers.getAll()) as LabLedger[]
    if (allLedgers.some(row => row.bagId !== bagId && row.events.some(event => event.kind === 'saved-cup' && event.id === savedCupEventId(anchor)))) {
      return { status: 'conflict' as const, reason: 'duplicate-cup-anchor', remainingMg: remainingOf(ledger) }
    }
    const allOperations = await requestResult(operations.getAll()) as LabOperation[]
    if (allOperations.some(op => op.kind === 'saved-cup' && op.operationId !== operationId &&
      op.anchor && cupAnchorKey(op.anchor) === anchorKey)) {
      return { status: 'conflict' as const, reason: 'duplicate-cup-anchor', remainingMg: remainingOf(ledger) }
    }

    const allCups = await requestResult(cups.getAll()) as LabCup[]
    if (allCups.some(cup => cup.anchor.cupId === anchor.cupId && cup.key !== cupKey)) {
      return { status: 'conflict' as const, reason: 'cup-identity-collision', remainingMg: remainingOf(ledger) }
    }

    let inventory: BagInventory
    try { inventory = replayLedger(ledger) } catch {
      return { status: 'conflict' as const, reason: 'invalid-local', remainingMg: null }
    }
    if (portionId !== null) {
      const portion = inventory.portions.find(row => row.id === portionId)
      if (!portion) return { status: 'conflict' as const, reason: 'portion-missing', remainingMg: inventory.remainingMg }
      if (portion.thawedAtMs !== null) return { status: 'conflict' as const, reason: 'portion-thawed', remainingMg: inventory.remainingMg }
    }

    const existingEvent = ledger.events.find(event => event.id === savedCupEventId(anchor))
    if (existingEvent) {
      if (existingEvent.kind !== 'saved-cup') {
        return { status: 'conflict' as const, reason: 'event-id-conflict', remainingMg: inventory.remainingMg }
      }
      if (existingEvent.portionId !== portionId) {
        return { status: 'conflict' as const, reason: 'existing-event-mismatch', remainingMg: inventory.remainingMg }
      }
      if (existingEvent.doseMg !== null && (doseMg === null || existingEvent.doseMg !== doseMg)) {
        return { status: 'conflict' as const, reason: 'existing-event-mismatch', remainingMg: inventory.remainingMg }
      }
    }

    const operation: LabOperation = {
      operationId, kind: 'saved-cup', bagId, status: 'pending', createdAt: now, payload,
      anchor, portionId, doseMg, doseSource,
      reconcileCount: ledger.events.filter(event => event.kind === 'reconcile').length,
    }
    operations.put(operation)
    return { status: 'pending' as const, remainingMg: inventory.remainingMg }
  })
}

interface WriteInternal {
  ready: boolean
  status: OperationStatus
  reason?: string
  message?: string
  remainingMg: number | null
}

async function writeCupRecord(db: IDBDatabase, operationId: string, now: number): Promise<WriteInternal> {
  return runTx(db, ['ledgers', 'cups', 'operations'], 'readwrite', async tx => {
    const ledgers = tx.objectStore('ledgers')
    const cups = tx.objectStore('cups')
    const operations = tx.objectStore('operations')
    const operation = await requestResult(operations.get(operationId)) as LabOperation | undefined
    if (!operation) {
      return { ready: false, status: 'conflict' as const, reason: 'intent-missing', remainingMg: null }
    }
    const ledger = await requestResult(ledgers.get(operation.bagId)) as LabLedger | undefined
    if (!ledger) {
      return { ready: false, status: 'conflict' as const, reason: 'history-unavailable', remainingMg: null }
    }
    if (operation.kind !== 'saved-cup') {
      return { ready: false, status: 'conflict' as const, reason: 'wrong-intent-kind', remainingMg: remainingOf(ledger) }
    }
    if (operation.status !== 'pending') {
      return {
        ready: operation.status === 'committed',
        status: operation.status, reason: operation.reason, remainingMg: remainingOf(ledger),
      }
    }
    if (!operation.anchor) {
      operation.status = 'conflict'
      operation.reason = 'missing-anchor'
      operations.put(operation)
      return { ready: false, status: 'conflict' as const, reason: 'missing-anchor', remainingMg: remainingOf(ledger) }
    }
    const currentReconcileCount = ledger.events.filter(event => event.kind === 'reconcile').length
    if (operation.reconcileCount !== undefined && operation.reconcileCount !== currentReconcileCount) {
      operation.status = 'conflict'
      operation.reason = 'reconcile-order-unknown'
      operations.put(operation)
      return {
        ready: false, status: 'conflict' as const, reason: 'reconcile-order-unknown',
        message: 'Сверка остатка прошла до записи чашки — запись и движение не проведены',
        remainingMg: remainingOf(ledger),
      }
    }
    const anchor = operation.anchor
    const cupKey = cupAnchorKey(anchor)
    const portionId = operation.portionId ?? null
    const existing = await requestResult(cups.get(cupKey)) as LabCup | undefined
    if (existing) {
      const identityMatches = existing.bagId === operation.bagId && existing.portionId === portionId
      const doseCompatible = operation.doseMg === null
        ? existing.doseSource !== 'unknown' || existing.doseMg === null
        : existing.doseMg !== null && existing.doseMg === operation.doseMg &&
          existing.doseSource === operation.doseSource
      if (!identityMatches || !doseCompatible) {
        operation.status = 'conflict'
        operation.reason = 'cup-payload-mismatch'
        operations.put(operation)
        return { ready: false, status: 'conflict' as const, reason: 'cup-payload-mismatch', remainingMg: remainingOf(ledger) }
      }
      return { ready: true, status: 'pending' as const, remainingMg: remainingOf(ledger) }
    }

    const allCups = await requestResult(cups.getAll()) as LabCup[]
    if (allCups.some(cup => cup.anchor.cupId === anchor.cupId && cup.key !== cupKey)) {
      operation.status = 'conflict'
      operation.reason = 'same-id-multiple-anchors'
      operations.put(operation)
      return { ready: false, status: 'conflict' as const, reason: 'same-id-multiple-anchors', remainingMg: remainingOf(ledger) }
    }

    const eventId = savedCupEventId(anchor)
    const existingEvent = ledger.events.find(event => event.id === eventId)
    if (existingEvent) {
      if (existingEvent.kind !== 'saved-cup') {
        operation.status = 'conflict'
        operation.reason = 'event-id-conflict'
        operations.put(operation)
        return { ready: false, status: 'conflict' as const, reason: 'event-id-conflict', remainingMg: remainingOf(ledger) }
      }
      if (existingEvent.portionId !== portionId ||
        (existingEvent.doseMg !== null && (operation.doseMg === null || existingEvent.doseMg !== operation.doseMg))) {
        operation.status = 'conflict'
        operation.reason = 'existing-event-mismatch'
        operations.put(operation)
        return { ready: false, status: 'conflict' as const, reason: 'existing-event-mismatch', remainingMg: remainingOf(ledger) }
      }
    }

    const record: LabCup = {
      key: cupKey,
      anchor,
      bagId: operation.bagId,
      portionId,
      doseMg: operation.doseMg ?? null,
      doseSource: operation.doseSource ?? 'unknown',
      savedAt: now,
      confirmedReconcileCount: ledger.events.filter(event => event.kind === 'reconcile').length,
    }
    cups.put(record)
    return { ready: true, status: 'pending' as const, remainingMg: remainingOf(ledger) }
  })
}

async function recoverCupOperation(db: IDBDatabase, operationId: string): Promise<CupOutcome> {
  return runTx(db, ['ledgers', 'cups', 'operations'], 'readwrite', async tx => {
    const ledgers = tx.objectStore('ledgers')
    const cups = tx.objectStore('cups')
    const operations = tx.objectStore('operations')
    const operation = await requestResult(operations.get(operationId)) as LabOperation | undefined
    if (!operation) {
      return { status: 'cancelled', deducted: false, reason: 'intent-missing', remainingMg: null, operationId }
    }
    const ledger = await requestResult(ledgers.get(operation.bagId)) as LabLedger | undefined
    if (!ledger) {
      if (operation.status === 'pending') {
        operation.reason = 'history-unavailable'
        operations.put(operation)
      }
      return {
        status: operation.status === 'pending' ? 'pending' : operation.status,
        deducted: false, reason: operation.reason ?? 'history-unavailable', remainingMg: null, operationId,
      }
    }
    if (operation.kind !== 'saved-cup') {
      return { status: 'conflict', deducted: false, reason: 'wrong-intent-kind', remainingMg: remainingOf(ledger), operationId }
    }
    if (operation.status !== 'pending') {
      return {
        status: operation.status, deducted: false, reason: operation.reason,
        remainingMg: remainingOf(ledger), operationId,
      }
    }
    const finishConflict = (reason: string, message?: string) => {
      operation.status = 'conflict'
      operation.reason = reason
      operations.put(operation)
      return {
        status: 'conflict' as const, deducted: false, reason, message,
        remainingMg: remainingOf(ledger), operationId,
      }
    }
    if (!operation.anchor) return finishConflict('missing-anchor')
    const cup = await requestResult(cups.get(cupAnchorKey(operation.anchor))) as LabCup | undefined
    if (!cup) {
      operation.reason = 'cup-missing'
      operations.put(operation)
      return { status: 'pending', deducted: false, reason: 'cup-missing', remainingMg: remainingOf(ledger), operationId }
    }
    if (cup.bagId !== operation.bagId) return finishConflict('bag-mismatch')

    let currentInventory: BagInventory
    try { currentInventory = replayLedger(ledger) } catch (error) {
      return finishConflict('invalid-local', errorMessage(error))
    }
    const originalRemaining = currentInventory.remainingMg
    const eventId = savedCupEventId(cup.anchor)
    const existingEvent = ledger.events.find(event => event.id === eventId)
    let events = [...ledger.events]
    let changed = false

    if (!existingEvent) {
      const reconcileCount = events.filter(event => event.kind === 'reconcile').length
      if (operation.reconcileCount !== reconcileCount || cup.confirmedReconcileCount !== reconcileCount) {
        return finishConflict('reconcile-order-unknown', 'Сверка остатка прошла до проведения чашки — движение не проведено')
      }
      if (cup.doseMg !== null && operation.doseMg !== null && cup.doseMg !== operation.doseMg) {
        return finishConflict('cup-payload-mismatch')
      }
      const candidate = [...events, {
        id: eventId, kind: 'saved-cup', portionId: cup.portionId ?? null, doseMg: cup.doseMg,
      } as BagEvent]
      try { replayLedger({ ...ledger, events: candidate }) } catch (error) {
        return finishConflict('replay-rejected', errorMessage(error))
      }
      events = candidate
      changed = true
    } else {
      if (existingEvent.kind !== 'saved-cup') return finishConflict('event-id-conflict')
      if (existingEvent.portionId !== (cup.portionId ?? null)) return finishConflict('cup-payload-mismatch')
      if (existingEvent.doseMg !== null) {
        if (cup.doseMg === null || existingEvent.doseMg !== cup.doseMg) return finishConflict('cup-payload-mismatch')
      } else if (cup.doseMg !== null) {
        const correctionId = `correction:${operation.operationId}`
        const existingCorrection = events.find(event => event.id === correctionId)
        if (existingCorrection) {
          if (existingCorrection.kind !== 'correct-cup' || existingCorrection.cupId !== eventId ||
            existingCorrection.expectedDoseMg !== null || existingCorrection.doseMg !== cup.doseMg ||
            existingCorrection.reason !== 'confirmed dose') return finishConflict('event-id-conflict')
        } else {
          const candidate = [...events, {
            id: correctionId, kind: 'correct-cup', cupId: eventId, expectedDoseMg: null,
            doseMg: cup.doseMg, reason: 'confirmed dose',
          } as BagEvent]
          try { replayLedger({ ...ledger, events: candidate }) } catch (error) {
            return finishConflict('replay-rejected', errorMessage(error))
          }
          events = candidate
          changed = true
        }
      }
    }

    const nextLedger: LabLedger = changed ? { ...ledger, events } : ledger
    let inventory: BagInventory
    try { inventory = replayLedger(nextLedger) } catch (error) {
      return finishConflict('replay-rejected', errorMessage(error))
    }
    const finalRemaining = inventory.remainingMg
    if (cup.doseMg === null) {
      operation.status = 'pending'
      operation.reason = 'unknown-dose'
      operations.put(operation)
      if (changed) ledgers.put(nextLedger)
      return {
        status: 'pending', deducted: false, reason: 'unknown-dose',
        remainingMg: finalRemaining, operationId,
      }
    }
    const deducted = finalRemaining !== originalRemaining
    operation.status = 'committed'
    delete operation.reason
    operation.resultRemainingMg = finalRemaining
    operation.deducted = deducted
    operations.put(operation)
    if (changed) ledgers.put(nextLedger)
    return { status: 'committed', deducted, remainingMg: finalRemaining, operationId }
  })
}

export async function saveCup(db: IDBDatabase, input: SaveCupRequest): Promise<CupResult> {
  const now = Date.now()
  const bagId = input.bagId
  if (!isText(bagId, 160)) throw new Error('Invalid bag ID')
  assertCupDose(input.doseMg, input.doseSource)
  if (input.portionId !== null && !isText(input.portionId, 160)) throw new Error('Invalid portion ID')
  const anchor = buildAnchor(input, now)
  const operationId = savedCupOperationId(bagId, anchor)
  const cupKey = cupAnchorKey(anchor)
  const payload = cupPayload(bagId, anchor, input.portionId, input.doseMg, input.doseSource)
  const lost = (boundary: FaultPoint): CupLost => ({
    status: 'response-lost', boundary, operationId, anchor, cupKey,
  })
  if (input.fault === 'before-ledger') return lost(input.fault)
  const begin = await beginCup(db, {
    bagId, anchor, operationId, portionId: input.portionId,
    doseMg: input.doseMg, doseSource: input.doseSource, payload,
  }, now)
  if (begin.status !== 'pending') {
    return {
      status: begin.status, deducted: false, reason: begin.reason,
      remainingMg: begin.remainingMg, operationId, anchor, cupKey,
    }
  }
  if (input.fault === 'after-ledger') return lost(input.fault)
  if (input.fault === 'before-cup') return lost(input.fault)
  const write = await writeCupRecord(db, operationId, now)
  if (!write.ready) {
    return {
      status: write.status, deducted: false, reason: write.reason, message: write.message,
      remainingMg: write.remainingMg, operationId, anchor, cupKey,
    }
  }
  if (input.fault === 'after-cup' || input.fault === 'before-recover') return lost(input.fault)
  const outcome = await recoverCupOperation(db, operationId)
  if (input.fault === 'after-recover') return lost(input.fault)
  return { ...outcome, anchor, cupKey }
}

export async function retryCupOperation(db: IDBDatabase, operationId: string): Promise<CupResult> {
  const operation = await runTx(db, ['operations'], 'readonly', async tx =>
    await requestResult(tx.objectStore('operations').get(operationId)) as LabOperation | undefined,
  )
  if (!operation) {
    return { status: 'cancelled', deducted: false, reason: 'intent-missing', remainingMg: null, operationId }
  }
  if (operation.kind !== 'saved-cup' || !operation.anchor) {
    return { status: 'conflict', deducted: false, reason: 'wrong-intent-kind', remainingMg: null, operationId }
  }
  if (operation.status !== 'pending') {
    const ledger = await runTx(db, ['ledgers'], 'readonly', async tx =>
      await requestResult(tx.objectStore('ledgers').get(operation.bagId)) as LabLedger | undefined,
    )
    return {
      status: operation.status, deducted: false, reason: operation.reason,
      remainingMg: remainingOf(ledger), operationId,
    }
  }
  return saveCup(db, {
    bagId: operation.bagId, anchor: operation.anchor, portionId: operation.portionId ?? null,
    doseMg: operation.doseMg ?? null, doseSource: operation.doseSource ?? 'unknown',
  })
}

export async function cancelCupOperation(db: IDBDatabase, operationId: string): Promise<CupOutcome> {
  return runTx(db, ['ledgers', 'cups', 'operations'], 'readwrite', async tx => {
    const ledgers = tx.objectStore('ledgers')
    const cups = tx.objectStore('cups')
    const operations = tx.objectStore('operations')
    const operation = await requestResult(operations.get(operationId)) as LabOperation | undefined
    if (!operation) {
      return { status: 'conflict', deducted: false, reason: 'intent-missing', remainingMg: null, operationId }
    }
    const ledger = await requestResult(ledgers.get(operation.bagId)) as LabLedger | undefined
    const remainingMg = remainingOf(ledger)
    if (operation.kind !== 'saved-cup') {
      return { status: 'conflict', deducted: false, reason: 'wrong-intent-kind', remainingMg, operationId }
    }
    if (operation.status !== 'pending') {
      return {
        status: operation.status, deducted: false,
        reason: operation.status === 'committed' ? 'already-committed' : operation.reason,
        remainingMg, operationId,
      }
    }
    if (!operation.anchor) {
      return { status: 'conflict', deducted: false, reason: 'missing-anchor', remainingMg, operationId }
    }
    const allCups = await requestResult(cups.getAll()) as LabCup[]
    const eventExists = ledger?.events.some(event => event.id === savedCupEventId(operation.anchor!)) ?? false
    if (allCups.some(cup => cup.anchor.cupId === operation.anchor!.cupId) || eventExists) {
      return { status: 'conflict', deducted: false, reason: 'cup-already-saved', remainingMg, operationId }
    }
    operation.status = 'cancelled'
    operation.reason = 'cancelled-before-cup'
    operations.put(operation)
    return { status: 'cancelled', deducted: false, reason: 'cancelled-before-cup', remainingMg, operationId }
  })
}

export async function confirmCupDose(
  db: IDBDatabase, cupKey: string, doseMg: number, doseSource: DoseSource = 'user-confirmed',
): Promise<CupOutcome> {
  if (!isSafeInt(doseMg) || doseMg <= 0) throw new Error('Invalid confirmed dose')
  if (doseSource === 'unknown') throw new Error('Confirmed dose must be known')
  const prepared = await runTx(db, ['ledgers', 'cups', 'operations'], 'readwrite', async tx => {
    const ledgers = tx.objectStore('ledgers')
    const cups = tx.objectStore('cups')
    const operations = tx.objectStore('operations')
    const cup = await requestResult(cups.get(cupKey)) as LabCup | undefined
    if (!cup) return { ready: false as const, outcome: { status: 'conflict' as const, deducted: false, reason: 'cup-missing', remainingMg: null, operationId: '' } }
    const ledger = await requestResult(ledgers.get(cup.bagId)) as LabLedger | undefined
    if (!ledger) return { ready: false as const, outcome: { status: 'conflict' as const, deducted: false, reason: 'bag-missing', remainingMg: null, operationId: '' } }
    if (cup.deletedAt !== undefined) {
      return { ready: false as const, outcome: { status: 'conflict' as const, deducted: false, reason: 'cup-deleted', remainingMg: remainingOf(ledger), operationId: '' } }
    }
    const eventId = savedCupEventId(cup.anchor)
    const savedEvent = ledger.events.find(event => event.id === eventId && event.kind === 'saved-cup')
    if (!savedEvent) {
      return { ready: false as const, outcome: { status: 'conflict' as const, deducted: false, reason: 'cup-not-accounted', remainingMg: remainingOf(ledger), operationId: '' } }
    }
    const operationId = savedCupOperationId(cup.bagId, cup.anchor)
    const operation = await requestResult(operations.get(operationId)) as LabOperation | undefined
    if (operation && (operation.status === 'cancelled' || operation.status === 'conflict')) {
      return { ready: false as const, outcome: { status: operation.status, deducted: false, reason: operation.reason, remainingMg: remainingOf(ledger), operationId } }
    }
    if (cup.doseMg !== null) {
      if (cup.doseMg !== doseMg || cup.doseSource !== doseSource) {
        return { ready: false as const, outcome: { status: 'conflict' as const, deducted: false, reason: 'confirmed-dose-immutable', remainingMg: remainingOf(ledger), operationId } }
      }
      return { ready: true as const, operationId }
    }
    if (cup.doseSource !== 'unknown') {
      return { ready: false as const, outcome: { status: 'conflict' as const, deducted: false, reason: 'cup-payload-mismatch', remainingMg: remainingOf(ledger), operationId } }
    }
    cups.put({ ...cup, doseMg, doseSource })
    if (!operation) {
      operations.put({
        operationId, kind: 'saved-cup', bagId: cup.bagId, status: 'pending', createdAt: cup.savedAt,
        payload: cupPayload(cup.bagId, cup.anchor, cup.portionId, null, 'unknown'),
        anchor: cup.anchor, portionId: cup.portionId, doseMg: null, doseSource: 'unknown',
        reconcileCount: ledger.events.filter(event => event.kind === 'reconcile').length,
      } satisfies LabOperation)
    }
    return { ready: true as const, operationId }
  })
  if (!prepared.ready) return prepared.outcome
  return recoverCupOperation(db, prepared.operationId)
}

export async function editCupDose(db: IDBDatabase, input: {
  cupKey: string
  doseMg: number
  reason: string
  expectedDoseMg?: number | null
  operationId?: string
}): Promise<MutateResult> {
  if (!isSafeInt(input.doseMg) || input.doseMg <= 0) throw new Error('Invalid cup dose')
  if (!isText(input.reason)) throw new Error('Correction reason is required')
  const hasExpected = Object.prototype.hasOwnProperty.call(input, 'expectedDoseMg')
  const operationId = input.operationId ?? `edit:${randomId()}`
  const payload = stableStringify({ cupKey: input.cupKey, doseMg: input.doseMg, reason: input.reason })
  const now = Date.now()
  return runTx(db, ['ledgers', 'cups', 'operations'], 'readwrite', async tx => {
    const ledgers = tx.objectStore('ledgers')
    const cups = tx.objectStore('cups')
    const operations = tx.objectStore('operations')
    const existing = await requestResult(operations.get(operationId)) as LabOperation | undefined
    if (existing) {
      if (existing.kind !== 'correct-cup' || existing.payload !== payload) {
        return { status: 'conflict', reason: 'operation-mismatch', message: 'Операция уже существует с другими данными' }
      }
      return { status: 'committed', operationId, remainingMg: existing.resultRemainingMg ?? null, idempotent: true }
    }
    const cup = await requestResult(cups.get(input.cupKey)) as LabCup | undefined
    if (!cup) return { status: 'conflict', reason: 'cup-missing', message: 'Чашка не найдена' }
    if (cup.deletedAt !== undefined) return { status: 'conflict', reason: 'cup-deleted', message: 'Чашка удалена из истории' }
    const ledger = await requestResult(ledgers.get(cup.bagId)) as LabLedger | undefined
    if (!ledger) return { status: 'conflict', reason: 'bag-missing', message: 'Пачка не найдена' }
    const view = deriveCupViews([cup], ledger.events)[0]
    if (!view.accounted) return { status: 'conflict', reason: 'cup-not-accounted', message: 'Движение чашки ещё не проведено' }
    if (view.voided) return { status: 'conflict', reason: 'cup-voided', message: 'Чашка аннулирована' }
    if (view.effectiveDoseMg === null) {
      return { status: 'conflict', reason: 'use-confirm', message: 'Неизвестную дозу нужно подтвердить, а не исправлять' }
    }
    if (hasExpected && input.expectedDoseMg !== view.effectiveDoseMg) {
      return { status: 'conflict', reason: 'stale-correction', message: 'Доза уже изменилась — обновите данные', remainingMg: remainingOf(ledger) }
    }
    if (input.doseMg === view.effectiveDoseMg) {
      return { status: 'conflict', reason: 'no-change', message: 'Новая доза совпадает с текущей', remainingMg: remainingOf(ledger) }
    }
    const candidate: LabLedger = {
      ...ledger,
      events: [...ledger.events, {
        id: `correction:${operationId}`, kind: 'correct-cup', cupId: view.eventId,
        expectedDoseMg: view.effectiveDoseMg, doseMg: input.doseMg, reason: input.reason,
      }],
    }
    let inventory: BagInventory
    try { inventory = replayLedger(candidate) } catch (error) {
      return { status: 'conflict', reason: 'correction-rejected', message: errorMessage(error), remainingMg: remainingOf(ledger) }
    }
    const before = remainingOf(ledger)
    ledgers.put(candidate)
    operations.put({
      operationId, kind: 'correct-cup', bagId: cup.bagId, status: 'committed', createdAt: now, payload,
      cupKey: cup.key, expectedDoseMg: view.effectiveDoseMg, doseMg: input.doseMg,
      resultRemainingMg: inventory.remainingMg, deducted: inventory.remainingMg !== before,
    })
    return { status: 'committed', operationId, remainingMg: inventory.remainingMg }
  })
}

export async function voidCup(db: IDBDatabase, input: {
  cupKey: string
  reason: string
  expectedDoseMg?: number | null
  operationId?: string
}): Promise<MutateResult> {
  if (!isText(input.reason)) throw new Error('Void reason is required')
  const hasExpected = Object.prototype.hasOwnProperty.call(input, 'expectedDoseMg')
  const operationId = input.operationId ?? `void:${randomId()}`
  const payload = stableStringify({ cupKey: input.cupKey, reason: input.reason })
  const now = Date.now()
  return runTx(db, ['ledgers', 'cups', 'operations'], 'readwrite', async tx => {
    const ledgers = tx.objectStore('ledgers')
    const cups = tx.objectStore('cups')
    const operations = tx.objectStore('operations')
    const existing = await requestResult(operations.get(operationId)) as LabOperation | undefined
    if (existing) {
      if (existing.kind !== 'void-cup' || existing.payload !== payload) {
        return { status: 'conflict', reason: 'operation-mismatch', message: 'Операция уже существует с другими данными' }
      }
      return { status: 'committed', operationId, remainingMg: existing.resultRemainingMg ?? null, idempotent: true }
    }
    const cup = await requestResult(cups.get(input.cupKey)) as LabCup | undefined
    if (!cup) return { status: 'conflict', reason: 'cup-missing', message: 'Чашка не найдена' }
    if (cup.deletedAt !== undefined) {
      return { status: 'conflict', reason: 'cup-deleted', message: 'Чашка удалена из истории' }
    }
    const ledger = await requestResult(ledgers.get(cup.bagId)) as LabLedger | undefined
    if (!ledger) return { status: 'conflict', reason: 'bag-missing', message: 'Пачка не найдена' }
    const view = deriveCupViews([cup], ledger.events)[0]
    if (!view.accounted) return { status: 'conflict', reason: 'cup-not-accounted', message: 'Движение чашки ещё не проведено' }
    if (view.voided) return { status: 'conflict', reason: 'cup-voided', message: 'Чашка уже аннулирована' }
    if (hasExpected && input.expectedDoseMg !== view.effectiveDoseMg) {
      return { status: 'conflict', reason: 'stale-correction', message: 'Доза уже изменилась — обновите данные' }
    }
    const candidate: LabLedger = {
      ...ledger,
      events: [...ledger.events, {
        id: `void:${operationId}`, kind: 'void-cup', cupId: view.eventId,
        expectedDoseMg: view.effectiveDoseMg, reason: input.reason,
      }],
    }
    let inventory: BagInventory
    try { inventory = replayLedger(candidate) } catch (error) {
      return { status: 'conflict', reason: 'void-rejected', message: errorMessage(error), remainingMg: remainingOf(ledger) }
    }
    const before = remainingOf(ledger)
    ledgers.put(candidate)
    operations.put({
      operationId, kind: 'void-cup', bagId: cup.bagId, status: 'committed', createdAt: now, payload,
      cupKey: cup.key, expectedDoseMg: view.effectiveDoseMg,
      resultRemainingMg: inventory.remainingMg, deducted: inventory.remainingMg !== before,
    })
    return { status: 'committed', operationId, remainingMg: inventory.remainingMg }
  })
}

/** Ordinary history deletion is not a void: the ledger movement stays. */
export async function deleteCupHistory(db: IDBDatabase, cupKey: string, now = Date.now()): Promise<MutateResult> {
  if (!isSafeInt(now) || now <= 0) throw new Error('Invalid deletion time')
  return runTx(db, ['ledgers', 'cups'], 'readwrite', async tx => {
    const cups = tx.objectStore('cups')
    const ledgers = tx.objectStore('ledgers')
    const cup = await requestResult(cups.get(cupKey)) as LabCup | undefined
    if (!cup) return { status: 'conflict', reason: 'cup-missing', message: 'Чашка не найдена' }
    const ledger = await requestResult(ledgers.get(cup.bagId)) as LabLedger | undefined
    if (!ledger) return { status: 'conflict', reason: 'bag-missing', message: 'Пачка не найдена' }
    const remainingMg = remainingOf(ledger)
    if (cup.deletedAt !== undefined) return { status: 'committed', remainingMg, idempotent: true }
    const accounted = ledger.events.some(event =>
      event.id === savedCupEventId(cup.anchor) && event.kind === 'saved-cup')
    if (!accounted) {
      return { status: 'conflict', reason: 'cup-not-accounted', message: 'Сначала завершите или отмените операцию', remainingMg }
    }
    cups.put({ ...cup, deletedAt: now })
    return { status: 'committed', remainingMg }
  })
}

export async function exportCopy(db: IDBDatabase, exportedAt = Date.now(), bagId?: string): Promise<CopyExportResult> {
  if (!isText(bagId, 160)) return { status: 'blocked', reason: 'bag-required', message: 'Выберите пачку явно' }
  return runTx(db, ['ledgers', 'cups', 'operations'], 'readonly', async tx => {
    const ledger = await requestResult(tx.objectStore('ledgers').get(bagId)) as LabLedger | undefined
    if (!ledger) return { status: 'blocked' as const, reason: 'bag-missing', message: 'Нет пачки для экспорта' }
    const allCups = await requestResult(tx.objectStore('cups').getAll()) as LabCup[]
    const cups = allCups.filter(cup => cup.bagId === bagId)
    const operations = await requestResult(tx.objectStore('operations').getAll()) as LabOperation[]
    const view = deriveView({ ledgers: [ledger], cups: allCups, operations }, bagId)
    if (view.inventoryError) {
      return { status: 'blocked' as const, reason: 'invalid-local', message: view.inventoryError }
    }
    if (view.pendingInFlight.length > 0) {
      return {
        status: 'blocked' as const, reason: 'pending-in-flight',
        message: 'Сначала завершите или отмените операции с потерянным ответом',
      }
    }
    const copy = buildBagCopy(ledger, cups, exportedAt)
    return { status: 'ok' as const, copy, json: JSON.stringify(copy, null, 2) }
  })
}

export async function importCopy(db: IDBDatabase, raw: unknown, bagId?: string): Promise<CopyImportResult> {
  if (!isText(bagId, 160)) return { status: 'refused', reason: 'bag-required', message: 'Выберите пачку явно', preserveSource: true }
  let candidate: unknown = raw
  if (typeof raw === 'string') {
    try { candidate = JSON.parse(raw) } catch (error) {
      return { status: 'refused', reason: 'malformed', message: errorMessage(error), preserveSource: true }
    }
  }
  const parsed = readBagCopy(candidate)
  if (!parsed.ok) {
    return { status: 'refused', reason: parsed.reason, message: parsed.message, preserveSource: true }
  }
  return runTx(db, ['ledgers', 'cups', 'operations'], 'readwrite', async tx => {
    const ledgers = tx.objectStore('ledgers')
    const cups = tx.objectStore('cups')
    const operations = tx.objectStore('operations')
    const localLedger = await requestResult(ledgers.get(bagId)) as LabLedger | undefined
    const allCups = await requestResult(cups.getAll()) as LabCup[]
    const allOperations = await requestResult(operations.getAll()) as LabOperation[]
    const localView = deriveView({
      ledgers: localLedger ? [localLedger] : [], cups: allCups, operations: allOperations,
    }, bagId)
    if (localView.pendingInFlight.length > 0) {
      return {
        status: 'refused' as const, reason: 'pending-local-operations', preserveSource: true,
        message: 'Сначала завершите или отмените незавершённые операции',
      }
    }
    if (parsed.copy.bag.bagId !== bagId) {
      return { status: 'refused' as const, reason: 'wrong-bag', message: 'Копия другой пачки', preserveSource: true }
    }
    const incomingCupEvents = new Set([
      ...parsed.copy.bag.events.filter(event => event.kind === 'saved-cup').map(event => event.id),
      ...parsed.copy.cups.map(cup => savedCupEventId(cup.anchor)),
    ])
    const incomingCupIds = new Set(parsed.copy.cups.map(cup => cup.anchor.cupId))
    const allLedgers = await requestResult(ledgers.getAll()) as LabLedger[]
    const crossBagEvent = allLedgers.some(row => row.bagId !== bagId &&
      row.events.some(event => event.kind === 'saved-cup' && incomingCupEvents.has(event.id)))
    const crossBagIntent = allOperations.some(op => op.bagId !== bagId && op.anchor &&
      (incomingCupEvents.has(savedCupEventId(op.anchor)) || incomingCupIds.has(op.anchor.cupId)))
    const crossBagCup = parsed.copy.cups.some(incoming => allCups.some(existing =>
      (existing.key === incoming.key && existing.bagId !== bagId) ||
      (existing.anchor.cupId === incoming.anchor.cupId && existing.key !== incoming.key)))
    if (crossBagEvent || crossBagIntent || crossBagCup) {
      return { status: 'refused' as const, reason: 'cup-identity-collision', message: 'Чашка уже относится к другому источнику', preserveSource: true }
    }
    const localCups = allCups.filter(cup => cup.bagId === bagId)
    const merged = mergeBagCopy({ ledger: localLedger ?? null, cups: localCups }, parsed.copy, bagId)
    if (!merged.ok) {
      return { status: 'refused', reason: merged.reason, message: merged.message, preserveSource: true }
    }
    let inventory: BagInventory
    try { inventory = replayLedger(merged.ledger) } catch (error) {
      return { status: 'refused', reason: 'invalid-replay', message: errorMessage(error), preserveSource: true }
    }
    if (!merged.changed) {
      return {
        status: 'noop', addedEvents: 0, addedCups: 0, remainingMg: inventory.remainingMg,
      }
    }
    ledgers.put(merged.ledger)
    for (const cup of merged.cups) cups.put(cup)

    const views = deriveCupViews(merged.cups, merged.ledger.events)
    const operationMap = new Map(allOperations.map(operation => [operation.operationId, operation]))
    for (const view of views) {
      if (!view.accounted) continue
      const cup = view.cup
      const operationId = savedCupOperationId(cup.bagId, cup.anchor)
      const existing = operationMap.get(operationId)
      const shouldPending = view.effectiveDoseMg === null && !view.voided
      if (!existing) {
        const savedEvent = merged.ledger.events.find(event =>
          event.id === view.eventId && event.kind === 'saved-cup')
        const originalDose = savedEvent && savedEvent.kind === 'saved-cup' ? savedEvent.doseMg : cup.doseMg
        const operation: LabOperation = {
          operationId, kind: 'saved-cup', bagId: cup.bagId,
          status: shouldPending ? 'pending' : 'committed',
          ...(shouldPending ? { reason: 'unknown-dose' } : {}),
          createdAt: cup.savedAt,
          payload: cupPayload(cup.bagId, cup.anchor, cup.portionId, originalDose,
            originalDose === null ? 'unknown' : cup.doseSource),
          anchor: cup.anchor, portionId: cup.portionId, doseMg: originalDose,
          doseSource: originalDose === null ? 'unknown' : cup.doseSource,
          reconcileCount: merged.ledger.events.filter(event => event.kind === 'reconcile').length,
          resultRemainingMg: inventory.remainingMg,
        }
        operations.put(operation)
      } else if (existing.status === 'pending' && existing.kind === 'saved-cup' && !shouldPending) {
        existing.status = 'committed'
        delete existing.reason
        existing.resultRemainingMg = inventory.remainingMg
        operations.put(existing)
      }
    }
    return {
      status: 'imported', addedEvents: merged.addedEvents, addedCups: merged.addedCups,
      remainingMg: inventory.remainingMg,
    }
  })
}
