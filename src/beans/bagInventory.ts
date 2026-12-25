/**
 * Isolated, ordered bag ledger (#454). Units are integer milligrams throughout;
 * null means not known, never zero. A bag is distinct from its bean profile.
 * No storage, clock, sync or journal side effects; integration must atomically
 * append durable events on actual cup saves and retain them after history deletion.
 * The saved-cup event ID is the stable saved cup ID, not a recipe or timer ID.
 * IDs are unique inside a bag ledger; other events require their own stable ID.
 */
export interface BagOpening {
  bagId: string
  beanId: string
  initialMg: number | null
}

type Source = { portionId: string | null } // null = free/unfrozen stock
type EventIdentity = { id: string }
export type BagEvent = EventIdentity & (
  | ({ kind: 'saved-cup'; doseMg: number | null } & Source)
  | { kind: 'correct-cup'; cupId: string; expectedDoseMg: number | null; doseMg: number | null; reason: string }
  | { kind: 'void-cup'; cupId: string; expectedDoseMg: number | null; reason: string }
  | ({ kind: 'loss'; massMg: number; reason: string } & Source)
  | ({ kind: 'adjust'; deltaMg: number; reason: string } & Source)
  | ({ kind: 'reconcile'; expectedRemainingMg: number | null; measuredMg: number; reason: string } & Source)
  | { kind: 'freeze'; portionId: string; massMg: number; atMs: number }
  | { kind: 'thaw'; portionId: string; atMs: number }
)

interface Balance {
  bounded: boolean // whether knownMg is a valid upper bound (opening or measured stock)
  knownMg: number // signed balance before unknown consumption
  unknownCount: number
}

interface Portion extends Balance {
  id: string
  frozenAtMs: number
  thawedAtMs: number | null
}

interface Cup {
  balance: Balance | null // null = a later measurement supersedes this cup's stock effect
  doseMg: number | null
  voided: boolean
}

export interface BagInventory {
  bagId: string
  beanId: string
  remainingMg: number | null
  freeMg: number | null
  knownCupConsumptionMg: number
  unknownCupCount: number
  lossMg: number
  manualDeltaMg: number
  reconciliationCount: number
  discrepancy: boolean
  portions: {
    id: string
    frozenAtMs: number
    thawedAtMs: number | null
    remainingMg: number | null
  }[]
}

function assertText(value: string, label: string) {
  if (typeof value !== 'string' || value.trim() === '') throw new Error('Invalid ' + label)
}

function assertMass(value: number, allowZero = false) {
  if (!Number.isSafeInteger(value) || value < (allowZero ? 0 : 1)) throw new Error('Invalid mass')
}

function assertDose(value: number | null) {
  if (value !== null) assertMass(value)
}

function checkedAdd(a: number, b: number): number {
  const result = a + b
  if (!Number.isSafeInteger(result)) throw new Error('Mass overflow')
  return result
}

function assertTime(value: number) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error('Invalid event date')
}

function assertSource(portionId: string | null) {
  if (portionId !== null) assertText(portionId, 'portion ID')
}

/** Compare declared event payloads, independent of object key order. Validated
 * before comparison, so malformed numeric values cannot masquerade as null. */
function eventPayload(event: BagEvent): string {
  assertText(event.id, 'event ID')
  let fields: unknown[]
  switch (event.kind) {
    case 'saved-cup':
      assertSource(event.portionId)
      assertDose(event.doseMg)
      fields = [event.portionId, event.doseMg]
      break
    case 'correct-cup':
    case 'void-cup':
      assertText(event.cupId, 'cup ID')
      assertDose(event.expectedDoseMg)
      assertText(event.reason, 'reason')
      fields = [event.cupId, event.expectedDoseMg, event.reason]
      if (event.kind === 'correct-cup') {
        assertDose(event.doseMg)
        fields.push(event.doseMg)
      }
      break
    case 'loss':
      assertSource(event.portionId)
      assertMass(event.massMg)
      assertText(event.reason, 'reason')
      fields = [event.portionId, event.massMg, event.reason]
      break
    case 'adjust':
      assertSource(event.portionId)
      if (!Number.isSafeInteger(event.deltaMg) || event.deltaMg === 0) throw new Error('Invalid mass adjustment')
      assertText(event.reason, 'reason')
      fields = [event.portionId, event.deltaMg, event.reason]
      break
    case 'reconcile':
      assertSource(event.portionId)
      if (event.expectedRemainingMg !== null && !Number.isSafeInteger(event.expectedRemainingMg)) throw new Error('Invalid expected mass')
      assertMass(event.measuredMg, true)
      assertText(event.reason, 'reason')
      fields = [event.portionId, event.expectedRemainingMg, event.measuredMg, event.reason]
      break
    case 'freeze':
      assertText(event.portionId, 'portion ID')
      assertMass(event.massMg)
      assertTime(event.atMs)
      fields = [event.portionId, event.massMg, event.atMs]
      break
    case 'thaw':
      assertText(event.portionId, 'portion ID')
      assertTime(event.atMs)
      fields = [event.portionId, event.atMs]
      break
    default:
      throw new Error('Unknown bag event')
  }
  return JSON.stringify([event.kind, ...fields])
}

/**
 * Replay one bag's immutable event sequence. Conflicts reject the entire replay;
 * no sort by wall clock or last-writer-wins. Cross-tab and multi-device event
 * ordering/conflicts need an integration contract; this reducer does not solve it.
 * A known opening plus unknown consumption gives an upper bound, not an exact
 * balance. Freeze records a weighed transfer; it may proceed from unknown stock
 * unless it exceeds a known bound. Thaw needs a known, nonnegative portion.
 * Reconciliation replaces only the measured location's current balance. Earlier
 * cup corrections affect historical consumption, not stock already measured.
 * For an unmeasured thawed portion, later cup corrections accrue to free stock.
 * Re-freezing creates a fresh portion ID; original freeze/thaw remain in events.
 * Expected mass/dose checks are local ledger preconditions, not concurrency tokens.
 */
export function replayBagInventory(opening: BagOpening, events: readonly BagEvent[]): BagInventory {
  assertText(opening.bagId, 'bag ID')
  assertText(opening.beanId, 'bean ID')
  if (opening.initialMg !== null) assertMass(opening.initialMg, true)
  const free: Balance = { bounded: opening.initialMg !== null, knownMg: opening.initialMg ?? 0, unknownCount: 0 }
  const portions = new Map<string, Portion>()
  const cups = new Map<string, Cup>()
  const seen = new Map<string, string>()
  let knownCupConsumptionMg = 0
  let unknownCupCount = 0
  let lossMg = 0
  let manualDeltaMg = 0
  let reconciliationCount = 0

  function portion(id: string): Portion {
    const p = portions.get(id)
    if (!p) throw new Error('Unknown portion ID')
    return p
  }

  function source(id: string | null): Balance {
    if (id === null) return free
    const p = portion(id)
    if (p.thawedAtMs === null) return p
    throw new Error('Portion already thawed')
  }

  function exact(balance: Balance): number | null {
    return balance.bounded && balance.unknownCount === 0 ? balance.knownMg : null
  }

  function applyDose(balance: Balance | null, dose: number | null, sign: 1 | -1) {
    // sign +1 means consume, -1 means reverse the previously effective dose.
    if (dose === null) {
      if (balance) balance.unknownCount += sign
      unknownCupCount += sign
    } else {
      if (balance) balance.knownMg = checkedAdd(balance.knownMg, -sign * dose)
      knownCupConsumptionMg = checkedAdd(knownCupConsumptionMg, sign * dose)
    }
  }

  for (const event of events) {
    const payload = eventPayload(event)
    const previous = seen.get(event.id)
    if (previous !== undefined) {
      if (previous !== payload) throw new Error('Event ID conflict; use explicit correction')
      continue
    }
    seen.set(event.id, payload)
    switch (event.kind) {
      case 'saved-cup': {
        const balance = source(event.portionId)
        applyDose(balance, event.doseMg, 1)
        cups.set(event.id, { balance, doseMg: event.doseMg, voided: false })
        break
      }
      case 'correct-cup':
      case 'void-cup': {
        const cup = cups.get(event.cupId)
        if (!cup || cup.voided || cup.doseMg !== event.expectedDoseMg) throw new Error('Missing, voided or stale cup correction')
        const balance = cup.balance
        applyDose(balance, cup.doseMg, -1)
        if (event.kind === 'void-cup') { cup.voided = true; cup.balance = null }
        else {
          cup.doseMg = event.doseMg
          applyDose(balance, cup.doseMg, 1)
        }
        break
      }
      case 'loss': {
        const balance = source(event.portionId)
        balance.knownMg = checkedAdd(balance.knownMg, -event.massMg)
        lossMg = checkedAdd(lossMg, event.massMg)
        break
      }
      case 'adjust': {
        const balance = source(event.portionId)
        balance.knownMg = checkedAdd(balance.knownMg, event.deltaMg)
        manualDeltaMg = checkedAdd(manualDeltaMg, event.deltaMg)
        break
      }
      case 'reconcile': {
        const balance = source(event.portionId)
        if (exact(balance) !== event.expectedRemainingMg) throw new Error('stale measured stock; repeat reconciliation')
        // Measurement is an independent stock observation, not an inferred dose.
        // Old cup corrections still change historical totals, but not this balance.
        for (const cup of cups.values()) if (cup.balance === balance) cup.balance = null
        balance.bounded = true
        balance.knownMg = event.measuredMg
        balance.unknownCount = 0
        reconciliationCount += 1
        break
      }
      case 'freeze':
        if (portions.has(event.portionId)) throw new Error('Duplicate portion ID')
        if (free.bounded && event.massMg > free.knownMg) throw new Error('Not enough available free stock')
        free.knownMg = checkedAdd(free.knownMg, -event.massMg)
        portions.set(event.portionId, {
          id: event.portionId, bounded: true, knownMg: event.massMg, unknownCount: 0,
          frozenAtMs: event.atMs, thawedAtMs: null,
        })
        break
      case 'thaw': {
        const p = portion(event.portionId)
        if (p.thawedAtMs !== null) throw new Error('Portion already thawed')
        if (event.atMs < p.frozenAtMs) throw new Error('Thaw date precedes freeze')
        if (exact(p) === null) throw new Error('Cannot transfer unknown portion remainder')
        if (p.knownMg < 0) throw new Error('Correct negative portion before thawing')
        free.knownMg = checkedAdd(free.knownMg, p.knownMg)
        // Transfer remaining mass and any still-effective dose attribution.
        for (const cup of cups.values()) if (cup.balance === p) cup.balance = free
        p.knownMg = 0
        p.thawedAtMs = event.atMs
        break
      }
    }
  }

  const freeMg = exact(free)
  let remainingMg = freeMg
  let discrepancy = free.bounded && free.knownMg < 0
  const summaries = Array.from(portions.values(), p => {
    const portionMg = exact(p)
    remainingMg = remainingMg === null || portionMg === null ? null : checkedAdd(remainingMg, portionMg)
    discrepancy ||= p.bounded && p.knownMg < 0
    return {
      id: p.id, frozenAtMs: p.frozenAtMs, thawedAtMs: p.thawedAtMs,
      remainingMg: portionMg,
    }
  })
  return {
    bagId: opening.bagId, beanId: opening.beanId,
    remainingMg, freeMg,
    knownCupConsumptionMg, unknownCupCount, lossMg, manualDeltaMg, reconciliationCount, discrepancy,
    portions: summaries,
  }
}
