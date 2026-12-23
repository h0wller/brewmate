const activeRooms = new Set<object>()
const listeners = new Set<() => void>()

export const hasRoomActivity = () => activeRooms.size > 0
export function setRoomActivity(owner:object, active:boolean) {
  const before = hasRoomActivity()
  if (active) activeRooms.add(owner)
  else activeRooms.delete(owner)
  if (before !== hasRoomActivity()) for (const listener of [...listeners]) listener()
}
export function subscribeRoomActivity(listener:() => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

// Only the mounted room may veto leaving it. A route change must not discard
// pending or failed local writes just because it stays inside the same document.
let exitGuard: (() => boolean) | undefined
export function registerRoomExitGuard(guard:() => boolean) {
  exitGuard = guard
  return () => { if (exitGuard === guard) exitGuard = undefined }
}
export const canLeaveRoom = () => exitGuard?.() ?? true
