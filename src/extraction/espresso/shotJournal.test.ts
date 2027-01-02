import {pairWitness,type ShotOutcome} from './shotOutcome'
import {contextConflict} from './shotContext'
import {describe,expect,it} from 'vitest'
import {appendOutcome,appendShot,mergeShotJournals,parseShotJournal,prepareShot,shotStats,type EspressoShotV1} from './shotJournal'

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

it('keeps old shots intact and protects versioned context on retry and restore',()=>{
  const legacy=wire(A)
  const context={version:1 as const,lot:{id:'a',name:'А',createdAt:1},water:{id:'b',name:'Б',unit:'mass' as const,ghMgKg:90},
    grind:{grinder:{id:'custom',label:'Ручная'},setting:'6.1'},machine:'M',basket:'B',temperatureC:93,pressureBar:8}
  const child={...B,context}
  const next=appendShot(legacy,child)
  expect(JSON.parse(next)).toEqual({version:2,shots:[A,child]})
  expect(appendShot(next,child)).toBe(next)
  expect(mergeShotJournals(next,legacy)).toBe(next)
  expect(mergeShotJournals(legacy,next)).toBe(next)
  expect(mergeShotJournals(next,next)).toBe(next)
  expect(()=>mergeShotJournals(next,wire(A,B))).toThrow()
  expect(()=>appendShot(next,{...child,context:{...context,pressureBar:9}})).toThrow()
  expect(()=>parseShotJournal(wire(A,child))).toThrow()
  for(const bad of [{version:2},{source:'plan'},{pressureBar:-1},{lot:null},{water:{...context.water,gh:1}},
    {grind:{setting:'6.1'}},{machine:''},{basket:123},{temperatureC:'93'}]){
    expect(()=>parseShotJournal(JSON.stringify({version:2,shots:[A,{...child,context:{...context,...bad}}]}))).toThrow()
  }
})

it('known conflicting settings or water veto comparison',()=>{
  const a={version:1 as const,water:{id:'w',name:'W',gh:60},grind:{grinder:{id:'custom'},setting:'6.1'}}
  expect(contextConflict(a,{...a,water:{...a.water,gh:65}})).toBe(true)
  expect(contextConflict(a,{...a,grind:{...a.grind,setting:'6.2'}})).toBe(true)
  expect(contextConflict(a,a)).toBe(false)
})

it('requires immutable comparable pair and consent, merges once and protects against competing verdicts',()=>{
  const context={version:1 as const,lot:{id:'lot',name:'А',createdAt:1,roastDate:'2026-10-10'},
    water:{id:'w',name:'W',gh:60},grind:{grinder:{id:'timemore-c3-esp',profileId:'01234567-1234-4321-8123-456789abcdef'},setting:'6.1'},
    machine:'M',basket:'B',temperatureC:93,pressureBar:9}
  const a={...A,context},b={...B,context}
  const before=appendShot(appendShot(null,a),b)
  const verdict:ShotOutcome={version:1,goal:'sharp',childId:b.id,pair:pairWitness(a,b)!,
    preparationAndTastingConfirmed:true,onlyOutputChanged:true,sharpness:'less',pleasant:'preserved'}
  const after=appendOutcome(before,verdict)
  expect(appendOutcome(after,verdict)).toBe(after)
  expect(mergeShotJournals(before,after)).toBe(after)
  expect(mergeShotJournals(after,before)).toBe(after)
  expect(parseShotJournal(after)).toEqual(parseShotJournal(before))
  expect(JSON.parse(appendShot(after,{...A,id:'new'})).outcomes).toEqual([verdict])
  const conflict=appendOutcome(before,{...verdict,pleasant:'lost'})
  expect(()=>mergeShotJournals(after,conflict)).toThrow()
  for(const change of [{goal:'other'},{onlyOutputChanged:false},{preparationAndTastingConfirmed:false},
    {sharpness:'unknown'},{pleasant:'unknown'},{pair:'stale'},{childId:a.id},{extra:true}]){
    expect(()=>appendOutcome(before,{...verdict,...change} as ShotOutcome)).toThrow()
  }
  for(const roastDate of ['неизвестно','2026-02-31','0000-01-01']){
    const bad={...context,lot:{...context.lot,roastDate}}
    const source={...a,context:bad},child={...b,context:bad}
    expect(parseShotJournal(appendShot(appendShot(null,source),child))).toHaveLength(2)
    expect(pairWitness(source,child)).toBeNull()
  }
  for(const field of Object.keys(context).filter(k=>k!=='version')){
    const missing={...context,[field]:undefined}
    expect(pairWitness({...a,context:missing},{...b,context:missing})).toBeNull()
  }
  for(const changed of [{doseG:16},{beverageG:36},{beverageG:33.8},{context:{...context,pressureBar:8}}])
    expect(pairWitness(a,{...b,...changed})).toBeNull()
  expect(()=>parseShotJournal(after.replace('"seconds":25','"seconds":24'))).toThrow()
})
