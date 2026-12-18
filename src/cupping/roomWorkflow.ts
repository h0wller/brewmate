/** Pure shared-room workflow, not a transport or an authorization layer.
 * Only a server that has authenticated the caller may apply host/join actions. */
export type RoomMethod = 'sca-103-2024' | 'sca-104-2024' | 'sca-2004'
export type RoomStep = { label: string; atSeconds: number }
export type ManualRoomStep = {label:string; waitSeconds?:number; hint?:string}

export type RoomRoster = {
  method: RoomMethod
  lots: readonly string[]
  target: number
}
export type RoomSetup = RoomRoster & {
  protocolVersion: string
  steps: readonly RoomStep[]
  manualSteps?: readonly ManualRoomStep[]
}
type Member = { id: string; completed: number; submitted: boolean }
export type RoomWorkflow = {
  setup: RoomSetup
  members: readonly Member[]
  startedAt: number | null
  manualStage?: {index:number; at:number}
}
type Result = { ok: true; room: RoomWorkflow } | { ok: false; reason: 'invalid' | 'full' | 'started' | 'not-ready' | 'not-started' | 'not-member' | 'submitted' | 'stage-too-early' | 'stale-stage' }
const validClock = (n: number) => Number.isSafeInteger(n) && n >= 0
const wholeBetween = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max

export function normalizeRoomRoster(setup: RoomRoster): RoomRoster | null {
  const lots = setup.lots.map(lot => lot.trim())
  if (!['sca-103-2024', 'sca-104-2024', 'sca-2004'].includes(setup.method) ||
      !wholeBetween(setup.target, 2, 24) || !wholeBetween(lots.length, 1, 12) ||
      lots.some(lot => !lot || lot.length > 80) ||
      new Set(lots.map(lot => lot.toLocaleLowerCase('ru'))).size !== lots.length) return null
  return { method: setup.method, lots, target: setup.target }
}

export function openRoom(setup: RoomSetup): Result {
  const roster = normalizeRoomRoster(setup)
  if (!roster || !setup.protocolVersion.trim() || !setup.steps.length || setup.steps[0].atSeconds !== 0 ||
      setup.steps.some((step, index) => !step.label.trim() || !wholeBetween(step.atSeconds, 0, 86400) ||
        (index > 0 && step.atSeconds <= setup.steps[index - 1].atSeconds))) return { ok:false, reason:'invalid' }
  if (setup.manualSteps && (!setup.manualSteps.length || setup.manualSteps.some(step =>
    !step.label.trim() || !wholeBetween(step.waitSeconds ?? 0, 0, 86400)))) return {ok:false,reason:'invalid'}
  const manualSteps = setup.manualSteps?.map(step => ({...step}))
  return { ok:true, room: { setup: { ...setup, ...roster, steps: setup.steps.map(step => ({ ...step })), manualSteps }, members: [], startedAt: null } }
}

export function joinRoom(room: RoomWorkflow, id: string): Result {
  if (!id || id.length > 128) return { ok:false, reason:'invalid' }
  if (room.members.some(member => member.id === id)) return { ok:true, room }
  if (room.startedAt !== null) return { ok:false, reason:'started' }
  if (room.members.length >= room.setup.target) return { ok:false, reason:'full' }
  return { ok:true, room: { ...room, members: [...room.members, {id, completed:0, submitted:false}] } }
}

/** Server time in milliseconds. Repeated start never resets the shared clock. */
export function startRoom(room: RoomWorkflow, now: number): Result {
  if (room.startedAt !== null) return { ok:true, room }
  if (!validClock(now)) return { ok:false, reason:'invalid' }
  if (room.members.length !== room.setup.target) return { ok:false, reason:'not-ready' }
  return { ok:true, room: { ...room, startedAt:now,
    ...(room.setup.manualSteps ? {manualStage:{index:0,at:now}} : {}) } }
}

/** Submit flag must follow a confirmed, durably persisted card on the server. No scores accepted. */
export function recordProgress(room: RoomWorkflow, id: string, completed: number, submitted: boolean): Result {
  if (room.startedAt === null) return { ok:false, reason:'not-started' }
  const member = room.members.find(entry => entry.id === id)
  if (!member) return { ok:false, reason:'not-member' }
  if (!wholeBetween(completed, 0, room.setup.lots.length) ||
      (submitted && completed !== room.setup.lots.length)) return { ok:false, reason:'invalid' }
  if (member.submitted) return submitted ? { ok:true, room } : { ok:false, reason:'submitted' }
  return { ok:true, room: { ...room, members: room.members.map(entry => entry === member ? {id, completed, submitted} : entry) } }
}

export function advanceRoomStage(room:RoomWorkflow, expectedIndex:unknown, now:number):Result {
  const stage = room.manualStage
  const steps = room.setup.manualSteps
  if (!stage || !steps || !validClock(now)) return {ok:false,reason:'invalid'}
  if (expectedIndex !== stage.index || stage.index + 1 >= steps.length) return {ok:false,reason:'stale-stage'}
  if (now < stage.at + (steps[stage.index].waitSeconds ?? 0) * 1000)
    return {ok:false,reason:'stage-too-early'}
  return {ok:true,room:{...room,manualStage:{index:stage.index+1,at:now}}}
}

export function roomClock(room: RoomWorkflow, serverNow: number) {
  if (room.startedAt === null || !validClock(serverNow)) return null
  const elapsedSeconds = Math.max(0, Math.floor((serverNow - room.startedAt) / 1000))
  const stage = room.manualStage
  const manual = room.setup.manualSteps
  if (stage && manual) {
    const current = manual[stage.index]
    const next = manual[stage.index+1] ?? null
    const stageSeconds = Math.max(0, Math.floor((serverNow-stage.at)/1000))
    return {elapsedSeconds,stageSeconds,stageIndex:stage.index,nextInSeconds:Math.max(0,(current.waitSeconds ?? 0)-stageSeconds),
      current:{...current,atSeconds:Math.floor((stage.at-room.startedAt)/1000)},next:next ? {...next, atSeconds:0} : null}
  }
  const nextIndex = room.setup.steps.findIndex(step => step.atSeconds > elapsedSeconds)
  const current = room.setup.steps[nextIndex < 0 ? room.setup.steps.length - 1 : nextIndex - 1]
  const next = nextIndex < 0 ? null : room.setup.steps[nextIndex]
  return { elapsedSeconds, current: { ...current }, next: next ? { ...next } : null }
}

export function hostProgress(room: RoomWorkflow) {
  return {
    target: room.setup.target,
    joined: room.members.length,
    submitted: room.members.filter(member => member.submitted).length,
    people: room.members.map(({ completed, submitted }, index) => ({ number:index + 1, completed, submitted })),
  }
}
