// A failed local note and a queued cup deletion must outlive a service-worker
// controller change, independently of any measurement draft on that cup.
export type JournalCupActivity = 'note' | 'deletion'
const active = new Map<object, JournalCupActivity>()
const listeners = new Set<() => void>()

export function getJournalCupActivity(): JournalCupActivity | null {
  let note = false
  for (const activity of active.values()) {
    if (activity === 'deletion') return 'deletion'
    note = true
  }
  return note ? 'note' : null
}

export function setJournalCupActivity(owner: object, activity: JournalCupActivity | null) {
  const before = getJournalCupActivity()
  if (activity) active.set(owner, activity)
  else active.delete(owner)
  if (before !== getJournalCupActivity()) for (const listener of [...listeners]) listener()
}

export function subscribeJournalCupActivity(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
