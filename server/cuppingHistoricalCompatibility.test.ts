import { afterEach, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { transpileModule, ModuleKind, ScriptTarget } from 'typescript'
import { cuppingDeployment } from './cuppingDeployment'
import type { LobbyRecord } from './cuppingLobby'

type LegacyClient = {
  createRoom(roster: {method:'sca-104-2024'; lots:string[]; target:number}, organizerCode:string): Promise<string>
  roomCredential(id:string): {kind:'host'|'guest'; key:string}
  fetchRoom(id:string,key:string): Promise<Record<string,unknown>>
  roomCommand(id:string,key:string,action:string,cards?:unknown[],stageIndex?:number,partialConfirmed?:boolean,method?:'sca-104-2024',expectedParticipants?:number,expectedReady?:number): Promise<Record<string,unknown>>
}
const legacySources = {
  '74591675c8af0220387d644760b40e124cf5be30':'1484da3614cb6c8f8744a8f00f6c8b12b228ff51b6f30767a05d70d351b528b0',
  '75d875b2c99f5cfa9972284b858f071a1bd18729':'a2288e97bc8fd1cc3e00c1eea489b63907bd73f59bc2da76fdbf974dae120e5a',
} as const
type Revision = keyof typeof legacySources
const plain = '74591675c8af0220387d644760b40e124cf5be30'
const ready = '75d875b2c99f5cfa9972284b858f071a1bd18729'

async function historicalClient(revision:Revision):Promise<LegacyClient> {
  const bytes = readFileSync(new URL('./fixtures/cupping-legacy/'+revision+'.ts.txt',import.meta.url))
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(legacySources[revision])
  // Only type imports exist in both pinned sources; transpile unchanged bytes.
  const source = bytes.toString('utf8')
  expect(source.match(/^import.*$/gm)).toEqual([
    "import type { RoomRoster, RoomStep } from './roomWorkflow'",
    "import type { RoomCvaDraft } from './RoomCvaBallot'",
  ])
  const { outputText } = transpileModule(source,{compilerOptions:{module:ModuleKind.ESNext,target:ScriptTarget.ES2022}})
  expect(outputText).not.toMatch(/^import\s/m)
  const url = 'data:text/javascript;base64,'+Buffer.from(outputText).toString('base64')
  return import(/* @vite-ignore */ url)
}

const origin = 'https://brewmate.example'
const env = { CUPPING_ENABLED:'1', VERCEL_ENV:'production', CUPPING_APP_ORIGIN:origin,
  CUPPING_ROOM_DB_URL:'https://'+'a'.repeat(20)+'.supabase.co',
  CUPPING_ROOM_PUBLISHABLE_KEY:'sb_publishable_TEST_ONLY', CUPPING_ROOM_RPC_TOKEN:'b'.repeat(64),
}
const organizer = 'c'.repeat(64)
const a='d'.repeat(32), b='e'.repeat(32)
const setup={method:'sca-104-2024' as const,lots:['Кения','Руанда'],target:2}
const card = (score:number) => ({quality:Array(8).fill(score),uneven:Array(5).fill(false),defective:Array(5).fill(false),defect:'',reviewed:true})
const cards = [card(5),card(6)]
type Row={version:number;state:LobbyRecord}

function fixture(){
  let now=10_000
  let row:Row|undefined
  let rowId:string|undefined
  const memory=new Map<string,string>()
  vi.stubGlobal('localStorage',{
    getItem:(key:string)=>memory.get(key)??null,
    setItem:(key:string,value:string)=>memory.set(key,value),
    removeItem:(key:string)=>memory.delete(key),
  })
  // No network: actual deployment rewrite/HTTP/auth and RPC store, in-memory CAS transport.
  const rpc:typeof fetch=async (url,init)=>{
    const target=String(url)
    expect(target.startsWith(env.CUPPING_ROOM_DB_URL+'/rest/v1/rpc/bm_cupping_v1_')).toBe(true)
    const action=target.split('_').at(-1)
    const args=JSON.parse(String(init?.body))
    expect(args.p_token).toBe(env.CUPPING_ROOM_RPC_TOKEN)
    if(action==='read')return Response.json(rowId===args.p_id?row:null)
    if(action==='create'){
      if(row)return Response.json(false)
      rowId=args.p_id
      row=JSON.parse(JSON.stringify({version:1,state:args.p_state}))
      return Response.json(true)
    }
    expect(action).toBe('replace')
    if(!row||rowId!==args.p_id||row.version!==args.p_version)return Response.json(false)
    row=JSON.parse(JSON.stringify({version:row.version+1,state:args.p_state}))
    return Response.json(true)
  }
  let handler=cuppingDeployment(env,rpc,()=>now)
  const replies:{path:string;status:number;body:unknown;readiness:string|null}[]=[]
  vi.stubGlobal('fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
    expect(typeof input).toBe('string')
    const url=new URL(String(input),origin)
    expect(url.origin).toBe(origin)
    expect(url.pathname).toBe('/api/cupping-room')
    const headers=new Headers(init?.headers)
    if(init?.method==='POST')headers.set('origin',origin)
    const response=await handler(new Request(url,{...init,headers}))
    replies.push({path:url.searchParams.get('path')??'',status:response.status,body:await response.clone().json(),readiness:headers.get('x-bm-stage-ready')})
    return response
  })
  return {memory,replies,last:()=>replies.at(-1),state:()=>row!.state,raw:()=>JSON.stringify(row),
    restore:()=>{row=JSON.parse(JSON.stringify(row));handler=cuppingDeployment(env,rpc,()=>now)},
    advanceClock:()=>{now+=180_000},
  }
}
afterEach(()=>vi.unstubAllGlobals())

async function open(client:LegacyClient,f:ReturnType<typeof fixture>){
  const id=await client.createRoom(setup,organizer)
  const host=client.roomCredential(id).key
  expect(f.last()).toMatchObject({status:201})
  await client.roomCommand(id,a,'join')
  await client.roomCommand(id,b,'join')
  expect(f.last()).toMatchObject({status:200})
  expect(await client.roomCommand(id,host,'start')).toMatchObject({phase:'running',canSubmit:false})
  return {id,host}
}
async function advance(client:LegacyClient,f:ReturnType<typeof fixture>,id:string,host:string,end:number){
  for(let stage=0;stage<end;stage++){
    if(stage===1)f.advanceClock()
    expect(await client.roomCommand(id,host,'advance',undefined,stage)).toMatchObject({clock:{stageIndex:stage+1}})
    expect(f.last()).toMatchObject({status:200})
  }
}

test('74591675 historical SCA-104 client opens a legacy JSON room; no early submit or premature reveal',async()=>{
  const f=fixture(),client=await historicalClient(plain)
  const id=await client.createRoom(setup,organizer),host=client.roomCredential(id).key
  // Synthetic persisted old-shape room, predating submitFromStage and stageReady.
  // The actual 74591675 client is unmodified; no historical server is claimed here.
  expect(f.state()).not.toHaveProperty('stageReady')
  delete f.state().workflow.setup.submitFromStage
  f.restore()
  expect(f.state().workflow.setup).not.toHaveProperty('submitFromStage')
  await client.roomCommand(id,a,'join');expect(f.last()).toMatchObject({status:200,readiness:null})
  await client.roomCommand(id,b,'join');expect(f.last()).toMatchObject({status:200,readiness:null})
  expect(await client.roomCommand(id,host,'start')).toMatchObject({phase:'running',canSubmit:false})
  const early=f.raw()
  await expect(client.roomCommand(id,a,'submit',cards)).rejects.toThrow()
  expect(f.last()).toMatchObject({status:409,body:{code:'submission-not-open'}})
  expect(f.raw()).toBe(early)
  expect(await client.fetchRoom(id,a)).not.toHaveProperty('results')
  await advance(client,f,id,host,6)
  expect(await client.fetchRoom(id,a)).toMatchObject({canSubmit:true})
  expect(await client.roomCommand(id,a,'submit',cards)).toMatchObject({submitted:true})
  const incomplete=f.raw()
  await expect(client.roomCommand(id,host,'reveal')).rejects.toThrow()
  expect(f.last()).toMatchObject({status:409})
  expect(f.raw()).toBe(incomplete)
  await client.roomCommand(id,b,'submit',cards)
  for(const key of [host,a,b])expect(await client.fetchRoom(id,key)).not.toHaveProperty('results')
  expect(await client.roomCommand(id,host,'reveal')).toMatchObject({revealed:true,results:[{name:'Кения',count:2},{name:'Руанда',count:2}]})
  expect(await client.fetchRoom(id,b)).toHaveProperty('results')
})

test('75d875b2 historical readiness client restores JSON and cannot advance before participants are ready',async()=>{
  const f=fixture(),client=await historicalClient(ready),{id,host}=await open(client,f)
  expect(f.state().stageReady).toEqual([])
  expect(f.state()).not.toHaveProperty('cancelled')
  expect(f.state()).not.toHaveProperty('cancelledAt')
  await advance(client,f,id,host,4)
  f.restore()
  expect(await client.fetchRoom(id,host)).toMatchObject({stageReadiness:{stageIndex:4,ready:0}})
  const before=f.raw()
  await expect(client.roomCommand(id,host,'advance',undefined,4)).rejects.toThrow(/готовы/)
  expect(f.last()).toMatchObject({status:409,body:{code:'stage-not-ready'}})
  expect(f.raw()).toBe(before)
  await client.roomCommand(id,a,'ready',undefined,4,true)
  expect(await client.fetchRoom(id,host)).toMatchObject({stageReadiness:{ready:1}})
  await expect(client.roomCommand(id,host,'advance',undefined,4)).rejects.toThrow(/готовы/)
  expect(f.last()).toMatchObject({status:409,body:{code:'stage-not-ready'}})
  await client.roomCommand(id,b,'ready',undefined,4,true)
  expect(await client.roomCommand(id,host,'advance',undefined,4)).toMatchObject({clock:{stageIndex:5},stageReadiness:{ready:0}})
})

test('75d875b2 historical commands refuse a cancelled room without rewriting stored draft bytes',async()=>{
  const f=fixture(),client=await historicalClient(ready),{id,host}=await open(client,f)
  await advance(client,f,id,host,4)
  const draftKey='bm-room-draft:'+id
  const ownDraft=' [ {"id":"own-card","name":"Кения","quality":[5,null],"futureOpaque":{"a":1}} ] '
  f.memory.set(draftKey,ownDraft)
  // Historical client has no cancel action; issue the current host HTTP command on the same boundary.
  expect(f.state()).not.toHaveProperty('cancelled')
  const cancelled=await fetch('/api/cupping-room?path='+encodeURIComponent('/rooms/'+id+'/cancel'),{method:'POST',headers:{authorization:'Bearer '+host}})
  expect(cancelled.status).toBe(200)
  expect(await cancelled.json()).toMatchObject({cancelled:true,canSubmit:false})
  f.restore()
  const closed=f.raw()
  await expect(client.roomCommand(id,a,'submit',cards)).rejects.toThrow(/завершён/)
  expect(f.last()).toMatchObject({status:409,body:{code:'room-closed'}})
  await expect(client.roomCommand(id,host,'reveal')).rejects.toThrow(/завершён/)
  expect(f.last()).toMatchObject({status:409,body:{code:'room-closed'}})
  await expect(client.roomCommand(id,a,'ready',undefined,4,true)).rejects.toThrow(/завершён/)
  expect(f.last()).toMatchObject({status:409,body:{code:'room-closed'}})
  const view=await client.fetchRoom(id,a)
  expect(view).toMatchObject({cancelled:true,canSubmit:false})
  expect(view).not.toHaveProperty('results')
  expect(f.raw()).toBe(closed)
  // Transport-level guarantee only: not a rendered old RoomLobbyView/draft lifecycle test.
  expect(f.memory.get(draftKey)).toBe(ownDraft)
})
