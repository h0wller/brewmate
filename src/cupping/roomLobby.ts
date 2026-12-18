import { hostProgress, joinRoom, roomClock, startRoom, type RoomWorkflow } from './roomWorkflow.js'

/** Called on the server after resolving a capability. Never accept this role from JSON. */
export type LobbyActor = { role: 'host' } | { role: 'participant'; memberId: string }
export type LobbyAction = 'join' | 'start'

export function actOnLobby(room: RoomWorkflow, actor: LobbyActor, action: LobbyAction, now: number, expectedParticipants?:unknown) {
  if (action === 'join' && actor.role === 'participant') return joinRoom(room, actor.memberId)
  if (action === 'start' && actor.role === 'host') return startRoom(room, now, expectedParticipants)
  return { ok:false, reason:'forbidden' } as const
}

/** Separate network projections. Persistence keeps capabilities outside the public view. */
export function lobbyView(room: RoomWorkflow, actor: LobbyActor, now: number) {
  const phase = room.startedAt === null ? 'waiting' : 'running'
  const own = actor.role === 'participant'
    ? room.members.find(member => member.id === actor.memberId)
    : undefined
  return {
    phase,
    method:room.setup.method,
    lots:[...room.setup.lots],
    joined:room.members.length,
    target:room.setup.target,
    startedAt:room.startedAt,
    clock:roomClock(room, now),
    ...(actor.role === 'host' ? { progress:hostProgress(room) } : {
      joinedAsParticipant:Boolean(own),
      submitted:own?.submitted ?? false,
    }),
  }
}
