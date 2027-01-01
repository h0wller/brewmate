import { afterEach, expect, it, vi } from 'vitest'
import { createRoom, RoomCreationError } from './roomClient'

const setup = {method:'sca-104-2024' as const,lots:['synthetic-lot'],target:2,hostTastes:true,participantName:'synthetic-host'}
const pending = 'bm-room-pending-create'
const slot = (id:string) => 'bm-room-session:'+id
function fixture() {
  const store = new Map<string,string>()
  vi.stubGlobal('localStorage',{
    getItem:(key:string)=>store.get(key)??null,
    setItem:(key:string,value:string)=>store.set(key,value),
    removeItem:(key:string)=>store.delete(key),
  })
  const requests:{id:string;key:string}[]=[]
  const navigations:boolean[]=[]
  vi.stubGlobal('fetch', async (_url:string,init:RequestInit)=>{
    const {creation,stageNavigation}=JSON.parse(String(init.body))
    requests.push(creation);navigations.push(stageNavigation===true)
    if(requests.length===1) throw new Error('interrupted')
    return Response.json({id:creation.id,hostKey:creation.key})
  })
  return {store,requests,navigations}
}
afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks()})

it('resumes a lost response using the same host slot and no raw pending setup or key',async()=>{
  const {store,requests,navigations}=fixture()
  await expect(createRoom(setup)).rejects.toThrow('interrupted')
  const raw=store.get(pending)!
  expect(Object.keys(JSON.parse(raw)).sort()).toEqual(['binding','id','setupHash','until'])
  expect([setup.participantName,setup.lots[0],requests[0].key].some(value=>raw.includes(value))).toBe(false)
  await createRoom(setup)
  expect(requests[0].id===requests[1].id && requests[0].key===requests[1].key).toBe(true)
  expect(store.has(pending)).toBe(false)
  expect(navigations).toEqual([true,true])
})

it.each(['missing','guest','changed','legacy missing','legacy changed'])('fails closed on a %s host slot',async mode=>{
  const {store,requests}=fixture()
  await expect(createRoom(setup)).rejects.toThrow('interrupted')
  const {id,key}=requests[0]
  if(mode.startsWith('legacy')) store.set(pending,JSON.stringify({id,key,setup:JSON.stringify(setup),until:Date.now()+60000}))
  if(mode.endsWith('missing')) store.delete(slot(id))
  else store.set(slot(id),JSON.stringify({kind:mode==='guest'?'guest':'host',key:mode==='guest'?key:'0'.repeat(32)}))
  const before=JSON.stringify([...store])
  await expect(createRoom(setup)).rejects.toBeInstanceOf(RoomCreationError)
  expect(requests.length).toBe(1)
  expect(JSON.stringify([...store])===before).toBe(true)
})

it('migrates matching legacy state before attempting a retry',async()=>{
  const {store,requests,navigations}=fixture()
  await expect(createRoom(setup)).rejects.toThrow('interrupted')
  const first=requests.pop()!
  store.set(pending,JSON.stringify({...first,setup:JSON.stringify(setup),until:Date.now()+60000}))
  await expect(createRoom(setup)).rejects.toThrow('interrupted')
  expect(requests[0].id===first.id && requests[0].key===first.key).toBe(true)
  expect(navigations).toEqual([true,false])
  expect(Object.keys(JSON.parse(store.get(pending)!)).sort()).toEqual(['binding','id','setupHash','until'])
})

it.each(['expired','different setup'])('keeps the previous host session when starting fresh for %s',async mode=>{
  const {store,requests}=fixture()
  await expect(createRoom(setup)).rejects.toThrow('interrupted')
  const previous=store.get(slot(requests[0].id))
  if(mode==='expired') vi.spyOn(Date,'now').mockReturnValue(Date.now()+4*60*60_000+1)
  await createRoom(mode==='expired'?setup:{...setup,target:3})
  expect(requests[1].id!==requests[0].id).toBe(true)
  expect(store.get(slot(requests[0].id))===previous).toBe(true)
})

it('does not start a second room if a concurrent reservation wins while hashing',async()=>{
  const {requests}=fixture()
  await Promise.allSettled([createRoom(setup),createRoom(setup)])
  expect(requests.length).toBe(1)
})

it('rolls back only a fresh host slot when the pending write fails',async()=>{
  const {store,requests}=fixture()
  await expect(createRoom(setup)).rejects.toThrow('interrupted')
  const before=JSON.stringify([...store])
  const write=localStorage.setItem
  vi.spyOn(localStorage,'setItem').mockImplementation((k,v)=>{
    if(k===pending) throw new Error('quota')
    write(k,v)
  })
  for(const target of [2,3]){
    await expect(createRoom({...setup,target})).rejects.toThrow('quota')
    expect(JSON.stringify([...store])===before).toBe(true)
  }
  expect(requests.length).toBe(1)
})
