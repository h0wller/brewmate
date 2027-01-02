import {afterEach,expect,it,vi} from 'vitest'
import type {BrewLog} from '../types'
import {createBrewLogProvenance} from './provenance'
import {sourceKey} from './cupDecision'
import {brewObservationKey} from './brewObservation'
import {freshStrengthOutcome,strengthOutcomeKey,type StrengthPair} from './strengthOutcome'
import {saveStrengthOutcome,readStrengthHistory,verifyStrengthHistory} from './temperatureOutcomeStorage'

const grinder={id:'timemore-c3-esp',label:'Своя',profileId:'11111111-1111-4111-8111-111111111111'}
const water={name:'Своя',gh:60,alkalinity:30,tds:100}
function cup(id:string,doseG:number,createdAt:number):BrewLog{
  const row:BrewLog={id,recipeId:'recipe-'+id,title:'V60',method:'v60',beanId:'bean',beanRoastDate:'2026-10-10',
    doseG,waterG:250,tempC:93,grind:{grinder,setting:'24 клика',size:'medium'},waterSnapshot:water,waterPlan:water,
    steps:[{duration:45,pourTo:45},{duration:45,pourTo:150},{duration:90,pourTo:250}],
    createdAt,updatedAt:createdAt,startedAt:createdAt-180000,durationS:180}
  return {...row,provenance:createBrewLogProvenance(row,createdAt)}
}
const s=cup('s',15,1700000000000),c=cup('c',14.3,s.createdAt+181000)
const anchor=(v:BrewLog)=>({logId:v.id,createdAt:v.createdAt,startedAt:v.startedAt})
const pair:StrengthPair={source:anchor(s),child:anchor(c),axis:'doseG',goal:'too-strong'}
const answers={flow:'normal' as const,finish:'with-timer' as const,pourCount:3,pouringDurationS:180}
const key=strengthOutcomeKey(pair)!
const link=sourceKey(c.recipeId!)
const report=(row:BrewLog)=>JSON.stringify({version:1,source:'user_reported',recordedAtMs:row.createdAt,
  cup:anchor(row),context:{method:'v60',recipeId:row.recipeId,durationS:row.durationS,durationSource:row.provenance?.fields?.durationS??null},answers})
const realCrypto=globalThis.crypto
function fixture(){
  const data=new Map([['brewmate.logs.v1',JSON.stringify([c,s])],['brewmate.deleted.v1','{}'],['brewmate.grinder.v1',JSON.stringify({grinder,calibration:{}})],
    [link,JSON.stringify([s.id,s.createdAt])],[brewObservationKey(s)!,report(s)],[brewObservationKey(c)!,report(c)]])
  let locked=false,readFailure=false
  const get=vi.fn((k:string)=>{if(readFailure)throw Error('unreadable');return data.get(k)??null})
  const set=vi.fn((k:string,v:string)=>{expect(locked).toBe(true);data.set(k,v)})
  vi.stubGlobal('localStorage',{get length(){return data.size},key:(i:number)=>[...data.keys()][i]??null,getItem:get,setItem:set})
  vi.stubGlobal('navigator',{locks:{request:async(_name:unknown,_options:unknown,run:(lock:unknown)=>unknown)=>{
    expect(locked).toBe(false);locked=true;try{return run({})}finally{locked=false}
  }}})
  const fresh=freshStrengthOutcome(pair,answers,data);if(!fresh)throw Error('fresh')
  return {data,set,get,request:{pair,answers,result:'better' as const,confirmation:fresh.confirmation,stillCurrent:()=>true},
    unreadable:()=>{readFailure=true},readable:()=>{readFailure=false},locked:()=>locked}
}
afterEach(()=>vi.unstubAllGlobals())
it.each(['better','worse','same','unknown'] as const)('explicit %s writes one exact active envelope; repeat same verdict no writes',async result=>{
  const f=fixture(),before=new Map(f.data),request={...f.request,result}
  expect(await saveStrengthOutcome(request)).toBe('saved')
  const raw=f.data.get(key)!
  expect(JSON.parse(JSON.parse(raw).recordRaw)).toMatchObject({version:3,pair,result,confirmed:true})
  expect(JSON.parse(raw)).toMatchObject({version:1,lifecycle:'active'})
  expect(f.data).toEqual(new Map(before).set(key,raw));expect(f.set).toHaveBeenCalledTimes(1)
  expect(await saveStrengthOutcome(request)).toBe('saved');expect(f.set).toHaveBeenCalledTimes(1)
  expect(await saveStrengthOutcome({...request,result:result==='better'?'worse':'better'})).toBe('conflict')
  expect(f.data.get(key)).toBe(raw)
  const history=readStrengthHistory(anchor(c));expect(history.kind).toBe('candidate')
  if(history.kind!=='candidate')throw Error('history')
  expect(await verifyStrengthHistory(history)).toBe(true)
  f.data.delete(link);expect(await verifyStrengthHistory(history)).toBe(false)
  expect(f.data.get(key)).toBe(raw)
})
it('preflight false, stale during asynchronous hash, lost selection and opaque/archived raw refuse',async()=>{
  for(const scenario of ['preflight','stale','selection','opaque','archive'] as const){
    const f=fixture()
    if(scenario==='opaque')f.data.set(key,'{"future":true}')
    if(scenario==='archive'){
      expect(await saveStrengthOutcome(f.request)).toBe('saved')
      const envelope=JSON.parse(f.data.get(key)!);envelope.lifecycle='archived';f.data.set(key,JSON.stringify(envelope));f.set.mockClear()
    }
    let current=scenario!=='preflight'
    if(scenario==='stale'||scenario==='selection')vi.stubGlobal('crypto',{subtle:{digest:async(...args:Parameters<SubtleCrypto['digest']>)=>{
      expect(f.locked()).toBe(false)
      if(scenario==='stale')f.data.delete(link);else current=false
      return realCrypto.subtle.digest(...args)
    }}})
    const before=f.data.get(key)
    expect(await saveStrengthOutcome({...f.request,stillCurrent:()=>current})).toBe('rejected')
    expect(f.set).not.toHaveBeenCalled();expect(f.data.get(key)).toBe(before)
    vi.unstubAllGlobals()
  }
})
it('attempted quota before write or unreadable after write is uncertain, never rollback; exact explicit retry',async()=>{
  for(const scenario of ['quota','postwrite','mismatch'] as const){
    const f=fixture()
    f.set.mockImplementationOnce((k,v)=>{
      if(scenario==='quota')throw Error('quota')
      f.data.set(k,scenario==='mismatch'?v+' ':v)
      if(scenario==='postwrite')f.unreadable()
    })
    expect(await saveStrengthOutcome(f.request)).toBe('uncertain');expect(f.set).toHaveBeenCalledTimes(1)
    f.readable();const raw=f.data.get(key)
    expect(await saveStrengthOutcome(f.request)).toBe('saved')
    if(raw===undefined)expect(f.set).toHaveBeenCalledTimes(2)
    else {expect(f.set).toHaveBeenCalledTimes(1);expect(f.data.get(key)).toBe(raw)}
    vi.unstubAllGlobals()
  }
})

it('fresh journal without a deletion key is valid; malformed or covering tombstone still refuses',async()=>{
  for(const raw of [null,'malformed',JSON.stringify({[c.id]:c.createdAt})]){
    const f=fixture(),deleted='brewmate.deleted.v1'
    if(raw===null)f.data.delete(deleted);else f.data.set(deleted,raw)
    const fresh=freshStrengthOutcome(pair,answers,f.data)
    if(raw===null){
      expect(fresh).toBeDefined()
      expect(await saveStrengthOutcome({...f.request,confirmation:fresh!.confirmation})).toBe('saved')
      expect(f.data.has(deleted)).toBe(false)
      expect(f.set).toHaveBeenCalledTimes(1)
      expect(f.set.mock.calls[0][0]).toBe(key)
    }else{
      expect(fresh).toBeUndefined()
      expect(await saveStrengthOutcome(f.request)).toBe('rejected')
      expect(f.set).not.toHaveBeenCalled()
    }
    vi.unstubAllGlobals()
  }
})
