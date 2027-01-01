import { expect, test } from 'vitest'
import { createCuppingLobbyService, type LobbyRecord } from './cuppingLobby'
import { cuppingLobbyHttp } from './cuppingLobbyHttp'
import { cuppingProtocol } from './cuppingProtocol'

// Contract for the new capability only. The existing public protocol must remain
// valid for legacy rooms. All requests use an in-memory disposable HTTP fixture.
const origin='https://brewmate.example', id='a'.repeat(32), host='b'.repeat(32), guest='c'.repeat(32)
function fixture(){
  let time=10_000
  let row:{version:number;state:LobbyRecord}|null=null
  const tokens=[id,host]
  const service=createCuppingLobbyService({now:()=>time,newToken:()=>tokens.shift()!,getProtocol:cuppingProtocol,store:{
    read:async()=>structuredClone(row),
    create:async(_,state)=>{if(row)return false;row={version:0,state:structuredClone(state)};return true},
    replace:async(_,version,state)=>{if(!row||row.version!==version)return false;row={version:version+1,state:structuredClone(state)};return true},
  }})
  const http=cuppingLobbyHttp({service,origin,authorizeHost:async()=>true})
  async function command(action:string,key=host,data?:unknown,capable=true){
    const creating=action==='create',reading=action==='read'
    const path='/api/cupping/rooms'+(creating?'':'/'+id+(reading?'':'/'+action))
    const response=await http(new Request(origin+path,{method:reading?'GET':'POST',headers:{origin,authorization:'Bearer '+key,'content-type':'application/json','x-bm-room-client':'cva-103-v1','x-bm-stage-ready':'1',...(capable?{'x-bm-stage-navigation':'1'}:{})},...(data===undefined?{}:{body:JSON.stringify(data)})}))
    return {status:response.status,body:await response.json()}
  }
  async function start(capable=true){
    expect(await command('create',host,{method:'sca-104-2024',lots:['Кения'],target:2,hostTastes:true,stageReadiness:capable,...(capable?{stageNavigation:true}:{})},capable)).toMatchObject({status:201})
    expect(await command('join',guest,undefined,capable)).toMatchObject({status:200})
    expect(await command('start',host,undefined,capable)).toMatchObject({status:200,body:{clock:{stageIndex:0}}})
  }
  const record=()=>structuredClone(row!)
  async function advance(stageIndex:number,stageVisit=stageIndex){return command('advance',host,{stageIndex,stageVisit})}
  async function toStage2(){
    await start();expect(await advance(0)).toMatchObject({status:200})
    time=189_999;const before=record();expect(await advance(1)).toMatchObject({status:409,body:{code:'stage-too-early'}});expect(record()).toEqual(before)
    time=190_000;expect(await advance(1)).toMatchObject({status:200,body:{clock:{stageIndex:2}}})
  }
  async function rejects(action:string,key:string,data:unknown,status:number){const before=record();expect(await command(action,key,data)).toMatchObject({status});expect(record()).toEqual(before)}
  return {command,start,toStage2,advance,rejects,record,setTime:(value:number)=>{time=value}}
}

test('new-room previous preserves total clock and re-enters the protected 180s stage',async()=>{
  const f=fixture();await f.toStage2();f.setTime(191_000)
  const before=f.record().state
  const result=await f.command('previous',host,{stageIndex:2,stageVisit:2})
  expect(result).toMatchObject({status:200,body:{startedAt:10_000,clock:{stageIndex:1,stageVisit:3,elapsedMs:181_000,stageElapsedMs:0,nextInSeconds:180}}})
  const after=f.record().state
  expect(after.workflow.startedAt).toBe(before.workflow.startedAt)
  expect(after.workflow.members).toEqual(before.workflow.members)
  expect(after.participantNames).toEqual(before.participantNames)
  expect(after.scores).toEqual(before.scores)
  expect(after.descriptions).toEqual(before.descriptions)
  expect(after.workflow.setup).toEqual(before.workflow.setup)
  f.setTime(370_999);await f.rejects('advance',host,{stageIndex:1,stageVisit:3},409)
  f.setTime(371_000);expect(await f.advance(1,3)).toMatchObject({status:200,body:{clock:{stageIndex:2,stageVisit:4}}})
})

test('stage visit invalidates stale readiness and advance across an ABA return',async()=>{
  const f=fixture();await f.toStage2();expect(await f.advance(2)).toMatchObject({status:200});expect(await f.advance(3)).toMatchObject({status:200})
  for(const key of [host,guest])expect(await f.command('ready',key,{stageIndex:4,stageVisit:4,ready:true})).toMatchObject({status:200})
  expect(await f.advance(4)).toMatchObject({status:200,body:{stageReadiness:{stageIndex:5,ready:0}}})
  expect(await f.command('previous',host,{stageIndex:5,stageVisit:5})).toMatchObject({status:200,body:{clock:{stageIndex:4,stageVisit:6},stageReadiness:{stageIndex:4,ready:0}}})
  await f.rejects('ready',guest,{stageIndex:4,stageVisit:4,ready:true},409)
  await f.rejects('advance',host,{stageIndex:4,stageVisit:4},409)
  await f.rejects('ready',guest,{stageIndex:4,ready:true},409)
  for(const key of [host,guest])expect(await f.command('ready',key,{stageIndex:4,stageVisit:6,ready:true})).toMatchObject({status:200})
  expect(await f.advance(4,6)).toMatchObject({status:200,body:{clock:{stageIndex:5,stageVisit:7},stageReadiness:{stageIndex:5,ready:0}}})
})

test('legacy room keeps advance and does not opt into backward navigation',async()=>{
  const f=fixture();await f.start(false);expect(await f.command('advance',host,{stageIndex:0},false)).toMatchObject({status:200})
  const before=f.record();const back=await f.command('previous',host,{stageIndex:1,stageVisit:1},false);expect(back.status).toBeGreaterThanOrEqual(400);expect(f.record()).toEqual(before)
  f.setTime(190_000);expect(await f.command('advance',host,{stageIndex:1},false)).toMatchObject({status:200})
})

test('previous is host-only, rejects stage zero, paused, cancelled and stale visits without writes',async()=>{
  const f=fixture();await f.start()
  await f.rejects('previous',host,{stageIndex:0,stageVisit:0},409)
  expect(await f.advance(0)).toMatchObject({status:200})
  await f.rejects('previous',guest,{stageIndex:1,stageVisit:1},403)
  await f.rejects('previous',host,{stageIndex:1},409)
  await f.rejects('previous',host,{stageIndex:1,stageVisit:0},409)
  await f.rejects('pause',host,{stageIndex:1,stageVisit:0},409)
  expect(await f.command('pause',host,{stageIndex:1,stageVisit:1})).toMatchObject({status:200,body:{clock:{paused:true}}})
  await f.rejects('previous',host,{stageIndex:1,stageVisit:1},409)
  await f.rejects('resume',host,{stageIndex:1,stageVisit:0},409)
  expect(await f.command('resume',host,{stageIndex:1,stageVisit:1})).toMatchObject({status:200})
  const before=f.record();expect(await f.command('previous',host,{stageIndex:1,stageVisit:1},false)).toMatchObject({status:409,body:{code:'stage-navigation-client-required'}});expect(f.record()).toEqual(before)
  expect(await f.command('cancel')).toMatchObject({status:200})
  await f.rejects('previous',host,{stageIndex:1,stageVisit:1},409)
})

test('new-room final submit/reveal require visit and accepted cards remain idempotent',async()=>{
  const f=fixture();await f.toStage2();for(const index of [2,3])expect(await f.advance(index)).toMatchObject({status:200})
  for(const index of [4,5]){
    for(const key of [host,guest])expect(await f.command('ready',key,{stageIndex:index,stageVisit:index,ready:true})).toMatchObject({status:200})
    expect(await f.advance(index)).toMatchObject({status:200})
  }
  const card={quality:Array(8).fill(5),uneven:Array(5).fill(false),defective:Array(5).fill(false),defect:'',reviewed:true}
  await f.rejects('submit',guest,{cards:[card],stageIndex:6,stageVisit:5},409)
  await f.rejects('submit',guest,{cards:[card],stageIndex:6},409)
  expect(await f.command('submit',guest,{cards:[card],stageIndex:6,stageVisit:6})).toMatchObject({status:200,body:{submitted:true}})
  const accepted=f.record();expect(await f.command('submit',guest,{cards:[card],stageIndex:6,stageVisit:5})).toMatchObject({status:200});expect(f.record()).toEqual(accepted)
  await f.rejects('previous',host,{stageIndex:6,stageVisit:6},409)
  await f.rejects('reveal',host,{stageIndex:6,stageVisit:5,partialConfirmed:true},409)
  expect(await f.command('submit',host,{cards:[card],stageIndex:6,stageVisit:6})).toMatchObject({status:200})
  expect(await f.command('reveal',host,{stageIndex:6,stageVisit:6})).toMatchObject({status:200,body:{revealed:true}})
  await f.rejects('previous',host,{stageIndex:6,stageVisit:6},409)
})

test('new-capability creation rejects old guest before taking a seat and is immutable on retry',async()=>{
  const f=fixture(),setup={method:'sca-104-2024',lots:['Кения'],target:2,hostTastes:true,stageReadiness:true,stageNavigation:true,creation:{id,key:host}}
  expect(await f.command('create',host,setup,false)).toMatchObject({status:409,body:{code:'stage-navigation-client-required'}})
  expect(f.record()).toBeNull()
  expect(await f.command('create',host,setup)).toMatchObject({status:201})
  const before=f.record();expect(await f.command('join',guest,undefined,false)).toMatchObject({status:409,body:{code:'stage-navigation-client-required'}});expect(f.record()).toEqual(before)
  expect(await f.command('create',host,setup)).toMatchObject({status:200});expect(f.record()).toEqual(before)
  expect(await f.command('create',host,{...setup,stageNavigation:false})).toMatchObject({status:503});expect(f.record()).toEqual(before)
})
