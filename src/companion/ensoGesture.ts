/** Visual response only. The native launcher always performs its existing action. */
export type EnsoGesture = { epoch: number; kind: 'hello' | 'playful'; count: number; burstAt: number; lockUntil: number }
export const initialEnsoGesture: EnsoGesture = { epoch: 0, kind: 'hello', count: 0, burstAt: -Infinity, lockUntil: -Infinity }
export function nextEnsoGesture(previous: EnsoGesture, now: number): EnsoGesture {
  if (!Number.isFinite(now) || now < previous.lockUntil) return previous
  const inBurst = now >= previous.burstAt && now - previous.burstAt < 950
  const count = inBurst ? previous.count + 1 : 1
  if (count >= 3) return { epoch: previous.epoch + 1, kind: 'playful', count: 0, burstAt: -Infinity, lockUntil: now + 1700 }
  return { epoch: previous.epoch + 1, kind: 'hello', count, burstAt: inBurst ? previous.burstAt : now, lockUntil: -Infinity }
}

/** Bounded eye movement for a viewport point; coordinates are never persisted. */
export function ensoGaze(x: number, y: number, cx: number, cy: number) {
  if (![x, y, cx, cy].every(Number.isFinite)) return { x: 0, y: 0 }
  const dx = x - cx, dy = y - cy
  const distance = Math.hypot(dx, dy)
  if (!Number.isFinite(distance)) return { x: 0, y: 0 }
  const range = Math.max(45, distance)
  return { x: 3.2 * dx / range, y: 2.6 * dy / range }
}
