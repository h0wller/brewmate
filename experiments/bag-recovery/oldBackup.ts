/**
 * Backup compatibility contract for the bag ledger (#454), isolated from the
 * BrewMate backup runtime. No cloud sync is part of this contract.
 *
 * A missing bag section means: keep local bag history, import nothing.
 * It never means: erase local history or synthesize movements from BrewLog.doseG.
 * Global journal tombstones do not apply to bag movements.
 */
import { replayBagInventory, type BagEvent } from '../../src/beans/bagInventory'
import { cupAnchorFromEventId, cupAnchorKey } from './bagRecovery'

export type BagBackupRead =
  | { action: 'preserve-local'; reason: 'absent' }
  | { action: 'merge'; ledgers: unknown[] }
  | { action: 'refuse'; reason: 'unsupported-version' | 'malformed'; preserveSource: true }

export function readBagLedgersFromBackup(raw: unknown): BagBackupRead {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { action: 'refuse', reason: 'malformed', preserveSource: true }
  }
  const value = (raw as Record<string, unknown>).bagLedgers
  if (value === undefined) return { action: 'preserve-local', reason: 'absent' }
  if (!Array.isArray(value)) return { action: 'refuse', reason: 'malformed', preserveSource: true }
  const bags = new Set<string>()
  const cups = new Set<string>()
  const cupIds = new Set<string>()
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { action: 'refuse', reason: 'malformed', preserveSource: true }
    }
    const ledger = item as Record<string, unknown>
    if (!Object.hasOwn(ledger, 'version')) {
      return { action: 'refuse', reason: 'malformed', preserveSource: true }
    }
    if (ledger.version !== 1) return { action: 'refuse', reason: 'unsupported-version', preserveSource: true }
    if (typeof ledger.bagId !== 'string' || !ledger.bagId.trim()) {
      return { action: 'refuse', reason: 'malformed', preserveSource: true }
    }
    if (bags.has(ledger.bagId) || typeof ledger.beanId !== 'string' || !ledger.beanId.trim() || !Array.isArray(ledger.events) || !Object.hasOwn(ledger, 'initialMg')) return { action: 'refuse', reason: 'malformed', preserveSource: true }
    bags.add(ledger.bagId)
    try {
      const events = ledger.events as BagEvent[]
      replayBagInventory({ bagId: ledger.bagId, beanId: ledger.beanId, initialMg: ledger.initialMg as number | null }, events)
      const seen = new Set<string>()
      for (const event of events) if (event.kind === 'saved-cup' && !seen.has(event.id)) {
        const anchor = cupAnchorFromEventId(event.id)
        if (!anchor) throw new Error('missing stable cup anchor proof')
        const key = cupAnchorKey(anchor)
        if (cups.has(key) || cupIds.has(anchor.cupId)) throw new Error('duplicate or ambiguous cup identity')
        cups.add(key)
        cupIds.add(anchor.cupId)
        seen.add(event.id)
      }
    } catch { return { action: 'refuse', reason: 'malformed', preserveSource: true } }
  }
  return { action: 'merge', ledgers: value }
}

/**
 * A legacy backup has journal tombstones but no bag section. The contract is
 * deliberately blind to logs[].doseG: a plan is not consumed mass.
 */
export function legacyBackupAction(raw: unknown): BagBackupRead {
  return readBagLedgersFromBackup(raw)
}
