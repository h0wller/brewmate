const activeDrafts = new Set<object>()
const listeners = new Set<() => void>()

export const hasMeasurementDraft = () => activeDrafts.size > 0

export function setMeasurementDraftActive(owner: object, active: boolean) {
  const before = hasMeasurementDraft()
  if (active) activeDrafts.add(owner)
  else activeDrafts.delete(owner)
  if (before !== hasMeasurementDraft()) for (const listener of [...listeners]) listener()
}

export function subscribeMeasurementDraft(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
