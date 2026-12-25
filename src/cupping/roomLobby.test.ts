import { describe, expect, it } from 'vitest'
import { parseRoute, shellSectionOf } from '../route'
import { roomInvite, readRoomInvite } from './roomInvite'
import { actOnLobby, lobbyView, type LobbyActor } from './roomLobby'
import { openRoom } from './roomWorkflow'

const create = () => {
  const result = openRoom({ method:'sca-104-2024', lots:['Кения', 'Руанда'], target:2,
    protocolVersion:'test', steps:[{ label:'Этап 1', atSeconds:0 }, { label:'Этап 2', atSeconds:10 }] })
  if (!result.ok) throw new Error(result.reason)
  return result.room
}
const host: LobbyActor = { role:'host' }
const first: LobbyActor = { role:'participant', memberId:'first-internal' }
const second: LobbyActor = { role:'participant', memberId:'second-internal' }

describe('room lobby boundaries', () => {
  it('reads only canonical same-origin invitation URLs, never bare tokens or unrelated URLs', () => {
    const origin = 'https://brewmate.example'
    const id = 'ab'.repeat(16)
    const invite=roomInvite(origin,id)
    expect(readRoomInvite(origin,invite)).toBe(id)
    expect(readRoomInvite(origin,' '+invite+' ')).toBe(id)
    for (const other of [id, invite+'/extra', invite+'?extra', origin+'/?x=1#/cupping-room/'+id,
      'https://other.example/#/cupping-room/'+id, origin+'/#/pair/'+id+'/'+id,
      origin+'/other#/cupping-room/'+id]) expect(readRoomInvite(origin,other)).toBeNull()
  })

  it('creates an invite on the app route with only the public room id', () => {
    const id = 'ab'.repeat(16)
    const url = new URL(roomInvite('https://brewmate.example', id))
    expect(url.search).toBe('')
    expect(url.hash).toBe('#/cupping-room/' + id)
    expect(parseRoute(url.hash)).toEqual({ name:'cupping-room', id })
    expect(shellSectionOf(parseRoute(url.hash))).toBe('lab')
    expect(parseRoute(url.hash + '/anything')).toEqual({ name:'cupping' })
    expect(() => roomInvite('https://example.test?host=private', id)).toThrow()
    expect(() => roomInvite('https://example.test', id + '?secret=private')).toThrow()
  })

  it('separates participant join and host start, and projects the same stage without leaking identifiers', () => {
    const room = create()
    expect(actOnLobby(room, host, 'join', 20_000)).toEqual({ ok:false,reason:'forbidden' })
    expect(actOnLobby(room, first, 'start', 20_000)).toEqual({ ok:false,reason:'forbidden' })
    const joined = actOnLobby(room, first, 'join', 20_000)
    if (!joined.ok) throw new Error(joined.reason)
    expect(actOnLobby(joined.room, host, 'start', 20_000)).toEqual({ ok:false,reason:'not-ready' })
    const full = actOnLobby(joined.room, second, 'join', 20_000)
    if (!full.ok) throw new Error(full.reason)
    const running = actOnLobby(full.room, host, 'start', 30_000)
    if (!running.ok) throw new Error(running.reason)
    const restored = JSON.parse(JSON.stringify(running.room))
    const hostView = lobbyView(restored, host, 45_000)
    const guestView = lobbyView(restored, first, 45_000)
    expect(hostView).toMatchObject({ phase:'running', startedAt:30_000, progress:{joined:2,submitted:0} })
    expect(guestView).toMatchObject({ joinedAsParticipant:true, submitted:false })
    expect(guestView).not.toHaveProperty('progress')
    expect(guestView.clock).toEqual(hostView.clock)
    expect(guestView.clock?.current.label).toBe('Этап 2')
    expect(JSON.stringify({ hostView, guestView })).not.toContain('internal')
  })
})
