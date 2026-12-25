/* First-bag photo and confirmation are in-memory until the explicit save.
   Keep the document alive through a service-worker update while they exist. */
const active = new Set<object>()
const listeners = new Set<() => void>()
export const hasFirstBagDraft = () => active.size > 0
export function setFirstBagActivity(owner: object, busy: boolean) {
  const before = hasFirstBagDraft()
  if (busy) active.add(owner)
  else active.delete(owner)
  if (before !== hasFirstBagDraft()) for (const listener of [...listeners]) listener()
}
export function subscribeFirstBagActivity(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
