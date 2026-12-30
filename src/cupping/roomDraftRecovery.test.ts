import { afterEach, describe, expect, it, vi } from 'vitest'
import { blankCva } from './cva'
import { collectClosedRoomDrafts, isExpiredRoom, isUnsubmittedRoom, readSavedRoomDraft } from './roomDraftRecovery'
import { roomCredential } from './roomClient'

const A='a'.repeat(32)
const B='b'.repeat(32)
const C='c'.repeat(32)
const D='d'.repeat(32)
const raw=JSON.stringify([{...blankCva(),id:'1',name:'Кения',affectiveNotes:'Мой черновик',futureNote:{preserve:true}}],null,2)
const credential=JSON.stringify({kind:'guest',key:'f'.repeat(32)})

function stub(initial:Record<string,string>) {
  const values = new Map(Object.entries(initial))
  vi.stubGlobal('localStorage',{
    get length(){return values.size},
    key:(i:number)=>[...values.keys()][i] ?? null,
    getItem:(k:string)=>values.get(k) ?? null,
    setItem:(k:string,v:string)=>values.set(k,v),
  })
  return values
}

afterEach(()=>vi.unstubAllGlobals())

describe('local expired room draft recovery',()=>{
  it('retains exact bytes and optional future note fields, checking local room slot and known roster',()=>{
    const values=stub({['bm-room-session:'+A]:credential,['bm-room-draft:'+A]:raw,['bm-room-ended:'+A]:'expired'})
    const before=[...values]
    expect(isExpiredRoom(A)).toBe(true)
    expect(readSavedRoomDraft(A,['Кения'])).toEqual({raw,names:['Кения']})
    expect(readSavedRoomDraft(A,['Руанда'])).toBeUndefined()
    expect(readSavedRoomDraft(A,['Кения','Руанда'])).toBeUndefined()
    expect(readSavedRoomDraft(B)).toBeUndefined()
    expect([...values]).toEqual(before)
  })
  it('lists only confirmed expired valid local-room drafts, not an active room, orphan or cancelled room',()=>{
    stub({['bm-room-session:'+A]:credential,['bm-room-draft:'+A]:raw,['bm-room-ended:'+A]:'expired',
      ['bm-room-session:'+B]:credential,['bm-room-draft:'+B]:raw,['bm-room-ended:'+B]:'cancelled',
      ['bm-room-draft:'+C]:raw,['bm-room-ended:'+C]:'expired',
      ['bm-room-session:'+D]:JSON.stringify({kind:'host',key:'f'.repeat(32)}),['bm-room-draft:'+D]:raw,['bm-room-ended:'+D]:'expired'})
    expect(collectClosedRoomDrafts()).toEqual([{id:A,names:['Кения'],reason:'expired'}])
    expect(isExpiredRoom(B)).toBe(false)
    expect(isExpiredRoom(C)).toBe(false)
    expect(isExpiredRoom(D)).toBe(false)
    expect(readSavedRoomDraft(D)).toBeUndefined()
  })
  it('fails closed without inventing a session, replacing malformed bytes or reconstructing a card',()=>{
    const values=stub({['bm-room-draft:'+A]:raw,['bm-room-ended:'+A]:'expired',
      ['bm-room-session:'+B]:credential,['bm-room-draft:'+B]:'{broken',['bm-room-ended:'+B]:'expired',
      ['bm-room-session:'+C]:credential,['bm-room-draft:'+C]:raw.replace('"id": "1"','"id": "9"'),['bm-room-ended:'+C]:'expired'})
    const before=[...values]
    expect(()=>roomCredential(A)).toThrow('Черновик не изменён')
    expect(readSavedRoomDraft(A)).toBeUndefined()
    expect(readSavedRoomDraft(B)).toBeUndefined()
    expect(readSavedRoomDraft(C)).toBeUndefined()
    expect(collectClosedRoomDrafts()).toEqual([])
    expect([...values]).toEqual(before)
  })
})

it('direct terminal recovery applies only to the exact known unsubmitted guest room',()=>{
  const values=stub({['bm-room-session:'+A]:credential,['bm-room-draft:'+A]:raw,['bm-room-ended:'+A]:'unsubmitted',
    ['bm-room-session:'+B]:credential,['bm-room-draft:'+B]:raw,['bm-room-ended:'+B]:'cancelled',
    ['bm-room-draft:'+C]:raw,['bm-room-ended:'+C]:'unsubmitted',
    ['bm-room-session:'+D]:JSON.stringify({kind:'host',key:'f'.repeat(32)}),['bm-room-draft:'+D]:raw,['bm-room-ended:'+D]:'unsubmitted'})
  expect(isUnsubmittedRoom(A)).toBe(true)
  expect(isUnsubmittedRoom(B)).toBe(false);expect(isUnsubmittedRoom(C)).toBe(false);expect(isUnsubmittedRoom(D)).toBe(false)
  expect(isUnsubmittedRoom('invalid')).toBe(false)
  expect(readSavedRoomDraft(A)?.raw).toBe(raw)
  expect(collectClosedRoomDrafts()).toEqual([{id:A,names:['Кения'],reason:'unsubmitted'}])
  expect(values.get('bm-room-draft:'+A)).toBe(raw)
})
