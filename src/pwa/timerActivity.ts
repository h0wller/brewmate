import type { TimerStatus } from '../wakeLock'

const activeTimers = new Set<object>()
const listeners = new Set<() => void>()

export function protectsBrewTimerSession(status: TimerStatus): boolean {
  return status === 'run' || status === 'pause' || status === 'done'
}

export function isBrewTimerActive(): boolean {
  return activeTimers.size > 0
}

export function setBrewTimerActivity(owner: object, active: boolean): void {
  const wasActive = isBrewTimerActive()
  if (active) activeTimers.add(owner)
  else activeTimers.delete(owner)

  if (wasActive === isBrewTimerActive()) return
  for (const listener of [...listeners]) listener()
}

export function subscribeBrewTimerActivity(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
