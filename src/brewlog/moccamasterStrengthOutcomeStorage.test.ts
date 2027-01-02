import {afterEach,expect,it,vi} from 'vitest'
import type {BrewLog} from '../types'
import {createBrewLogProvenance} from './provenance'
import {sourceKey} from './cupDecision'
import {freshMoccaOutcome,moccaOutcomeKey,type MoccaStrengthPair} from './moccamasterStrengthOutcome'
import {saveMoccaStrengthOutcome,readMoccaStrengthHistory,verifyMoccaStrengthHistory} from './moccamasterStrengthOutcomeStorage'

const grinder={id:'timemore-c3-esp',label:'Своя',profileId:'11111111-1111-4111-8111-111111111111'}
const water={name:'Своя',gh:60,alkalinity:30,tds:100}
function cup(id:string,doseG:number,createdAt:number):BrewLog{
  const row:BrewLog={id,recipeId:'recipe-'+id,title:'Moccamaster',method:'moccamaster',beanId:'bean',beanRoastDate:'2026-10-10',
    doseG,waterG:500,tempC:93,grind:{grinder,setting:'24 клика',size:'medium'},waterSnapshot:water,waterPlan:water,
    steps:[{duration:300,pourTo:500}],
    createdAt,updatedAt:createdAt,startedAt:createdAt-300000,durationS:300}
  return {...row,provenance:createBrewLogProvenance(row,createdAt)}
}
const s=cup('s',30,1700000000000),c=cup('c',28.5,s.createdAt+301000)
const anchor=(v:BrewLog)=>({logId:v.id,createdAt:v.createdAt,startedAt:v.startedAt})
const pair:MoccaStrengthPair={source:anchor(s),child:anchor(c),method:'moccamaster',axis:'doseG',goal:'too-strong'}
const attestation={sourceGoalConfirmed:true,samePreparationConfirmed:true} as const
const key=moccaOutcomeKey(pair)!
const link=sourceKey(c.recipeId!)
const realCrypto=globalThis.crypto
function fixture(){
  const data=new Map([['brewmate.logs.v1',JSON.stringify([c,s])],['brewmate.deleted.v1','{}'],['brewmate.grinder.v1',JSON.stringify({grinder,calibration:{}})],
    [link,JSON.stringify([s.id,s.createdAt])]])
  let locked=false,readFailure=false
  const get=vi.fn((k:string)=>{if(readFailure)throw Error('unreadable');return data.get(k)??null})
  const set=vi.fn((k:string,v:string)=>{expect(locked).toBe(true);data.set(k,v)})
  vi.stubGlobal('localStorage',{get length(){return data.size},key:(i:number)=>[...data.keys()][i]??null,getItem:get,setItem:set})
  vi.stubGlobal('navigator',{locks:{request:async(_name:unknown,_options:unknown,run:(lock:unknown)=>unknown)=>{
    expect(locked).toBe(false);locked=true;try{return run({})}finally{locked=false}
  }}})
  const fresh=freshMoccaOutcome(pair,attestation,data);if(!fresh)throw Error('fresh')
  return {data,set,get,request:{pair,attestation,result:'better' as const,confirmation:fresh.confirmation,stillCurrent:()=>true},
    unreadable:()=>{readFailure=true},readable:()=>{readFailure=false},locked:()=>locked}
}
afterEach(()=>vi.unstubAllGlobals())
it.each(['better','worse','same','unknown'] as const)('explicit %s writes one exact active envelope; repeat same verdict no writes',async result=>{
  const f=fixture(),before=new Map(f.data),request={...f.request,result}
  expect(await saveMoccaStrengthOutcome(request)).toBe('saved')
  const raw=f.data.get(key)!
  expect(JSON.parse(JSON.parse(raw).recordRaw)).toMatchObject({version:4,pair,result,confirmed:true})
  expect(JSON.parse(raw)).toMatchObject({version:1,lifecycle:'active'})
  expect(f.data).toEqual(new Map(before).set(key,raw));expect(f.set).toHaveBeenCalledTimes(1)
  expect(await saveMoccaStrengthOutcome(request)).toBe('saved');expect(f.set).toHaveBeenCalledTimes(1)
  expect(await saveMoccaStrengthOutcome({...request,result:result==='better'?'worse':'better'})).toBe('conflict')
  expect(f.data.get(key)).toBe(raw)
  const history=readMoccaStrengthHistory(anchor(c));expect(history.kind).toBe('candidate')
  if(history.kind!=='candidate')throw Error('history')
  expect(await verifyMoccaStrengthHistory(history)).toBe(true)
  f.data.delete(link);expect(await verifyMoccaStrengthHistory(history)).toBe(false)
  expect(f.data.get(key)).toBe(raw)
})
it('preflight false, stale during asynchronous hash, lost selection and opaque/archived raw refuse',async()=>{
  for(const scenario of ['preflight','stale','selection','opaque','archive'] as const){
    const f=fixture()
    if(scenario==='opaque')f.data.set(key,'{"future":true}')
    if(scenario==='archive'){
      expect(await saveMoccaStrengthOutcome(f.request)).toBe('saved')
      const envelope=JSON.parse(f.data.get(key)!);envelope.lifecycle='archived';f.data.set(key,JSON.stringify(envelope));f.set.mockClear()
    }
    let current=scenario!=='preflight'
    if(scenario==='stale'||scenario==='selection')vi.stubGlobal('crypto',{subtle:{digest:async(...args:Parameters<SubtleCrypto['digest']>)=>{
      expect(f.locked()).toBe(false)
      if(scenario==='stale')f.data.delete(link);else current=false
      return realCrypto.subtle.digest(...args)
    }}})
    const before=f.data.get(key)
    expect(await saveMoccaStrengthOutcome({...f.request,stillCurrent:()=>current})).toBe('rejected')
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
    expect(await saveMoccaStrengthOutcome(f.request)).toBe('uncertain');expect(f.set).toHaveBeenCalledTimes(1)
    f.readable();const raw=f.data.get(key)
    expect(await saveMoccaStrengthOutcome(f.request)).toBe('saved')
    if(raw===undefined)expect(f.set).toHaveBeenCalledTimes(2)
    else {expect(f.set).toHaveBeenCalledTimes(1);expect(f.data.get(key)).toBe(raw)}
    vi.unstubAllGlobals()
  }
})

it('fresh journal without a deletion key is valid; malformed or covering tombstone still refuses',async()=>{
  for(const raw of [null,'malformed',JSON.stringify({[c.id]:c.createdAt})]){
    const f=fixture(),deleted='brewmate.deleted.v1'
    if(raw===null)f.data.delete(deleted);else f.data.set(deleted,raw)
    const fresh=freshMoccaOutcome(pair,attestation,f.data)
    if(raw===null){
      expect(fresh).toBeDefined()
      expect(await saveMoccaStrengthOutcome({...f.request,confirmation:fresh!.confirmation})).toBe('saved')
      expect(f.data.has(deleted)).toBe(false)
      expect(f.set).toHaveBeenCalledTimes(1)
      expect(f.set.mock.calls[0][0]).toBe(key)
    }else{
      expect(fresh).toBeUndefined()
      expect(await saveMoccaStrengthOutcome(f.request)).toBe('rejected')
      expect(f.set).not.toHaveBeenCalled()
    }
    vi.unstubAllGlobals()
  }
})
