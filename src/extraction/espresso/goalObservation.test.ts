import {describe,expect,it,vi} from 'vitest'
import {stableJson} from '../../sync/merge'
import {appendShot,appendOutcome,appendGoalObservation,readJournal,mergeShotJournals,type EspressoShotV1} from './shotJournal'
import {pairWitness,type ShotOutcome} from './shotOutcome'
import {parseEspressoBackup,wrapEspressoBackup} from './shotBackup'
import {planEspressoRestore} from './shotJournalStorage'
import {goalObservationDraft} from './goalObservation'
const context={version:1 as const,lot:{id:'lot',name:'Тест',createdAt:1,roastDate:'2026-10-10'},water:{id:'w',name:'Вода',gh:60},grind:{grinder:{id:'eureka-drogheria',profileId:'01234567-1234-4321-8123-456789abcdef'},setting:'6.1'},machine:'M',basket:'B',temperatureC:93,pressureBar:6}
const a:EspressoShotV1={id:'a',recordedAt:100,source:'user_reported',doseG:15.5,beverageG:36.2,seconds:26,tdsPercent:8.97,context}
const b:EspressoShotV1={...a,id:'b',recordedAt:200,beverageG:33.8,seconds:25,tdsPercent:9.76}
const c:EspressoShotV1={...b,id:'c',recordedAt:300,beverageG:35.5,trialOf:{contract:'espresso-output-v1',shotId:'b',recordedAt:200,expectedOutputG:35.5}}
const legacy=appendShot(appendShot(appendShot(null,a),b),c)
const sharp:ShotOutcome={version:1,goal:'sharp',childId:c.id,pair:pairWitness(b,c)!,preparationAndTastingConfirmed:true,onlyOutputChanged:true,sharpness:'less',pleasant:'preserved'}
const old=appendOutcome(legacy,sharp)
const entry={version:1,sourceId:a.id,childId:b.id,pair:stableJson([a,b]),goal:'sweetness',preserve:'strength',verdict:'better',preserved:'preserved',preparationAndTastingConfirmed:true,onlyOutputChanged:true} as const
const wire=(goals:unknown[]=[entry],shots:EspressoShotV1[]=JSON.parse(old).shots,outcomes:unknown[]=JSON.parse(old).outcomes)=>JSON.stringify({version:4,shots,outcomes,goalObservations:goals})
const core=JSON.stringify({app:'brewmate',version:1,logs:[],recipes:[],beans:[],sessions:[],deleted:{}})
const app='brewmate-measurements-backup'
const v5=(espressoShots:string)=>JSON.stringify({app,version:5,wire:core,espressoShots})
const ledger=JSON.stringify([{kind:'open',bag:'A',bean:'lot',initialMg:20000},{kind:'espresso',bag:'A',revision:0,shotId:'a',recordedAt:100,bean:'lot',lotCreatedAt:1,actualMg:15500}])
const v6=(espressoShots:string)=>JSON.stringify({app,version:6,wire:core,ledger,espressoShots})

describe('V4 compatible journal reader (no new observations written by this stage)',()=>{
  it('accepts V4 with old shots and verdicts without erasing any of them',()=>{
    const result=readJournal(wire())
    expect(result.shots).toEqual(readJournal(old).shots)
    expect(result.outcomes).toEqual([sharp])
    expect(result.goalObservations).toEqual([entry])
    expect(readJournal(wire([entry],[a,b,c],[])).outcomes).toEqual([])
  })
  it('legacy V1–V3 and absence preserve bytes without migrating on read or merge',()=>{
    const {context:_,...aV1}=a
    const v1=appendShot(null,aV1)
    for(const raw of [null,v1,legacy,old]){
      expect(readJournal(raw).goalObservations).toEqual([])
      expect(mergeShotJournals(raw,null)).toBe(raw)
      expect(mergeShotJournals(raw,raw)).toBe(raw)
    }
    expect(mergeShotJournals(wire(),old)).toBe(wire())
    expect(mergeShotJournals(old,wire())).toBe(wire())
    expect(mergeShotJournals(null,wire())).toBe(wire())
  })
  it('recognizes unknown separately from same and no preservation goal',()=>{
    const goals=['bitter','dry','sweetness'].map(goal=>({...entry,goal,verdict:'unknown',preserved:'unknown'}))
    expect(readJournal(wire(goals)).goalObservations).toEqual(goals)
    const noKeep={...entry,preserve:'none',preserved:null,verdict:'same'}
    expect(readJournal(wire([noKeep])).goalObservations).toEqual([noKeep])
  })
  it('rejects stale, invalid, contradictory and incomplete observations before returning bytes',()=>{
    for(const patch of [{pair:'stale'},{sourceId:'missing'},{childId:'a'},{goal:'sharp'},{goal:'sweetness',preserve:'sweetness'},{preserve:'none'},{preserved:''},{verdict:''},{preparationAndTastingConfirmed:false},{onlyOutputChanged:false},{extra:'unknown'}])expect(()=>readJournal(wire([{...entry,...patch}]))).toThrow()
    const changed={...b,context:{...context,pressureBar:9}}
    expect(()=>readJournal(wire([{...entry,pair:stableJson([a,changed])}],[a,changed],[]))).toThrow()
    expect(()=>mergeShotJournals(wire(),wire([{...entry,preserved:'lost'}]))).toThrow()
    expect(()=>mergeShotJournals(wire(),appendShot(null,{...a,beverageG:35}))).toThrow()
  })
  it('rejects malformed, duplicate or unrecognized wire fields',()=>{
    const raw=wire(),value=JSON.parse(raw)
    for(const invalid of [raw.replace('"version":4','"version":4,"version":4'),JSON.stringify({...value,goalObservations:[]}),wire([entry,entry]),JSON.stringify({...value,extra:true}),JSON.stringify({...value,outcomes:null}),JSON.stringify({...value,shots:value.shots.map((s:EspressoShotV1)=>s.id==='a'?{...s,seconds:24}:s)})])expect(()=>readJournal(invalid)).toThrow()
  })
  it('ordinary shot or old sharp verdict saves and backup merge never drop new observations',()=>{
    const pre=wire([entry],[a,b,c],[])
    expect(appendOutcome(pre,sharp)).toBe(wire())
    const extra={...a,id:'next',recordedAt:400}
    const newer=appendShot(wire(),extra)
    expect(readJournal(newer).shots).toHaveLength(4)
    expect(readJournal(newer).goalObservations).toEqual([entry])
    expect(appendShot(newer,extra)).toBe(newer)
    expect(mergeShotJournals(newer,wire())).toBe(newer)
    expect(mergeShotJournals(wire(),newer)).toBe(newer)
    const together=mergeShotJournals(wire(),wire([{...entry,goal:'dry'}]))
    expect(readJournal(together).goalObservations).toHaveLength(2)
  })
  it('V5/V6 retain exact bytes and bag anchors; conflicting import never starts a write',()=>{
    for(const file of [v5(wire()),v6(wire())]){
      expect(parseEspressoBackup(file).espressoShots).toBe(wire())
      expect(parseEspressoBackup(wrapEspressoBackup(core,wire(),JSON.parse(file).ledger)).espressoShots).toBe(wire())
    }
    expect(parseEspressoBackup(v6(wire())).ledger).toBe(ledger)
    expect(()=>parseEspressoBackup(v6(wire()).replace('15500','15400'))).toThrow()
    expect(()=>parseEspressoBackup(v5(wire()).replace('"version":5','"version":5,"version":5'))).toThrow()
    const storage={getItem:vi.fn(()=>wire()),setItem:vi.fn(),removeItem:vi.fn()}
    expect(()=>planEspressoRestore(wire(),wire([{...entry,verdict:'worse'}]),storage)).toThrow()
    expect(planEspressoRestore(wire(),null,storage)).toBeNull()
    expect(planEspressoRestore(wire(),old,storage)).toBeNull()
    expect(storage.setItem).not.toHaveBeenCalled();expect(storage.removeItem).not.toHaveBeenCalled()
  })
})


describe('V4 explicit goal save',()=>{
  it('only a complete confirmed pair produces a draft; unknown is explicit rather than inferred',()=>{
    const input={goal:'sweetness',preserve:'strength',verdict:'better',preserved:'preserved',confirmed:true} as const
    expect(goalObservationDraft(a,b,input)).toEqual(entry)
    for(const patch of [{goal:''},{preserve:''},{preserve:'sweetness'},{verdict:''},{preserved:''},{confirmed:false}] as const)expect(goalObservationDraft(a,b,{...input,...patch})).toBeNull()
    expect(goalObservationDraft(null,b,input)).toBeNull()
    expect(goalObservationDraft(a,{...b,context:{...context,pressureBar:9}},input)).toBeNull()
    expect(goalObservationDraft(a,b,{...input,verdict:'unknown',preserved:'unknown'})).toMatchObject({verdict:'unknown',preserved:'unknown'})
    expect(goalObservationDraft(a,b,{...input,preserve:'none',preserved:''})).toMatchObject({preserve:'none',preserved:null})
  })
  it('first write creates V4 exactly; old sharp outcomes intact; no replay or overwrite',()=>{
    const next=appendGoalObservation(old,entry)
    expect(next).toBe(wire())
    expect(appendGoalObservation(next,entry)).toBe(next)
    expect(()=>appendGoalObservation(next,{...entry,verdict:'worse'})).toThrow()
    expect(()=>appendGoalObservation(appendShot(appendShot(null,{...a,seconds:23}),b),entry)).toThrow()
    expect(readJournal(appendGoalObservation(next,{...entry,goal:'dry',verdict:'unknown',preserved:'unknown'})).goalObservations).toHaveLength(2)
  })
})
