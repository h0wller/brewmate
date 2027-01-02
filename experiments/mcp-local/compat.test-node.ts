import {test} from 'node:test'
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {Client} from '@modelcontextprotocol/client'
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio'
import assert from 'node:assert/strict'
import {loadSnapshot} from './snapshot'
import {wrapBagBackup} from '../../src/bagBackup'
import {parseEspressoBackup,wrapEspressoBackup} from '../../src/extraction/espresso/shotBackup'
import {appendShot} from '../../src/extraction/espresso/shotJournal'
import {stableJson} from '../../src/sync/merge'
import {createBrewLogProvenance} from '../../src/brewlog/provenance'
import {brewObservationKey} from '../../src/brewlog/brewObservation'
import {repeatPlanFromLog} from '../../src/brewlog/repeatPlan'
import {planOutcomeSave} from '../../src/brewlog/temperatureOutcome'
import {storedOutcomeRaw,wrapOutcomeBackupJson} from '../../src/brewlog/backupTemperatureOutcomes'
import type {BrewLog} from '../../src/types'
const app='brewmate-measurements-backup'
const grinder={id:'comandante-c40',label:'Своя',profileId:'11111111-1111-4111-8111-111111111111'} as const
const water={name:'Своя',gh:60,alkalinity:40,tds:100}
function cup(id:string,tempC:number,createdAt:number):BrewLog{
  const log:BrewLog={id,recipeId:'r-'+id,title:'V60',method:'v60',beanId:'bean',beanRoastDate:'2026-12-01',
    doseG:15,waterG:250,tempC,grind:{grinder,setting:'22'},waterSnapshot:water,waterPlan:water,
    steps:[{duration:45,pourTo:45},{duration:60,pourTo:150},{duration:60,pourTo:250}],
    createdAt,updatedAt:createdAt,startedAt:createdAt-165000,durationS:165}
  return {...log,provenance:createBrewLogProvenance(log,createdAt)}
}
const a=cup('a',93,1700000000000),b=cup('b',92,a.createdAt+166000)
const anchor=(v:BrewLog)=>({logId:v.id,createdAt:v.createdAt,startedAt:v.startedAt})
const core={app:'brewmate',version:1,logs:[a,b],recipes:[a,b].map(row=>({...row,id:row.recipeId})),beans:[{id:'bean',name:'Synthetic coffee',createdAt:a.createdAt}],sessions:[],deleted:{},grinderProfile:{grinder,calibration:{}},personal:{version:1,decisions:[],trialSources:[{recipeId:b.recipeId,logId:a.id,logCreatedAt:a.createdAt}],cva:[]}}
const observation={key:brewObservationKey(a)!,raw:JSON.stringify({version:1,source:'user_reported',recordedAtMs:a.createdAt+1,
  cup:anchor(a),context:{method:a.method,recipeId:a.recipeId,durationS:a.durationS,durationSource:a.provenance?.fields?.durationS??null},answers:{flow:'normal'}})}
const ledger=JSON.stringify([{kind:'open',bag:'DO_NOT_EXPOSE_LEDGER',bean:'bean',initialMg:20000}])
const shots=JSON.stringify({version:1,shots:[{id:'DO_NOT_EXPOSE_SHOT',recordedAt:100,source:'user_reported',doseG:15.5,beverageG:33.8,seconds:25,tdsPercent:9.76}]})
async function wires(){
  const basis={pair:{source:anchor(a),child:anchor(b),goal:'bitter' as const},
    answers:{flow:'normal' as const,finish:null,pourCount:null,pouringDurationS:null},sourceRow:JSON.stringify(a),childRow:JSON.stringify(b),
    sourcePlan:JSON.stringify(repeatPlanFromLog(a)),childPlan:JSON.stringify(repeatPlanFromLog(b)),
    link:JSON.stringify([a.id,a.createdAt]),sourceDecision:null,childDecision:null,sourceObservation:null,childObservation:null}
  const prepared=await planOutcomeSave({basis,result:'better',confirmed:true,recordedAt:b.createdAt+1,expectedRaw:null},globalThis.crypto.subtle)
  if(prepared.kind!=='write')throw Error('fixture')
  const v1=JSON.stringify({app,version:1,data:core})
  const v2=JSON.stringify({app,version:2,data:{...core,brewObservations:{version:1,active:[observation],archived:[],recovery:[]}}})
  const v3=wrapOutcomeBackupJson(JSON.stringify(core),{version:1,active:[{key:prepared.key,raw:storedOutcomeRaw(prepared.raw,'active')}],archived:[],recovery:[]})
  const v4=wrapBagBackup(v3,ledger)
  const v5=wrapEspressoBackup(v4,shots)
  const shot={...JSON.parse(shots).shots[0],context:{version:1,lot:core.beans[0],machine:'DO_NOT_EXPOSE_MACHINE'}}
  const [bag]=JSON.parse(ledger)
  const movement={kind:'espresso',bag:bag.bag,bean:bag.bean,revision:0,shotId:shot.id,
    recordedAt:shot.recordedAt,lotCreatedAt:core.beans[0].createdAt,actualMg:shot.doseG*1000}
  const v6=wrapEspressoBackup(v3,JSON.stringify({version:2,shots:[shot]}),JSON.stringify([bag,movement]))
  const lot={id:'bean',name:'Synthetic coffee',createdAt:a.createdAt,roastDate:'2026-12-01'}
  const grindContext=(setting:string)=>({version:1,lot,water:{id:'w',name:'Water',gh:60,alkalinity:40,tds:100},
    grind:{grinder,setting},machine:'DO_NOT_EXPOSE_GRIND',basket:'Basket',temperatureC:92,pressureBar:9})
  const grindSource={id:'DO_NOT_EXPOSE_GRIND',recordedAt:100,source:'user_reported',doseG:18,beverageG:36,seconds:28,tdsPercent:9,context:grindContext('22')}
  const grindChild={...grindSource,id:'GRIND_CHILD',recordedAt:200,seconds:26,tdsPercent:9.5,context:grindContext('23')}
  const canonical=JSON.parse(appendShot(appendShot(null,grindSource),grindChild))
  const grindEntry={version:1,sourceId:'DO_NOT_EXPOSE_GRIND',childId:'GRIND_CHILD',pair:stableJson(canonical.shots),
    changed:'grind',goal:'sweetness',preserve:'strength',verdict:'better',preserved:'preserved',preparationAndTastingConfirmed:true}
  const grindJournal=JSON.stringify({version:5,shots:canonical.shots,outcomes:[],goalObservations:[],grindObservations:[grindEntry]})
  const grindLedger=JSON.stringify([
    {kind:'open',bag:'DO_NOT_EXPOSE_GRIND_LEDGER',bean:'bean',initialMg:20000},
    {kind:'espresso',bag:'DO_NOT_EXPOSE_GRIND_LEDGER',revision:0,shotId:'DO_NOT_EXPOSE_GRIND',
      recordedAt:100,bean:'bean',lotCreatedAt:core.beans[0].createdAt,actualMg:18000}])
  const v7=wrapEspressoBackup(v4,grindJournal),v8=wrapEspressoBackup(v3,grindJournal,grindLedger)
  return [JSON.stringify(core),v1,v2,v3,v4,v5,v6,v7,v8]
}
test('current real V1–V8 writers produce the same bounded filter projection',async()=>{
  let reference:unknown
  for(const [index,wire] of (await wires()).entries()){
    assert.ok(parseEspressoBackup(wire).core)
    const snapshot=loadSnapshot(wire)
    const list=snapshot.listCups(0,20)
    const scope=(list as unknown as {backupVersion:number;projectionScope:string})
    assert.equal(scope.backupVersion,Math.max(1,index))
    assert.equal(scope.projectionScope,'beans_and_brew_logs_only')
    assert.deepEqual(list.items.map(x=>x.id),['a','b'])
    assert.equal(snapshot.listBeans(0,20).total,1)
    assert.equal(snapshot.cup('a',0,20).cup.savedContext.tempC,93)
    const projection=[list,snapshot.listBeans(0,20),snapshot.cup('a',0,20)].map(({backupVersion:_version,...data})=>data)
    reference??=projection
    assert.deepEqual(projection,reference)
    const output=JSON.stringify(projection)
    for(const secret of ['DO_NOT_EXPOSE_SHOT','DO_NOT_EXPOSE_LEDGER','DO_NOT_EXPOSE_GRIND','espressoShots','grindObservations','temperatureOutcomes','brewObservations','trialSources','recordRaw','initialMg','actualMg','DO_NOT_EXPOSE_MACHINE']) assert.ok(!output.includes(secret),secret)
  }
})
test('new envelopes are validated fail-closed; hidden, duplicate, recovery and altered sections rejected',async()=>{
  const versions=await wires(),v4=versions[4],v5=versions[5]
  const v6=JSON.parse(versions[6]),v7=JSON.parse(versions[7]),v8=JSON.parse(versions[8])
  const [bag,use]=JSON.parse(v6.ledger)
  for(const wire of [
    JSON.stringify({...v6,version:7}),
    JSON.stringify({...v6,espressoShots:shots}),
    JSON.stringify({...v6,ledger:JSON.stringify([bag,{...use,actualMg:1000}])}),
    JSON.stringify({...v6,ledger:JSON.stringify([bag,use,{...use,revision:1,actualMg:1000}])}),
    JSON.stringify({...v6,wire:v4}),
    JSON.stringify({app,version:6,wire:v4,espressoShots:shots}),
    JSON.stringify({...v7,ledger:JSON.stringify([bag,use])}),
    JSON.stringify({...v8,version:7}),
    JSON.stringify({...v8,ledger:v8.ledger.replace('18000','17900')}),
    v5.replace('"version":5','"version":5,"version":5'),
    JSON.stringify({...JSON.parse(v5),extra:'unknown'}),
    JSON.stringify({...JSON.parse(v5),wire:v5}),
    JSON.stringify({...JSON.parse(v5),espressoShots:'not JSON'}),
    JSON.stringify({...JSON.parse(v4),ledger:'[]'}),
    JSON.stringify({...core,rawExtractionRecordsRecovery:'opaque'}),
    JSON.stringify({...core,espressoShots:shots})
  ]) assert.throws(()=>loadSnapshot(wire))
})

for(const version of [5,6,7,8])test(`real SDK subprocess on V${version}: explicit scope, no new tools or protected private data; bytes unchanged`, {timeout:20000}, async()=>{
  const wire=(await wires())[version]
  const dir=await mkdtemp(join(tmpdir(),'bm-mcp-'))
  const file=join(dir,'private synthetic.json')
  await writeFile(file,wire)
  const root=fileURLToPath(new URL('.',import.meta.url))
  const client=new Client({name:'bm-mcp-smoke',version:'1.0.0'})
  const transport=new StdioClientTransport({command:process.execPath,args:['--import',pathToFileURL(join(root,'node_modules/tsx/dist/loader.mjs')).href,join(root,'server.ts'),file]})
  try{
    await client.connect(transport)
    const tools=(await client.listTools()).tools
    assert.deepEqual(tools.map(x=>x.name).sort(),['get_cup','list_beans','list_cups'])
    assert.ok(tools.every(tool=>tool.annotations?.readOnlyHint===true))
    const result=await client.callTool({name:'list_cups',arguments:{}})
    assert.notEqual(result.isError,true)
    const payload=result.content?.[0]
    assert.equal(payload?.type,'text')
    const decoded=JSON.parse(payload.text)
    assert.equal(decoded.backupVersion,version)
    assert.equal(decoded.projectionScope,'beans_and_brew_logs_only')
    assert.deepEqual(decoded.items.map((row:{id:string})=>row.id),['a','b'])
    assert.ok(!JSON.stringify(result).includes('DO_NOT_EXPOSE'))
    assert.equal((await client.callTool({name:'get_cup',arguments:{cupId:'a',path:'another-private-file'}})).isError,true)
    assert.equal(await readFile(file,'utf8'),wire)
  }finally{await client.close();await rm(dir,{recursive:true,force:true})}
})
test('mass-only V2 snapshot projects reported masses without fabricating a TDS measurement',()=>{
  const observation={version:1,id:'mass-1',logId:a.id,cupAnchor:{createdAt:a.createdAt,startedAt:a.startedAt},
    measurement:{version:2,actualDryDose:{grams:14,source:'user_reported',recordedAtMs:a.createdAt+100}}}
  const wire=JSON.stringify({app,version:1,data:{...core,extractionRecords:[observation]}})
  const row=loadSnapshot(wire).cup(a.id,0,20).measurements.items[0]
  assert.deepEqual(row,{observationId:'mass-1',status:'stored_observation',tds:null,actualDryDose:observation.measurement.actualDryDose,beverageMass:undefined,extraction:null})
})
