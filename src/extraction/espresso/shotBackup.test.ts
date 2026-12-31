import {describe,expect,it,vi} from 'vitest'
import {parseBagBackup,wrapBagBackup} from '../../bagBackup'
import {parseEspressoBackup,wrapEspressoBackup} from './shotBackup'
import {ESPRESSO_SHOTS_KEY,planEspressoRestore} from './shotJournalStorage'
import type {EspressoShotV1} from './shotJournal'
import type {BrewLog} from '../../types'
import {createBrewLogProvenance} from '../../brewlog/provenance'
import {brewObservationKey} from '../../brewlog/brewObservation'
import {repeatPlanFromLog} from '../../brewlog/repeatPlan'
import {planOutcomeSave} from '../../brewlog/temperatureOutcome'
import {storedOutcomeRaw,wrapOutcomeBackupJson} from '../../brewlog/backupTemperatureOutcomes'

const app='brewmate-measurements-backup'
const A:EspressoShotV1={id:'a',recordedAt:100,source:'user_reported',doseG:15.5,beverageG:33.8,seconds:25,tdsPercent:9.76}
const B:EspressoShotV1={id:'b',recordedAt:200,source:'user_reported',doseG:15.5,beverageG:35.5,seconds:27,tdsPercent:9.2,trialOf:{contract:'espresso-output-v1',shotId:'a',recordedAt:100,expectedOutputG:35.5}}
const shots=(...rows:EspressoShotV1[])=>JSON.stringify({version:1,shots:rows})
const core={app:'brewmate',version:1,logs:[],recipes:[],beans:[],sessions:[],deleted:{}}
const original=JSON.stringify(core,null,2)
const v1=JSON.stringify({app,version:1,data:core})
const grinder={id:'comandante-c40',label:'Своя',profileId:'11111111-1111-4111-8111-111111111111'}
const water={name:'Своя',gh:60,alkalinity:40,tds:100}
function cup(id:string,tempC:number,createdAt:number):BrewLog{
  const log:BrewLog={id,recipeId:'r-'+id,title:'V60',method:'v60',beanId:'bean',beanRoastDate:'2026-12-01',
    doseG:15,waterG:250,tempC,grind:{grinder,setting:'22'},waterSnapshot:water,waterPlan:water,
    steps:[{duration:45,pourTo:45},{duration:60,pourTo:150},{duration:60,pourTo:250}],
    createdAt,updatedAt:createdAt,startedAt:createdAt-165000,durationS:165}
  return {...log,provenance:createBrewLogProvenance(log,createdAt)}
}
const filterA=cup('a',93,1700000000000),filterB=cup('b',92,filterA.createdAt+166000)
const anchor=(v:BrewLog)=>({logId:v.id,createdAt:v.createdAt,startedAt:v.startedAt})
const filterCore={...core,logs:[filterA,filterB],recipes:[filterA,filterB].map(row=>({...row,id:row.recipeId})),grinderProfile:{grinder,calibration:{}},personal:{version:1,decisions:[],trialSources:[{recipeId:filterB.recipeId,logId:filterA.id,logCreatedAt:filterA.createdAt}],cva:[]}}
const observation={key:brewObservationKey(filterA)!,raw:JSON.stringify({version:1,source:'user_reported',recordedAtMs:filterA.createdAt+1,
  cup:anchor(filterA),context:{method:filterA.method,recipeId:filterA.recipeId,durationS:filterA.durationS,durationSource:filterA.provenance?.fields?.durationS??null},answers:{flow:'normal'}})}
const v2=JSON.stringify({app,version:2,data:{...filterCore,brewObservations:{version:1,active:[observation],archived:[],recovery:[]}}})
async function v3(){
  const basis={pair:{source:anchor(filterA),child:anchor(filterB),goal:'bitter' as const},
    answers:{flow:'normal' as const,finish:null,pourCount:null,pouringDurationS:null},sourceRow:JSON.stringify(filterA),childRow:JSON.stringify(filterB),
    sourcePlan:JSON.stringify(repeatPlanFromLog(filterA)),childPlan:JSON.stringify(repeatPlanFromLog(filterB)),
    link:JSON.stringify([filterA.id,filterA.createdAt]),sourceDecision:null,childDecision:null,sourceObservation:null,childObservation:null}
  const prepared=await planOutcomeSave({basis,result:'better',confirmed:true,recordedAt:filterB.createdAt+1,expectedRaw:null},globalThis.crypto.subtle)
  if(prepared.kind!=='write')throw Error('fixture')
  return wrapOutcomeBackupJson(JSON.stringify(filterCore),{version:1,active:[{key:prepared.key,raw:storedOutcomeRaw(prepared.raw,'active')}],archived:[],recovery:[]})
}
const ledger=JSON.stringify([{kind:'open',bag:'bag',bean:'lot',initialMg:20000}])
const v4=wrapBagBackup(v1,ledger)
describe('protected espresso backup v5',()=>{
  it('keeps bare and v1–v4 interpretations identical, exact wire and espresso bytes in v5',async()=>{
    const three=await v3()
    for(const wire of [original,v1,v2,three,v4,wrapBagBackup(three,ledger)]){
      const old=parseBagBackup(wire)
      expect(parseEspressoBackup(wire)).toEqual({...old,espressoShots:null})
      const wrapped=wrapEspressoBackup(wire,shots(A,B))
      expect(()=>parseBagBackup(wrapped)).toThrow()
      expect(JSON.parse(wrapped).wire).toBe(wire)
      expect(parseEspressoBackup(wrapped)).toEqual({...old,espressoShots:shots(A,B)})
    }
  })
  it('rejects nested/hidden fields, divergent identities and malformed raw before write',()=>{
    const valid=wrapEspressoBackup(v4,shots(A,B))
    for(const raw of [JSON.stringify({...core,espressoShots:shots(A)}),
      JSON.stringify({app,version:1,data:{...core,espressoShots:shots(A)}}),
      JSON.stringify({app,version:4,wire:JSON.stringify({...core,espressoShots:shots(A)}),ledger}),
      JSON.stringify({app,version:5,wire:valid,espressoShots:shots(A)}),
      valid.replace('"version":5','"version":5,"version":5'),
      JSON.stringify({app,version:5,wire:v4,espressoShots:shots(B)})])expect(()=>parseEspressoBackup(raw)).toThrow()
    for(const wire of ['{}',JSON.stringify({...core,app:'another'}),JSON.stringify({...core,version:99}),JSON.stringify({...core,futureShots:['unknown']})]){
      expect(()=>parseEspressoBackup(JSON.stringify({app,version:5,wire,espressoShots:shots(A)}))).toThrow()
      expect(()=>wrapEspressoBackup(wire,shots(A))).toThrow()
    }
    expect(()=>parseEspressoBackup(original.replace('"version": 1','"version": 1,"version": 1'))).toThrow(/дублирующиеся/)
  })
  it('legacy absence no writes; divergent shared ID blocks; stale commit never rolls back another writer',()=>{
    let raw:string|null=shots(A)
    const storage={getItem:vi.fn((key:string)=>key===ESPRESSO_SHOTS_KEY?raw:null),setItem:vi.fn((_key:string,next:string)=>{raw=next}),removeItem:vi.fn(()=>{raw=null})}
    expect(planEspressoRestore(raw,null,storage)).toBeNull()
    expect(()=>planEspressoRestore(raw,shots({...A,doseG:16}),storage)).toThrow()
    const commit=planEspressoRestore(raw,shots(A,B),storage)
    raw=shots(A,B)
    expect(commit?.()).toBe(false)
    expect(storage.setItem).not.toHaveBeenCalled();expect(storage.removeItem).not.toHaveBeenCalled()
  })
})

it('V6 keeps shot use and source together, V4/V5 must not carry a detached movement',()=>{
  const shot={...A,doseG:18,context:{version:1,lot:{id:'lot',name:'Test',createdAt:1}}}
  const espressoShots=JSON.stringify({version:2,shots:[shot]})
  const ledger=JSON.stringify([{kind:'open',bag:'A',bean:'lot',initialMg:20000},
    {kind:'espresso',bag:'A',revision:0,shotId:A.id,recordedAt:A.recordedAt,bean:'lot',lotCreatedAt:1,actualMg:18000}])
  const v4=JSON.stringify({app,version:4,wire:original,ledger})
  expect(()=>parseBagBackup(v4)).toThrow()
  expect(()=>parseEspressoBackup(JSON.stringify({app,version:5,wire:v4,espressoShots}))).toThrow()
  const file={app,version:6,wire:original,ledger,espressoShots}
  for(const patch of [{doseG:19},{id:'other'},{recordedAt:101},{context:{...shot.context,lot:{...shot.context.lot,createdAt:2}}}]){
    expect(()=>parseEspressoBackup(JSON.stringify({...file,espressoShots:JSON.stringify({version:2,shots:[{...shot,...patch}]})}))).toThrow()
  }
  expect(parseEspressoBackup(JSON.stringify(file))).toMatchObject({ledger,espressoShots})
})
