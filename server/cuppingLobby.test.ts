import { expect, it } from 'vitest'
import { createCuppingLobbyService } from './cuppingLobby'
import { cuppingProtocol } from './cuppingProtocol'
import { lobbyRpcStore } from './cuppingLobbyRpc'

const id = 'a'.repeat(32)
const hostKey = 'b'.repeat(32)
const a = 'c'.repeat(32)
const b = 'd'.repeat(32)
const setup = { method:'sca-104-2024', lots:[' Кения ', 'Руанда'], target:2 }
function fixture(protocol?: typeof cuppingProtocol) {
  let time = 10_000
  let row: { version: number; state: unknown } | null = null
  let conflicts = 0
  const keys = [id, hostKey]
  const store = lobbyRpcStore(async (action,args) => {
    if (action === 'read') return structuredClone(row)
    if (action === 'create') {
      if (row) return false
      row = { version:1, state:structuredClone(args.p_state) }
      return true
    }
    if (!row || row.version !== args.p_version) { conflicts++; return false }
    row = { version:row.version + 1, state:structuredClone(args.p_state) }
    return true
  })
  const restart = () => createCuppingLobbyService({ store, now:() => time,
    newToken:() => keys.shift() ?? 'e'.repeat(32),
    getProtocol:protocol ?? (method => method === 'sca-104-2024' ? {
      protocolVersion:'qa-only', steps:[{ label:'Этап A', atSeconds:0 },{ label:'Этап B', atSeconds:5 }],
    } : undefined),
  })
  return { api:restart(), restart, setTime:(value:number) => { time = value },
    record:() => row, conflictCount:() => conflicts,
    loadLegacy:() => { row = { version:7, state:{ host:'old', lots:[], expiresAt:9e7 } } },
  }
}
it('authorizes creation and selection of a verified protocol at the server boundary', async () => {
  const { api,record } = fixture()
  expect((await api.create(setup,false)).status).toBe(403)
  expect((await api.create({...setup, protocolVersion:'client', lots:[null]},true)).status).toBe(422)
  expect((await api.create({...setup, method:'sca-103-2024'},true)).status).toBe(422)
  expect(record()).toBeNull()
  expect(await api.create({...setup, protocolVersion:'client'},true)).toEqual({status:201,body:{id,hostKey}})
  expect(JSON.stringify(record())).not.toContain(hostKey)
  expect(record()?.state).toMatchObject({ workflow:{setup:{protocolVersion:'qa-only',lots:['Кения','Руанда']}} })
})
it('keeps concurrent joins, restores the common start after restart and never returns private keys', async () => {
  const f = fixture()
  await f.api.create(setup,true)
  expect(await f.api.room(id,a,'start')).toMatchObject({status:403})
  expect(await f.api.room(id,hostKey,'start')).toMatchObject({status:409})
  const [first,second] = await Promise.all([f.api.room(id,a,'join'),f.api.room(id,b,'join')])
  expect(first.status).toBe(200)
  expect(second.status).toBe(200)
  expect(f.conflictCount()).toBe(1)
  expect(await f.api.room(id,a,'join')).toMatchObject({body:{joined:2,joinedAsParticipant:true}})
  expect(await f.api.room(id,hostKey,'start')).toMatchObject({body:{phase:'running',startedAt:10_000}})
  f.setTime(16_000)
  const restored = f.restart()
  const host = await restored.room(id,hostKey,'start')
  const guest = await restored.room(id,b,'read')
  expect(host.body).toMatchObject({startedAt:10_000,clock:{current:{label:'Этап B'}},progress:{joined:2}})
  expect(guest.body).toMatchObject({startedAt:10_000,clock:{current:{label:'Этап B'}},joinedAsParticipant:true})
  expect(guest.body).not.toHaveProperty('progress')
  expect(JSON.stringify([host,guest])).not.toContain(hostKey)
  expect(JSON.stringify([host,guest])).not.toContain(a)
  f.setTime(20_000_000)
  expect(await f.api.room(id,hostKey,'read')).toMatchObject({status:404})
})
it('keeps pilot records untouched', async () => {
  const f = fixture()
  f.loadLegacy()
  const before = structuredClone(f.record())
  expect(await f.api.room(id,a,'join')).toMatchObject({status:404})
  expect(f.record()).toEqual(before)
})

it('accepts setup and rejoins over a same-origin HTTP boundary with no keys in routes', async () => {
  const { cuppingLobbyHttp } = await import('./cuppingLobbyHttp')
  const origin = 'https://brewmate.example'
  const f = fixture()
  const http = cuppingLobbyHttp({service:f.api,origin, authorizeHost:async request => request.headers.get('x-qa-host') === 'test-only'})
  const path = '/api/cupping/rooms'
  const create = (headers: Record<string,string>) => http(new Request(origin + path, {
    method:'POST', headers:{ 'content-type':'application/json',...headers },body:JSON.stringify(setup),
  }))
  expect((await create({origin})).status).toBe(403)
  const response = await create({origin,'x-qa-host':'test-only'})
  expect(response.status).toBe(201)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(await response.json()).toEqual({id,hostKey})
  const joined = await http(new Request(origin + path + '/' + id + '/join', {
    method:'POST', headers:{origin, authorization:'Bearer ' + a},
  }))
  expect(await joined.json()).toMatchObject({joined:1,joinedAsParticipant:true})
  const again = await http(new Request(origin + path + '/' + id, {headers:{authorization:'Bearer ' + a}}))
  expect(await again.json()).toMatchObject({joined:1,joinedAsParticipant:true})
  expect((await http(new Request(origin + path + '/' + id + '?key=' + a))).status).toBe(404)
})

it('accepts each scorecard once and only releases aggregate results after the host closes the room', async () => {
  const { api } = fixture()
  await api.create(setup,true)
  await Promise.all([api.room(id,a,'join'),api.room(id,b,'join')])
  await api.room(id,hostKey,'start')
  const card = (score:number) => ({quality:Array(8).fill(score),uneven:Array(5).fill(false),defective:Array(5).fill(false),defect:'',reviewed:true})
  const cards = [card(5),card(6)]
  expect((await api.room(id,a,'submit',cards)).status).toBe(200)
  expect((await api.room(id,a,'submit',cards)).status).toBe(200)
  expect((await api.room(id,a,'submit',[card(7),card(6)])).status).toBe(409)
  expect(await api.room(id,hostKey,'reveal')).toMatchObject({status:409})
  expect((await api.room(id,hostKey,'read')).body).not.toHaveProperty('results')
  expect((await api.room(id,b,'submit',[card(7),card(6)])).status).toBe(200)
  expect((await api.room(id,a,'reveal')).status).toBe(403)
  const revealed = await api.room(id,hostKey,'reveal')
  expect(revealed).toMatchObject({status:200,body:{results:[{name:'Кения',count:2,spread:10.5},{name:'Руанда',count:2,spread:0}]}})
  expect((await api.room(id,b,'read')).body).toHaveProperty('results')
  expect((await api.room(id,'e'.repeat(32),'read')).body).not.toHaveProperty('results')
})

it('rejects incomplete or wrong-method CVA-104 ballots atomically before a partial group reveal', async () => {
  const { api,record } = fixture()
  const third = '1'.repeat(32)
  const pending = '2'.repeat(32)
  expect((await api.create({...setup,target:4},true)).status).toBe(201)
  for (const key of [a,b,third,pending]) expect((await api.room(id,key,'join')).status).toBe(200)
  expect((await api.room(id,hostKey,'start')).status).toBe(200)
  const card = (first:number) => ({quality:[first,5,5,5,5,5,5,5],uneven:Array(5).fill(false),defective:Array(5).fill(false),defect:'',reviewed:true})
  const defective = {...card(5),uneven:[true,true,false,false,false],defective:[true,false,false,false,false],defect:'phenolic'}
  const descriptive = {intensity:Array(7).fill(4),tags:[[],[],[],[]],tagGroupsReviewed:[true,true,true,true]}
  const before = structuredClone(record())
  for (const invalid of [
    [card(5)], [card(5),card(5),card(5)],
    [card(5),{...card(5),reviewed:false}], [card(5),{...card(5),reviewed:null}],
    [card(5),{...card(5),quality:[null,5,5,5,5,5,5,5]}],
    [card(5),descriptive], [descriptive,descriptive],
  ]) {
    expect(await api.room(id,pending,'submit',invalid)).toEqual({status:422,body:{code:'invalid-ballot'}})
    expect(record()).toEqual(before)
  }
  expect((await api.room(id,a,'submit',[card(6),defective])).status).toBe(200)
  expect((await api.room(id,b,'submit',[card(9),card(5)])).status).toBe(200)
  expect((await api.room(id,third,'submit',[card(5),card(5)])).status).toBe(200)
  expect((await api.room(id,hostKey,'read')).body).toMatchObject({progress:{submitted:3}})
  expect((await api.room(id,hostKey,'read')).body).not.toHaveProperty('results')
  expect((await api.room(id,hostKey,'reveal')).status).toBe(409)
  const revealed = await api.room(id,hostKey,'reveal',{partialConfirmed:true})
  expect(revealed).toMatchObject({status:200,body:{results:[
    {name:'Кения',count:3,mean:240.5/3,spread:2.75},
    {name:'Руанда',count:3,mean:229/3,spread:8},
  ],participantResults:[
    {number:1,count:2,mean:75.375},{number:2,count:2,mean:80.375},
    {number:3,count:2,mean:79},{number:4,count:0,mean:null},
  ]}})
  expect(revealed.body).not.toHaveProperty('descriptiveResults')
  const guest = await api.room(id,third,'read')
  expect(guest.body).toMatchObject({results:[
    {count:3,mean:240.5/3,spread:2.75},{count:3,mean:229/3,spread:8},
  ]})
  expect(guest.body).not.toHaveProperty('participantResults')
  expect(guest.body).not.toHaveProperty('descriptiveResults')
})

it('allows explicit partial reveal with real response counts and host-only individual summaries', async () => {
  const { api } = fixture()
  const pending = '1'.repeat(32)
  await api.create({...setup,target:3},true)
  for (const key of [a,b,pending]) await api.room(id,key,'join')
  await api.room(id,hostKey,'start')
  const card = {quality:Array(8).fill(5),uneven:Array(5).fill(false),defective:Array(5).fill(false),defect:'',reviewed:true}
  await api.room(id,a,'submit',[card,card])
  await api.room(id,b,'submit',[card,card])
  expect((await api.room(id,hostKey,'reveal')).status).toBe(409)
  expect(await api.room(id,hostKey,'reveal',{partialConfirmed:true})).toMatchObject({
    status:200,body:{results:[{name:'Кения',count:2},{name:'Руанда',count:2}],
      participantResults:[{number:1,count:2},{number:2,count:2},{number:3,count:0,mean:null}]},
  })
  expect((await api.room(id,a,'read')).body).not.toHaveProperty('participantResults')
  expect((await api.room(id,pending,'submit',[card,card])).status).toBe(409)
})

it('recovers a lost creation reply only for the same private key and setup', async () => {
  const {api} = fixture()
  const request = {...setup,creation:{id,key:hostKey}}
  expect((await api.create(request,true)).status).toBe(201)
  expect(await api.create(request,true)).toEqual({status:200,body:{id,hostKey}})
  expect((await api.create({...request,creation:{id,key:a}},true)).status).toBe(503)
  expect((await api.create({...request,target:3},true)).status).toBe(503)
})

it('counts the host once when chosen at creation and starts with one guest; both can submit', async () => {
  const { api } = fixture()
  await api.create({...setup,hostTastes:true},true)
  expect(await api.room(id,hostKey,'read')).toMatchObject({body:{joined:1,joinedAsParticipant:true,progress:{joined:1}}})
  expect(await api.room(id,a,'join-host')).toMatchObject({status:403})
  expect(await api.room(id,hostKey,'join-host')).toMatchObject({body:{joined:1}})
  await api.room(id,a,'join')
  expect(await api.room(id,hostKey,'start')).toMatchObject({body:{phase:'running',joined:2}})
  const card = {quality:Array(8).fill(5),uneven:Array(5).fill(false),defective:Array(5).fill(false),defect:'',reviewed:true}
  expect(await api.room(id,hostKey,'submit',[card,card])).toMatchObject({status:200,body:{submitted:true,progress:{submitted:1}}})
  expect(await api.room(id,hostKey,'reveal')).toMatchObject({status:409})
  expect((await api.room(id,a,'submit',[card,card])).status).toBe(200)
  expect(await api.room(id,hostKey,'reveal')).toMatchObject({status:200,body:{results:[{name:'Кения',count:2},{name:'Руанда',count:2}]}})
})

it('adds the existing organizer to a waiting legacy room without replacing the guest or invitation', async () => {
  const { api } = fixture()
  await api.create(setup,true)
  await api.room(id,a,'join')
  expect(await api.room(id,hostKey,'start')).toMatchObject({status:409})
  expect(await api.room(id,hostKey,'join-host')).toMatchObject({status:200,body:{joined:2,joinedAsParticipant:true}})
  expect(await api.room(id,a,'read')).toMatchObject({status:200,body:{joined:2,joinedAsParticipant:true}})
  expect(await api.room(id,hostKey,'start')).toMatchObject({status:200,body:{phase:'running'}})
  expect(await api.room(id,hostKey,'join-host')).toMatchObject({status:200,body:{joined:2}})
})

it('gates final cards on the trusted third pass, persists a true pause across restart, and keeps retries idempotent', async () => {
  const f = fixture(cuppingProtocol)
  await f.api.create({...setup,hostTastes:true},true)
  await f.api.room(id,a,'join')
  expect(await f.api.room(id,hostKey,'pause')).toMatchObject({status:409,body:{code:'not-started'}})
  expect(await f.api.room(id,hostKey,'start')).toMatchObject({body:{canSubmit:false}})
  const card = {quality:Array(8).fill(5),uneven:Array(5).fill(false),defective:Array(5).fill(false),defect:'',reviewed:true}
  const cards = [card,card]
  const before = structuredClone(f.record())
  for (const key of [a,hostKey]) expect(await f.api.room(id,key,'submit',cards)).toEqual({status:409,body:{code:'submission-not-open'}})
  expect(f.record()).toEqual(before)
  expect((await f.api.room(id,a,'pause')).status).toBe(403)
  await f.api.room(id,hostKey,'advance',{stageIndex:0})
  f.setTime(11_750)
  expect(await f.api.room(id,hostKey,'pause')).toMatchObject({body:{clock:{paused:true,stageElapsedMs:1750}}})
  f.setTime(111_750)
  const restored = f.restart()
  const paused = structuredClone(f.record())
  expect(await restored.room(id,hostKey,'pause')).toMatchObject({body:{clock:{paused:true,stageElapsedMs:1750}}})
  expect(f.record()).toEqual(paused)
  expect(await restored.room(id,a,'read')).toMatchObject({body:{clock:{paused:true,elapsedMs:1750,stageElapsedMs:1750,nextInSeconds:179}}})
  expect(await restored.room(id,hostKey,'advance',{stageIndex:1})).toEqual({status:409,body:{code:'timer-paused'}})
  expect(await restored.room(id,hostKey,'resume')).toMatchObject({body:{clock:{paused:false,stageElapsedMs:1750}}})
  f.setTime(289_999)
  expect(await restored.room(id,hostKey,'advance',{stageIndex:1})).toEqual({status:409,body:{code:'stage-too-early'}})
  f.setTime(290_000)
  for (let stageIndex=1; stageIndex<6; stageIndex++) {
    expect(await restored.room(id,a,'submit',cards)).toEqual({status:409,body:{code:'submission-not-open'}})
    expect(await restored.room(id,hostKey,'advance',{stageIndex})).toMatchObject({status:200})
  }
  expect(await restored.room(id,a,'read')).toMatchObject({body:{canSubmit:true}})
  expect(await restored.room(id,a,'submit',cards)).toMatchObject({body:{canSubmit:false,submitted:true}})
  expect(await restored.room(id,hostKey,'submit',cards)).toMatchObject({body:{canSubmit:false,submitted:true}})
  expect(await restored.room(id,hostKey,'reveal')).toMatchObject({body:{revealed:true,clock:{paused:true,elapsedMs:180000}}})
  f.setTime(291_000)
  expect(await restored.room(id,a,'submit',cards)).toMatchObject({status:200,body:{revealed:true,clock:{elapsedMs:180000}}})
  expect(await restored.room(id,hostKey,'resume')).toMatchObject({status:409,body:{code:'room-closed'}})
})

it('allows lost-ack retries of previously accepted scores in a stored manual room', async () => {
  const f = fixture(method => {
    const protocol = cuppingProtocol(method)
    // Seed a pre-gate acceptance using historical rules, then restore its real stored protocol version.
    return protocol && {...protocol,protocolVersion:'legacy-fixture',submitFromStage:undefined}
  })
  await f.api.create(setup,true)
  await f.api.room(id,a,'join')
  await f.api.room(id,b,'join')
  await f.api.room(id,hostKey,'start')
  const card = {quality:Array(8).fill(5),uneven:Array(5).fill(false),defective:Array(5).fill(false),defect:'',reviewed:true}
  expect((await f.api.room(id,a,'submit',[card,card])).status).toBe(200)
  ;(f.record()?.state as import('./cuppingLobby').LobbyRecord).workflow.setup.protocolVersion = 'sca-102-2024-host-confirmed-v1'
  const before = structuredClone(f.record())
  expect((await f.api.room(id,a,'submit',[card,card])).status).toBe(200)
  expect(await f.api.room(id,b,'submit',[card,card])).toEqual({status:409,body:{code:'submission-not-open'}})
  expect(f.record()).toEqual(before)
})

it('keeps SCA-103 ballot and reveal separate from SCA-104 with explicit reviewed denominators', async () => {
  let row: {version:number;state:unknown}|null = null
  const store = lobbyRpcStore(async (action,args) => {
    if (action === 'read') return structuredClone(row)
    if (action === 'create') { row = {version:0,state:structuredClone(args.p_state)}; return true }
    if (!row || row.version !== args.p_version) return false
    row = {version:row.version+1,state:structuredClone(args.p_state)}; return true
  })
  const ids = [id,hostKey]
  const api = createCuppingLobbyService({
    store,newToken:() => ids.shift()!,
    getProtocol:method => method === 'sca-103-2024' ? {protocolVersion:'test-103',steps:[{label:'QA',atSeconds:0}]} : undefined,
  })
  expect((await api.create({...setup,method:'sca-103-2024',hostTastes:true},true)).status).toBe(201)
  expect(await api.room(id,a,'join')).toEqual({status:409,body:{code:'descriptive-client-required'}})
  expect((await api.room(id,hostKey,'read')).body).toMatchObject({joined:1})
  expect((await api.room(id,a,'join',undefined,true)).status).toBe(200)
  await api.room(id,hostKey,'start')
  const card = (score:number,tags:string[],reviewed:boolean) => ({
    intensity:[score,1,2,3,4,5,6],tags:[tags,[],[],[]],tagGroupsReviewed:[reviewed,false,false,false],
  })
  expect((await api.room(id,a,'submit',[{quality:[5]}, {quality:[5]}])).status).toBe(422)
  expect((await api.room(id,a,'submit',[card(0,['Ягоды','Цветочный'],true),card(1,[],false)])).status).toBe(200)
  expect((await api.room(id,a,'submit',[card(0,['Цветочный','Ягоды'],true),card(1,[],false)])).status).toBe(200)
  expect(await api.room(id,hostKey,'reveal',{partialConfirmed:true})).toMatchObject({status:409})
  await api.room(id,hostKey,'submit',[card(8,[],true),card(4,[],true)])
  expect((await api.room(id,hostKey,'read')).body).not.toHaveProperty('descriptiveResults')
  const revealed = await api.room(id,hostKey,'reveal')
  expect(revealed).toMatchObject({status:200,body:{descriptiveResults:[
    {name:'Кения',count:2,tags:[{denominator:2,frequencies:[{label:'Цветочный',count:1},{label:'Ягоды',count:1}]},{denominator:0},{denominator:0},{denominator:0}]},
    {name:'Руанда',count:2,tags:[{denominator:1},{denominator:0},{denominator:0},{denominator:0}]},
  ]}})
  expect(revealed.body).not.toHaveProperty('results')
  expect((await api.room(id,b,'read')).body).not.toHaveProperty('descriptiveResults')
})

it('starts only the confirmed present roster and uses that roster for reveal after restart', async () => {
  const f = fixture()
  await f.api.create({...setup,target:3},true)
  await f.api.room(id,a,'join')
  expect(await f.api.room(id,hostKey,'start',{expectedParticipants:1})).toMatchObject({status:409,body:{code:'not-ready'}})
  await f.api.room(id,b,'join')
  expect(await f.api.room(id,hostKey,'start')).toMatchObject({status:409,body:{code:'not-ready'}})
  expect(await f.api.room(id,hostKey,'start',{expectedParticipants:1})).toMatchObject({status:409,body:{code:'roster-changed'}})
  expect(await f.api.room(id,a,'start',{expectedParticipants:2})).toMatchObject({status:403})
  const http = (await import('./cuppingLobbyHttp')).cuppingLobbyHttp
  const origin = 'https://brewmate.example'
  const response = await http({service:f.api,origin,authorizeHost:async () => false})(new Request(origin+'/api/cupping/rooms/'+id+'/start',{
    method:'POST',headers:{origin,authorization:'Bearer '+hostKey,'content-type':'application/json'},
    body:JSON.stringify({expectedParticipants:2}),
  }))
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({phase:'running',target:2,joined:2})
  const restarted = f.restart()
  expect(await restarted.room(id,'e'.repeat(32),'join')).toMatchObject({status:409,body:{code:'started'}})
  expect(await restarted.room(id,b,'read')).toMatchObject({body:{phase:'running',target:2,joined:2}})
  const card = {quality:Array(8).fill(7),uneven:Array(5).fill(false),defective:Array(5).fill(false),defect:'',reviewed:true}
  for (const key of [a,b]) expect(await restarted.room(id,key,'submit',[card,card])).toMatchObject({status:200})
  expect(await restarted.room(id,hostKey,'reveal')).toMatchObject({status:200,body:{revealed:true,results:[{count:2},{count:2}]}})
})

it('allows a single SCA-104 ballot only on confirmed host reveal, with no synthetic spread', async () => {
  const { api } = fixture()
  await api.create(setup,true)
  await Promise.all([api.room(id,a,'join'),api.room(id,b,'join')])
  await api.room(id,hostKey,'start')
  expect(await api.room(id,hostKey,'reveal',{partialConfirmed:true})).toMatchObject({status:409})
  const card = {quality:Array(8).fill(5),uneven:Array(5).fill(false),defective:Array(5).fill(false),defect:'',reviewed:true}
  expect(await api.room(id,a,'submit',[card,card])).toMatchObject({status:200})
  expect((await api.room(id,hostKey,'read')).body).not.toHaveProperty('results')
  expect((await api.room(id,b,'read')).body).not.toHaveProperty('results')
  expect(await api.room(id,b,'reveal',{partialConfirmed:true})).toMatchObject({status:403})
  expect(await api.room(id,hostKey,'reveal')).toMatchObject({status:409})
  expect(await api.room(id,hostKey,'reveal',{partialConfirmed:true})).toMatchObject({
    status:200,body:{revealed:true,results:[{name:'Кения',count:1,spread:null},{name:'Руанда',count:1,spread:null}]},
  })
  expect((await api.room(id,a,'read')).body).not.toHaveProperty('participantResults')
  expect((await api.room(id,b,'read')).body).not.toHaveProperty('results')
  expect(await api.room(id,b,'submit',[card,card])).toMatchObject({status:409})
})

it('requires explicit current-pass readiness in newly created rooms, without exposing scores or blocking legacy rooms', async () => {
  const f = fixture(cuppingProtocol)
  await f.api.create({...setup,stageReadiness:true,hostTastes:true},true)
  expect(await f.api.room(id,a,'join',undefined,true,false)).toMatchObject({status:409,body:{code:'stage-readiness-client-required'}})
  expect(await f.api.room(id,a,'join',undefined,true,true)).toMatchObject({status:200})
  await f.api.room(id,hostKey,'start')
  await f.api.room(id,hostKey,'advance',{stageIndex:0})
  f.setTime(190_000)
  for (const stageIndex of [1,2,3])
    expect(await f.api.room(id,hostKey,'advance',{stageIndex})).toMatchObject({status:200})
  expect(await f.api.room(id,hostKey,'read')).toMatchObject({body:{stageReadiness:{stageIndex:4,ownReady:false,ready:0,people:[{number:1,ready:false},{number:2,ready:false}]}}})
  expect(await f.api.room(id,hostKey,'advance',{stageIndex:4})).toMatchObject({status:409,body:{code:'stage-not-ready'}})
  // Each seat learns only its own number, so "участник 2 готов" means something.
  expect(await f.api.room(id,a,'read')).toMatchObject({body:{stageReadiness:{ownNumber:2}}})
  expect(await f.api.room(id,hostKey,'read')).toMatchObject({body:{stageReadiness:{ownNumber:1}}})
  expect(await f.api.room(id,b,'ready',{stageIndex:4,ready:true})).toMatchObject({status:403})
  expect(await f.api.room(id,a,'ready',{stageIndex:3,ready:true})).toMatchObject({status:409})
  const [host,guest] = await Promise.all([
    f.api.room(id,hostKey,'ready',{stageIndex:4,ready:true}),
    f.api.room(id,a,'ready',{stageIndex:4,ready:true}),
  ])
  expect(host.status).toBe(200)
  expect(guest).toMatchObject({status:200,body:{stageReadiness:{stageIndex:4,ownReady:true}}})
  expect(guest.body).not.toHaveProperty('stageReadiness.people')
  expect(guest.body).not.toHaveProperty('results')
  const persisted = f.record()
  expect(await f.restart().room(id,a,'ready',{stageIndex:4,ready:true})).toMatchObject({status:200})
  expect(f.record()).toEqual(persisted)
  expect(await f.api.room(id,hostKey,'read')).toMatchObject({body:{stageReadiness:{ready:2}}})
  expect(await f.api.room(id,a,'ready',{stageIndex:4,ready:false})).toMatchObject({status:200})
  expect(await f.api.room(id,hostKey,'advance',{stageIndex:4,partialConfirmed:true,expectedReady:2})).toMatchObject({status:409})
  expect(await f.api.room(id,hostKey,'advance',{stageIndex:4,partialConfirmed:true,expectedReady:1})).toMatchObject({status:200,body:{stageReadiness:{stageIndex:5,ready:0,ownReady:false}}})
  expect(await f.api.room(id,a,'ready',{stageIndex:4,ready:true})).toMatchObject({status:409})
  expect(await f.api.room(id,hostKey,'advance',{stageIndex:5})).toMatchObject({status:409})
  expect(await f.api.room(id,a,'advance',{stageIndex:5,partialConfirmed:true,expectedReady:0})).toMatchObject({status:403})
  expect(await f.api.room(id,hostKey,'advance',{stageIndex:5,partialConfirmed:true,expectedReady:0})).toMatchObject({status:200,body:{clock:{stageIndex:6}}})
  const legacy = fixture(cuppingProtocol)
  await legacy.api.create({...setup,hostTastes:true},true)
  await legacy.api.room(id,a,'join')
  await legacy.api.room(id,hostKey,'start')
  await legacy.api.room(id,hostKey,'advance',{stageIndex:0})
  legacy.setTime(190_000)
  for (const stageIndex of [1,2,3,4,5])
    expect(await legacy.api.room(id,hostKey,'advance',{stageIndex})).toMatchObject({status:200})
})

it('cancels a waiting or running room only by its host and never loses previously revealed results', async () => {
  const f = fixture(cuppingProtocol)
  await f.api.create({...setup,stageReadiness:true,hostTastes:true},true)
  await f.api.room(id,a,'join',undefined,true,true)
  await f.api.room(id,hostKey,'start')
  expect(await f.api.room(id,a,'cancel')).toMatchObject({status:403})
  expect(await f.api.room(id,hostKey,'cancel')).toMatchObject({status:200,body:{cancelled:true,canSubmit:false}})
  const saved = f.record()
  expect(await f.restart().room(id,hostKey,'cancel')).toMatchObject({status:200,body:{cancelled:true}})
  expect(f.record()).toEqual(saved)
  for(const [key,action,data] of [
    [a,'ready',{stageIndex:4,ready:true}], [a,'join',undefined], [hostKey,'advance',{stageIndex:0}],
    [hostKey,'resume',undefined], [hostKey,'reveal',undefined], [a,'submit',[]],
  ] as const) {
    expect(await f.api.room(id,key,action,data,true,true)).toMatchObject({status:409,body:{code:'room-closed'}})
  }
  expect(await f.api.room(id,a,'read')).toMatchObject({status:200,body:{cancelled:true,canSubmit:false}})
  expect((await f.api.room(id,a,'read')).body).not.toHaveProperty('results')
  const waiting = fixture(cuppingProtocol)
  await waiting.api.create(setup,true)
  expect(await waiting.api.room(id,hostKey,'cancel')).toMatchObject({status:200,body:{cancelled:true}})
  expect(await waiting.api.room(id,a,'join')).toMatchObject({status:409,body:{code:'room-closed'}})
  const revealed = fixture()
  await revealed.api.create(setup,true)
  await revealed.api.room(id,a,'join')
  await revealed.api.room(id,b,'join')
  await revealed.api.room(id,hostKey,'start')
  const card = {quality:Array(8).fill(7),uneven:Array(5).fill(false),defective:Array(5).fill(false),defect:'',reviewed:true}
  await revealed.api.room(id,a,'submit',[card,card])
  await revealed.api.room(id,b,'submit',[card,card])
  await revealed.api.room(id,hostKey,'reveal')
  const before = revealed.record()
  expect(await revealed.api.room(id,hostKey,'cancel')).toMatchObject({status:409,body:{code:'room-closed'}})
  expect(revealed.record()).toEqual(before)
})

it('requires named seats, confirms only the caller name until authorized reveal',async()=>{
  const f=fixture(), unnamed='1'.repeat(32), stranger='2'.repeat(32)
  const request={...setup,target:4,hostTastes:true,namesRequired:true,creation:{id,key:hostKey}}
  expect(await f.api.create(request,true)).toMatchObject({status:422,body:{code:'invalid-name'}})
  expect(f.record()).toBeNull()
  expect((await f.api.create({...request,participantName:'  Ведущий  '},true)).status).toBe(201)
  expect((await f.api.create({...request,participantName:'Ведущий'},true)).status).toBe(200)
  expect((await f.api.create({...request,participantName:'Другое'},true)).status).toBe(503)
  const initial=f.record()
  for (const bad of [undefined,'','  ','x'.repeat(81),'a\nb','\u200B','\u0085']) {
    expect(await f.api.room(id,a,'join',bad===undefined?undefined:{participantName:bad})).toMatchObject({status:422,body:{code:'invalid-name'}})
    expect(f.record()).toEqual(initial)
  }
  expect(await f.api.room(id,a,'join',{participantName:'  Лис  '})).toMatchObject({status:200,body:{ownParticipantName:'Лис'}})
  expect((await f.api.room(id,b,'join',{participantName:'Лис'})).status).toBe(200)
  expect((await f.api.room(id,unnamed,'join',{participantName:'Не отправил'})).status).toBe(200)
  const joined=f.record()
  expect((await f.api.room(id,a,'join',{participantName:'Лис'})).status).toBe(200)
  expect((await f.api.room(id,a,'join',{participantName:'Переименовать'})).status).toBe(409)
  expect(f.record()).toEqual(joined)
  const api=f.restart()
  for (const [key,name] of [[hostKey,'Ведущий'],[a,'Лис'],[b,'Лис'],[unnamed,'Не отправил'],[stranger,undefined]] as const) {
    const before=(await api.room(id,key,'read')).body
    expect(before).not.toHaveProperty('revealedRoster')
    if(name)expect(before).toMatchObject({ownParticipantName:name})
    else expect(before).not.toHaveProperty('ownParticipantName')
    const {ownParticipantName:_,...blindView}=before as Record<string,unknown>
    expect(JSON.stringify(blindView)).not.toMatch(/Ведущий|Лис|Не отправил/)
  }
  await api.room(id,hostKey,'start')
  const card=(score:number)=>({quality:Array(8).fill(score),uneven:Array(5).fill(false),defective:Array(5).fill(false),defect:'',reviewed:true})
  for (const [key,score] of [[hostKey,4],[a,5],[b,7]] as const) {
    expect((await api.room(id,key,'submit',[card(score),card(score)])).status).toBe(200)
  }
  expect((await api.room(id,hostKey,'read')).body).not.toHaveProperty('revealedRoster')
  expect((await api.room(id,hostKey,'reveal',{partialConfirmed:true})).status).toBe(200)
  const host=(await api.room(id,hostKey,'read')).body
  expect(host).toMatchObject({revealedRoster:[{number:1,name:'Ведущий',submitted:true},{number:2,name:'Лис',submitted:true},{number:3,name:'Лис',submitted:true},{number:4,name:'Не отправил',submitted:false}],participantResults:[{number:1,count:2},{number:2,count:2},{number:3,count:2},{number:4,count:0}]})
  const guest=(await api.room(id,a,'read')).body
  expect(guest).toHaveProperty('revealedRoster')
  expect(guest).not.toHaveProperty('participantResults')
  for (const key of [hostKey,a,b,unnamed,stranger]) expect((await api.room(id,key,'read')).body).not.toHaveProperty('ownParticipantName')
  for (const key of [unnamed,stranger]) expect((await api.room(id,key,'read')).body).not.toHaveProperty('revealedRoster')
})

it('allows legacy unnamed seats to explicitly set a display name without new seats or rewriting historical results',async()=>{
  const f=fixture()
  await f.api.create({...setup,hostTastes:true},true)
  await f.api.room(id,a,'join')
  await f.api.room(id,hostKey,'start')
  expect((await f.api.room(id,a,'read')).body).toMatchObject({joined:2,ownNameMissing:true})
  expect((await f.api.room(id,a,'join',{participantName:'Гость'})).body).toMatchObject({joined:2,joinedAsParticipant:true,ownParticipantName:'Гость'})
  expect((await f.api.room(id,a,'read')).body).not.toHaveProperty('ownNameMissing')
  const card={quality:Array(8).fill(5),uneven:Array(5).fill(false),defective:Array(5).fill(false),defect:'',reviewed:true}
  await f.api.room(id,a,'submit',[card,card]);await f.api.room(id,hostKey,'submit',[card,card])
  expect((await f.api.room(id,hostKey,'reveal')).body).toMatchObject({revealedRoster:[{number:1,name:null,submitted:true},{number:2,name:'Гость',submitted:true}]})
  expect((await f.api.room(id,hostKey,'join-host',{participantName:'Позднее'})).status).toBe(409)
})


it('never gives a host who is not tasting, a stranger, or a cancelled room a participant name',async()=>{
  const f=fixture(), stranger='9'.repeat(32)
  await f.api.create({...setup,hostTastes:false,namesRequired:true},true)
  expect(await f.api.room(id,a,'join',{participantName:'Личный псевдоним'})).toMatchObject({status:200,body:{ownParticipantName:'Личный псевдоним'}})
  for(const key of [hostKey,stranger]) {
    const {body}=await f.api.room(id,key,'read')
    expect(body).not.toHaveProperty('ownParticipantName')
    expect(JSON.stringify(body)).not.toContain('Личный псевдоним')
  }
  expect(await f.api.room(id,undefined,'read')).toMatchObject({status:403})
  await f.api.room(id,hostKey,'cancel')
  expect((await f.api.room(id,a,'read')).body).not.toHaveProperty('ownParticipantName')
})
