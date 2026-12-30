import {describe,expect,it} from 'vitest'
import {appendShot,mergeShotJournals,parseShotJournal,prepareShot,shotStats,type EspressoShotV1} from './shotJournal'

const A:EspressoShotV1={id:'shot-a',recordedAt:100,source:'user_reported',doseG:15.5,beverageG:33.8,seconds:25,tdsPercent:9.76}
const B:EspressoShotV1={id:'shot-b',recordedAt:200,source:'user_reported',doseG:15.5,beverageG:35.5,seconds:27,tdsPercent:9.2,trialOf:{contract:'espresso-output-v1',shotId:A.id,recordedAt:A.recordedAt,expectedOutputG:35.5}}
const wire=(...shots:EspressoShotV1[])=>JSON.stringify({version:1,shots})
describe('immutable espresso shot journal v1',()=>{
  it('stores actual reported measurements, derives EY only when TDS is known',()=>{
    expect(prepareShot({dose:'15,5',beverage:'33,8',seconds:'25',tds:'9,76'},A.id,A.recordedAt)).toEqual(A)
    expect(shotStats(A)).toMatchObject({ratio:33.8/15.5})
    expect(shotStats(A).ey).toBeCloseTo(21.3,1)
    expect(shotStats({...A,tdsPercent:null}).ey).toBeNull()
    expect(prepareShot({dose:'15,5',beverage:'33,8',seconds:'',tds:''},A.id,A.recordedAt)).toMatchObject({seconds:null,tdsPercent:null})
  })
  it('strict parser protects invalid local/backup bytes and unrecognized format',()=>{
    const bad=['','{}','{"version":1,"version":1,"shots":[]}',JSON.stringify({version:2,shots:[]}),wire({...A,doseG:0}),wire({...A,doseG:1e-320,tdsPercent:null}),wire({...A,beverageG:33.80001}),wire({...A,tdsPercent:100}),wire({...A,recordedAt:-1}),wire({...A,id:'a/b'}),wire({...A,source:'ble'} as never),wire({...A,waterG:35} as never),wire(A,A),wire(A,B).replace('15.5','15.5000000000000001')]
    for(const s of bad)expect(()=>parseShotJournal(s)).toThrow()
    expect(parseShotJournal(null)).toEqual([])
    expect(parseShotJournal(wire(A,B))).toEqual([A,B])
  })
  it('requires exact immutable source anchor and a real bounded proposed output',()=>{
    expect(()=>parseShotJournal(wire(B))).toThrow()
    expect(()=>parseShotJournal(wire(A,{...B,trialOf:{...B.trialOf!,recordedAt:99}}))).toThrow()
    expect(()=>parseShotJournal(wire(A,{...B,trialOf:{...B.trialOf!,expectedOutputG:40}}))).toThrow()
    expect(()=>parseShotJournal(wire({...A,trialOf:{contract:'espresso-output-v1',shotId:A.id,recordedAt:A.recordedAt,expectedOutputG:35.5}}))).toThrow()
    expect(parseShotJournal(wire(A,{...B,doseG:16,beverageG:37}))).toHaveLength(2) // actual other conditions preserved, not certified comparable
  })
  it('exact retry or duplicate backup no-op; divergent reuse rejected before mutation',()=>{
    const local=wire(A)
    expect(appendShot(local,A)).toBe(local)
    expect(appendShot(local,B)).toBe(wire(A,B))
    expect(()=>appendShot(local,{...A,doseG:16})).toThrow()
    expect(mergeShotJournals(local,null)).toBe(local)
    expect(mergeShotJournals(wire(A,B),wire(A))).toBe(wire(A,B))
    expect(mergeShotJournals(local,wire(A,B))).toBe(wire(A,B))
    expect(()=>mergeShotJournals(local,wire({...A,beverageG:32}))).toThrow()
    expect(()=>mergeShotJournals('broken',wire(A))).toThrow()
  })
})
