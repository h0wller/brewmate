/**
 * Pure helpers for the isolated #454 synthetic bag-lab pilot.
 * No storage, clock, network or product runtime side effects.
 * Units inside the ledger are integer milligrams; null means unknown, never 0.
 */
import {
  replayBagInventory,
  type BagEvent,
  type BagInventory,
  type BagOpening,
} from '../../src/beans/bagInventory'
import {
  cupAnchorKey,
  isValidCupAnchor,
  savedCupEventId,
  type CupAnchor,
  type DoseSource,
} from '../bag-recovery/bagRecovery'

export const BAG_ID = 'bag-1'
export const SECOND_BAG_ID = 'bag-2'
export const SECOND_OPENING_MG = 60_000
export const BEAN_ID = 'bean-1'
export const OPENING_MG = 100_000
export const COPY_FORMAT = 'bm454-synthetic-bag-copy'
export const COPY_VERSION = 1

export type OperationStatus = 'pending' | 'committed' | 'cancelled' | 'conflict'
export type OperationKind = 'saved-cup' | 'reconcile' | 'freeze' | 'adjust' | 'correct-cup' | 'void-cup'

export interface LabCup {
  key: string
  anchor: CupAnchor
  bagId: string
  portionId: string | null
  doseMg: number | null
  doseSource: DoseSource
  savedAt: number
  deletedAt?: number
  confirmedReconcileCount?: number
}

export interface LabLedger {
  bagId: string
  beanId: string
  initialMg: number | null
  events: BagEvent[]
}

export interface LabOperation {
  operationId: string
  kind: OperationKind
  bagId: string
  status: OperationStatus
  reason?: string
  createdAt: number
  payload: string
  anchor?: CupAnchor
  portionId?: string | null
  doseMg?: number | null
  doseSource?: DoseSource
  expectedRemainingMg?: number | null
  measuredMg?: number
  expectedRevision?: number
  deltaMg?: number
  reconcileCount?: number
  cupKey?: string
  expectedDoseMg?: number | null
  batchCount?: number
  batchMassMg?: number
  atMs?: number
  resultRemainingMg?: number | null
  deducted?: boolean
}

export interface LabSnapshot {
  ledgers: LabLedger[]
  cups: LabCup[]
  operations: LabOperation[]
}

export interface CupView {
  cup: LabCup
  eventId: string
  accounted: boolean
  effectiveDoseMg: number | null
  voided: boolean
  deleted: boolean
  correctionCount: number
}

export interface BagCopy {
  format: typeof COPY_FORMAT
  version: typeof COPY_VERSION
  exportedAt: number
  bag: {
    bagId: string
    beanId: string
    initialMg: number | null
    events: BagEvent[]
  }
  cups: LabCup[]
}

export type CopyReadResult =
  | { ok: true; copy: BagCopy }
  | { ok: false; reason: 'malformed' | 'unsupported-version' | 'invalid-replay'; message: string }

export type CopyMergeResult =
  | {
      ok: true
      ledger: LabLedger
      cups: LabCup[]
      addedEvents: number
      addedCups: number
      changed: boolean
    }
  | { ok: false; reason: string; message: string }

export interface LabView {
  ledger: LabLedger | null
  inventory: BagInventory | null
  inventoryError: string | null
  cups: CupView[]
  operations: LabOperation[]
  pendingInFlight: LabOperation[]
  portions: BagInventory['portions']
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isSafeInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value)

const isNonEmptyText = (value: unknown, max = 200): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max

const isDoseSource = (value: unknown): value is DoseSource =>
  value === 'actual-dry-dose' || value === 'user-confirmed' || value === 'unknown'

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']'
  const object = value as Record<string, unknown>
  return '{' + Object.keys(object).sort()
    .filter(key => object[key] !== undefined)
    .map(key => JSON.stringify(key) + ':' + stableStringify(object[key])).join(',') + '}'
}

export function eventFingerprint(event: BagEvent): string {
  return stableStringify(event)
}

export function formatGrams(mg: number | null): string {
  if (mg === null) return 'неизвестно'
  const sign = mg < 0 ? '−' : ''
  const abs = Math.abs(mg)
  const whole = Math.floor(abs / 1000)
  const rem = abs % 1000
  const frac = rem === 0 ? '' : ',' + String(rem).padStart(3, '0').replace(/0+$/, '')
  return `${sign}${whole}${frac} г`
}

export function mgAttribute(mg: number | null): string {
  return mg === null ? 'unknown' : String(mg)
}

export function parseGramsToMg(value: string): number | null {
  const normalized = value.trim().replace(/\s+/g, '').replace(/[−–—]/g, '-').replace(',', '.')
  if (!normalized) return null
  if (!/^[+-]?\d+(\.\d{1,3})?$/.test(normalized)) return null
  const grams = Number(normalized)
  if (!Number.isFinite(grams)) return null
  const mg = Math.round(grams * 1000)
  if (!Number.isSafeInteger(mg)) return null
  return mg === 0 ? 0 : mg
}

export function portionsTotalMg(portions: readonly { remainingMg: number | null }[]): number | null {
  let total = 0
  for (const portion of portions) {
    if (portion.remainingMg === null) return null
    total += portion.remainingMg
    if (!Number.isSafeInteger(total)) return null
  }
  return total
}

/** Derive effective cup state from the immutable event stream, never from UI guesses. */
export function deriveCupViews(cups: readonly LabCup[], events: readonly BagEvent[]): CupView[] {
  return cups.map(cup => {
    const eventId = savedCupEventId(cup.anchor)
    let accounted = false
    let effectiveDoseMg: number | null = cup.doseMg
    let voided = false
    let correctionCount = 0
    for (const event of events) {
      if (event.id === eventId && event.kind === 'saved-cup') {
        accounted = true
        effectiveDoseMg = event.doseMg
      } else if (event.kind === 'correct-cup' && event.cupId === eventId) {
        effectiveDoseMg = event.doseMg
        correctionCount += 1
      } else if (event.kind === 'void-cup' && event.cupId === eventId) {
        voided = true
      }
    }
    // A confirmed cup record may know more than the original unknown event.
    if (accounted && !voided && effectiveDoseMg === null && cup.doseMg !== null) {
      effectiveDoseMg = cup.doseMg
    }
    if (!accounted) effectiveDoseMg = cup.doseMg
    return {
      cup,
      eventId,
      accounted,
      effectiveDoseMg,
      voided,
      deleted: cup.deletedAt !== undefined,
      correctionCount,
    }
  })
}

export function deriveView(snapshot: LabSnapshot, bagId = BAG_ID): LabView {
  const ledger = snapshot.ledgers.find(row => row.bagId === bagId) ?? null
  let inventory: BagInventory | null = null
  let inventoryError: string | null = null
  if (ledger) {
    try {
      const opening: BagOpening = { bagId: ledger.bagId, beanId: ledger.beanId, initialMg: ledger.initialMg }
      inventory = replayBagInventory(opening, ledger.events)
    } catch (error) {
      inventoryError = error instanceof Error ? error.message : String(error)
    }
  }
  const events = ledger?.events ?? []
  const cups = deriveCupViews(snapshot.cups.filter(cup => cup.bagId === bagId), events)
  const operations = snapshot.operations.filter(operation => operation.bagId === bagId).sort((a, b) => b.createdAt - a.createdAt)
  const eventIds = new Set(events.map(event => event.id))
  const pendingInFlight = operations.filter(operation => {
    if (operation.status !== 'pending') return false
    if (operation.kind !== 'saved-cup') return true
    return !operation.anchor || !eventIds.has(savedCupEventId(operation.anchor))
  })
  return {
    ledger,
    inventory,
    inventoryError,
    cups,
    operations,
    pendingInFlight,
    portions: inventory?.portions ?? [],
  }
}

function validateCup(raw: unknown, bagId: string): { ok: true; cup: LabCup } | { ok: false; message: string } {
  if (!isRecord(raw)) return { ok: false, message: 'cup is not an object' }
  if (!isValidCupAnchor(raw.anchor)) return { ok: false, message: 'invalid cup anchor' }
  const key = cupAnchorKey(raw.anchor)
  if (raw.key !== key) return { ok: false, message: 'cup key does not match anchor' }
  if (raw.bagId !== bagId) return { ok: false, message: 'cup bag ID mismatch' }
  if (raw.portionId !== null && !isNonEmptyText(raw.portionId, 160)) {
    return { ok: false, message: 'invalid cup portion ID' }
  }
  if (!isDoseSource(raw.doseSource)) return { ok: false, message: 'invalid dose source' }
  if (raw.doseMg !== null) {
    if (!isSafeInt(raw.doseMg) || raw.doseMg <= 0) return { ok: false, message: 'invalid cup dose' }
    if (raw.doseSource === 'unknown') return { ok: false, message: 'known dose with unknown source' }
  } else if (raw.doseSource !== 'unknown') {
    return { ok: false, message: 'unknown dose needs unknown source' }
  }
  if (!isSafeInt(raw.savedAt) || raw.savedAt <= 0) return { ok: false, message: 'invalid savedAt' }
  if (raw.deletedAt !== undefined && (!isSafeInt(raw.deletedAt) || raw.deletedAt <= 0)) {
    return { ok: false, message: 'invalid deletedAt' }
  }
  if (raw.confirmedReconcileCount !== undefined &&
    (!isSafeInt(raw.confirmedReconcileCount) || raw.confirmedReconcileCount < 0)) {
    return { ok: false, message: 'invalid reconcile witness' }
  }
  return {
    ok: true,
    cup: {
      key,
      anchor: raw.anchor,
      bagId,
      portionId: raw.portionId,
      doseMg: raw.doseMg,
      doseSource: raw.doseSource,
      savedAt: raw.savedAt,
      ...(raw.deletedAt === undefined ? {} : { deletedAt: raw.deletedAt }),
      ...(raw.confirmedReconcileCount === undefined
        ? {}
        : { confirmedReconcileCount: raw.confirmedReconcileCount }),
    },
  }
}

/** Strictly validate an untrusted synthetic copy before touching local state. */
export function readBagCopy(raw: unknown): CopyReadResult {
  try {
    if (!isRecord(raw)) return { ok: false, reason: 'malformed', message: 'copy is not an object' }
    if (raw.format !== COPY_FORMAT) return { ok: false, reason: 'unsupported-version', message: 'unknown copy format' }
    if (raw.version !== COPY_VERSION) return { ok: false, reason: 'unsupported-version', message: 'unsupported copy version' }
    if (!isSafeInt(raw.exportedAt) || raw.exportedAt <= 0) {
      return { ok: false, reason: 'malformed', message: 'invalid exportedAt' }
    }
    if (!isRecord(raw.bag)) return { ok: false, reason: 'malformed', message: 'missing bag' }
    const bag = raw.bag
    if (!isNonEmptyText(bag.bagId, 160)) return { ok: false, reason: 'malformed', message: 'invalid bag ID' }
    if (!isNonEmptyText(bag.beanId, 160)) return { ok: false, reason: 'malformed', message: 'invalid bean ID' }
    if (bag.initialMg !== null && (!isSafeInt(bag.initialMg) || bag.initialMg < 0)) {
      return { ok: false, reason: 'malformed', message: 'invalid opening mass' }
    }
    if (!Array.isArray(bag.events) || bag.events.length > 5000) {
      return { ok: false, reason: 'malformed', message: 'invalid events list' }
    }
    if (!Array.isArray(raw.cups) || raw.cups.length > 500) {
      return { ok: false, reason: 'malformed', message: 'invalid cups list' }
    }
    const events = structuredClone(bag.events) as BagEvent[]
    // The real ordered reducer is the validator: unknown kinds, invalid masses,
    // stale corrections, duplicate conflicting IDs and bad order throw here.
    replayBagInventory({ bagId: bag.bagId, beanId: bag.beanId, initialMg: bag.initialMg }, events)

    const cups: LabCup[] = []
    const seenCups = new Set<string>()
    const seenCupIds = new Set<string>()
    for (const rawCup of raw.cups) {
      const checked = validateCup(rawCup, bag.bagId)
      if (!checked.ok) return { ok: false, reason: 'malformed', message: checked.message }
      if (seenCups.has(checked.cup.key) || seenCupIds.has(checked.cup.anchor.cupId)) return { ok: false, reason: 'malformed', message: 'duplicate cup key' }
      seenCups.add(checked.cup.key)
      seenCupIds.add(checked.cup.anchor.cupId)
      cups.push(checked.cup)
    }

    const eventById = new Map<string, BagEvent>()
    for (const event of events) if (!eventById.has(event.id)) eventById.set(event.id, event)
    for (const cup of cups) {
      const event = eventById.get(savedCupEventId(cup.anchor))
      if (!event) continue
      if (event.kind !== 'saved-cup') {
        return { ok: false, reason: 'malformed', message: 'cup anchor collides with non-cup event' }
      }
      if (event.portionId !== cup.portionId) {
        return { ok: false, reason: 'malformed', message: 'cup portion does not match ledger event' }
      }
      if (event.doseMg !== null && cup.doseMg !== null && event.doseMg !== cup.doseMg) {
        return { ok: false, reason: 'malformed', message: 'cup dose does not match ledger event' }
      }
      if (event.doseMg !== null && cup.doseMg === null) {
        return { ok: false, reason: 'malformed', message: 'cup lost a known dose from ledger event' }
      }
    }

    return {
      ok: true,
      copy: {
        format: COPY_FORMAT,
        version: COPY_VERSION,
        exportedAt: raw.exportedAt,
        bag: { bagId: bag.bagId, beanId: bag.beanId, initialMg: bag.initialMg, events },
        cups,
      },
    }
  } catch (error) {
    return {
      ok: false,
      reason: 'invalid-replay',
      message: error instanceof Error ? error.message : String(error),
    }
  }
}

function isPrefix(events: readonly BagEvent[], fingerprints: readonly string[]): boolean {
  return events.every((event, index) => eventFingerprint(event) === fingerprints[index])
}

function mergeCup(local: LabCup, incoming: LabCup): { ok: true; cup: LabCup; changed: boolean } | { ok: false; message: string } {
  if (local.key !== incoming.key || local.bagId !== incoming.bagId || local.portionId !== incoming.portionId ||
    local.savedAt !== incoming.savedAt || cupAnchorKey(local.anchor) !== cupAnchorKey(incoming.anchor)) {
    return { ok: false, message: 'cup identity mismatch' }
  }
  let changed = false
  const merged: LabCup = { ...local }
  if (local.doseMg === null && incoming.doseMg !== null) {
    merged.doseMg = incoming.doseMg
    merged.doseSource = incoming.doseSource
    changed = true
  } else if (incoming.doseMg !== null) {
    if (local.doseMg !== incoming.doseMg || local.doseSource !== incoming.doseSource) {
      return { ok: false, message: 'cup dose conflict' }
    }
  }
  if (local.deletedAt === undefined && incoming.deletedAt !== undefined) {
    merged.deletedAt = incoming.deletedAt
    changed = true
  }
  if (local.confirmedReconcileCount === undefined && incoming.confirmedReconcileCount !== undefined) {
    merged.confirmedReconcileCount = incoming.confirmedReconcileCount
    changed = true
  }
  return { ok: true, cup: merged, changed }
}

/**
 * Merge an older/newer copy with the local ledger without reordering history.
 * Only exact prefix relations are accepted; diverged histories are refused and
 * the local source is preserved. This is deliberately not a CRDT.
 */
export function mergeBagCopy(local: { ledger: LabLedger | null; cups: LabCup[] }, copy: BagCopy, bagId = BAG_ID): CopyMergeResult {
  try {
    if (copy.bag.bagId !== bagId || (local.ledger && local.ledger.bagId !== bagId)) {
      return { ok: false, reason: 'wrong-bag', message: 'copy belongs to another bag' }
    }
    if (local.ledger) {
      if (local.ledger.initialMg !== copy.bag.initialMg) {
        return { ok: false, reason: 'opening-mismatch', message: 'opening mass differs' }
      }
      if (local.ledger.beanId !== copy.bag.beanId) {
        return { ok: false, reason: 'opening-mismatch', message: 'bean ID differs' }
      }
      try {
        replayBagInventory(
          { bagId: local.ledger.bagId, beanId: local.ledger.beanId, initialMg: local.ledger.initialMg },
          local.ledger.events,
        )
      } catch (error) {
        return {
          ok: false,
          reason: 'invalid-local',
          message: error instanceof Error ? error.message : String(error),
        }
      }
    }

    let mergedEvents: BagEvent[]
    let addedEvents = 0
    if (!local.ledger || local.ledger.events.length === 0) {
      mergedEvents = structuredClone(copy.bag.events)
      addedEvents = mergedEvents.length
    } else {
      const localEvents = local.ledger.events
      const incomingEvents = copy.bag.events
      const localFingerprints = localEvents.map(eventFingerprint)
      const incomingFingerprints = incomingEvents.map(eventFingerprint)
      if (localEvents.length <= incomingEvents.length && isPrefix(localEvents, incomingFingerprints)) {
        if (!isPrefix(incomingEvents, localFingerprints)) {
          // Same length and equal prefix means identical; otherwise local is a strict prefix.
          mergedEvents = structuredClone(incomingEvents)
          addedEvents = incomingEvents.length - localEvents.length
        } else {
          mergedEvents = structuredClone(incomingEvents)
          addedEvents = incomingEvents.length - localEvents.length
        }
      } else if (incomingEvents.length <= localEvents.length && isPrefix(incomingEvents, localFingerprints)) {
        mergedEvents = structuredClone(localEvents)
        addedEvents = 0
      } else {
        return { ok: false, reason: 'diverged-copy', message: 'event sequences diverged' }
      }
    }

    // Validate the merged sequence before any write; it must remain a valid replay.
    replayBagInventory(
      { bagId, beanId: copy.bag.beanId, initialMg: copy.bag.initialMg },
      mergedEvents,
    )

    const mergedCups = new Map(local.cups.map(cup => [cup.key, cup]))
    let addedCups = 0
    let cupsChanged = false
    for (const incoming of copy.cups) {
      const existing = mergedCups.get(incoming.key)
      if (!existing) {
        mergedCups.set(incoming.key, structuredClone(incoming))
        addedCups += 1
        cupsChanged = true
        continue
      }
      const merged = mergeCup(existing, incoming)
      if (!merged.ok) return { ok: false, reason: 'cup-conflict', message: merged.message }
      if (merged.changed) {
        mergedCups.set(incoming.key, merged.cup)
        cupsChanged = true
      }
    }

    const ledgerChanged = !local.ledger || addedEvents > 0 ||
      local.ledger.events.length !== mergedEvents.length
    return {
      ok: true,
      ledger: {
        bagId,
        beanId: copy.bag.beanId,
        initialMg: copy.bag.initialMg,
        events: mergedEvents,
      },
      cups: [...mergedCups.values()],
      addedEvents,
      addedCups,
      changed: ledgerChanged || addedCups > 0 || cupsChanged,
    }
  } catch (error) {
    return {
      ok: false,
      reason: 'invalid-replay',
      message: error instanceof Error ? error.message : String(error),
    }
  }
}

export function buildBagCopy(ledger: LabLedger, cups: readonly LabCup[], exportedAt: number): BagCopy {
  if (!isSafeInt(exportedAt) || exportedAt <= 0) throw new Error('Invalid export time')
  return {
    format: COPY_FORMAT,
    version: COPY_VERSION,
    exportedAt,
    bag: {
      bagId: ledger.bagId,
      beanId: ledger.beanId,
      initialMg: ledger.initialMg,
      events: structuredClone(ledger.events),
    },
    cups: structuredClone([...cups]),
  }
}

/** True when a pending cup operation has no durable ledger movement yet. */
export function pendingInFlightCount(snapshot: LabSnapshot, bagId = BAG_ID): number {
  return deriveView(snapshot, bagId).pendingInFlight.length
}

export function copyForExport(copy: BagCopy): string {
  return JSON.stringify(copy, null, 2)
}
