import { describe, expect, it } from 'vitest'
import { hostProgress, joinRoom, openRoom, recordProgress, roomClock, startRoom } from './roomWorkflow'
import type { RoomSetup, RoomWorkflow } from './roomWorkflow'

const setup: RoomSetup = { method:'sca-104-2024', lots:[' Кения ', 'Руанда'], target:2, protocolVersion:'test-v1',
  steps:[{ label:'Этап A', atSeconds:0 }, { label:'Этап B', atSeconds:5 }, { label:'Этап C', atSeconds:10 }] }
const ok = (result: ReturnType<typeof openRoom>): RoomWorkflow => {
  if (!result.ok) throw new Error(result.reason)
  return result.room
}
const lobby = () => ok(joinRoom(ok(joinRoom(ok(openRoom(setup)), 'private-a')), 'private-b'))
const running = () => ok(startRoom(lobby(), 100000))
describe('embedded room workflow', () => {
  it.each(['sca-103-2024','sca-104-2024','sca-2004'] as const)('retains the chosen %s and ordered lots', method => {
    const room = ok(openRoom({ ...setup, method }))
    expect(room.setup.method).toBe(method)
    expect(room.setup.lots).toEqual(['Кения','Руанда'])
  })
  it('rejects duplicate lots and phases without a deterministic order', () => {
    expect(openRoom({ ...setup, lots:[' Кения ', 'кения'] }).ok).toBe(false)
    expect(openRoom({ ...setup, steps:[...setup.steps].reverse() }).ok).toBe(false)
  })
  it('starts only when the target is present and existing guests can reconnect', () => {
    const one = ok(joinRoom(ok(openRoom(setup)), 'private-a'))
    expect(startRoom(one,100000)).toEqual({ ok:false,reason:'not-ready' })
    expect(joinRoom(lobby(),'private-c')).toEqual({ ok:false,reason:'full' })
    const room = running()
    expect(ok(joinRoom(room,'private-a'))).toBe(room)
    expect(joinRoom(room,'private-c')).toEqual({ ok:false,reason:'started' })
  })
  it('derives the same phase after reload and repeated host start does not reset time', () => {
    const room = running()
    const reloaded = JSON.parse(JSON.stringify(room))
    expect(ok(startRoom(room,105000))).toBe(room)
    expect(roomClock(reloaded,105000)).toEqual(roomClock(room,105000))
    expect(roomClock(room,105000)?.current.label).toBe('Этап B')
    expect(roomClock(room,111000)).toMatchObject({ elapsedSeconds:11, current:{label:'Этап C'},next:null })
  })
  it('shows progress without identities or evaluation values and keeps accepted cards submitted', () => {
    expect(recordProgress(running(),'private-a',1,true)).toEqual({ok:false,reason:'invalid'})
    const room = ok(recordProgress(ok(recordProgress(running(),'private-a',1,false)), 'private-b',2,true))
    expect(hostProgress(room)).toEqual({target:2,joined:2,submitted:1,people:[{number:1,completed:1,submitted:false},{number:2,completed:2,submitted:true}]})
    expect(recordProgress(room,'private-b',1,false)).toEqual({ok:false,reason:'submitted'})
  })
})

it('waits for the host at each guided step, persists its clock and rejects stale confirmations', async () => {
  const { advanceRoomStage } = await import('./roomWorkflow')
  const { cuppingProtocol } = await import('../../server/cuppingProtocol')
  const guided = ok(openRoom({...setup, ...cuppingProtocol('sca-104-2024')!}))
  const full = ok(joinRoom(ok(joinRoom(guided,'a')),'b'))
  const started = ok(startRoom(full,100_000))
  expect(roomClock(started,500_000)?.current.label).toBe('Сухой аромат')
  const poured = ok(advanceRoomStage(started,0,500_000))
  expect(advanceRoomStage(poured,0,501_000)).toEqual({ok:false,reason:'stale-stage'})
  expect(advanceRoomStage(poured,1,679_999)).toEqual({ok:false,reason:'stage-too-early'})
  const restored = JSON.parse(JSON.stringify(poured))
  expect(roomClock(restored,679_000)).toMatchObject({stageSeconds:179,nextInSeconds:1})
  const crust = ok(advanceRoomStage(restored,1,680_000))
  const cooling = ok(advanceRoomStage(crust,2,685_000))
  expect(roomClock(cooling,780_000)?.current.label).toBe('Остывание')
})
