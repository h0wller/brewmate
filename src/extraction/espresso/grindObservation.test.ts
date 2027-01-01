import {describe,expect,it,vi} from 'vitest'
import {stableJson} from '../../sync/merge'
import {appendGoalObservation,appendOutcome,appendShot,mergeShotJournals,readJournal,type EspressoShotV1} from './shotJournal'
import {parseEspressoBackup,wrapEspressoBackup} from './shotBackup'
import {planEspressoRestore} from './shotJournalStorage'

const grinder={id:'eureka-drogheria',label:'Моя',profileId:'01234567-1234-4321-8123-456789abcdef'}
const context={version:1 as const,lot:{id:'lot',name:'Тест',createdAt:1,roastDate:'2025-02-01'},
  water:{id:'water',name:'Вода',gh:70},machine:'M',basket:'B',temperatureC:92,pressureBar:9,
  grind:{grinder,setting:'5.1'}}
const source:EspressoShotV1={id:'source',recordedAt:100,source:'user_reported',doseG:18,beverageG:36,seconds:28,tdsPercent:9,context}
const child:EspressoShotV1={...source,id:'child',recordedAt:200,seconds:26,tdsPercent:9.5,
  context:{...context,grind:{...context.grind,setting:'5.2'}}}
const other:EspressoShotV1={...source,id:'other',recordedAt:250,beverageG:34}
const trial:EspressoShotV1={...source,id:'trial',recordedAt:300,beverageG:37,seconds:null,tdsPercent:null,
  trialOf:{contract:'espresso-output-v1',shotId:'source',recordedAt:100,expectedOutputG:37.8}}
const goalEntry={version:1,sourceId:'source',childId:'other',pair:stableJson([source,other]),goal:'sweetness',preserve:'strength',verdict:'better',preserved:'preserved',preparationAndTastingConfirmed:true,onlyOutputChanged:true} as const
const grindEntry={version:1,sourceId:'source',childId:'child',pair:stableJson([source,child]),changed:'grind',goal:'sweetness',preserve:'strength',verdict:'better',preserved:'preserved',preparationAndTastingConfirmed:true} as const
const sharp={version:1,goal:'sharp',childId:'trial',pair:stableJson([source,trial]),preparationAndTastingConfirmed:true,onlyOutputChanged:true,sharpness:'less',pleasant:'preserved'} as const
const wire=(grind:unknown[]=[grindEntry],shots:EspressoShotV1[]=[source,child],extra:{goals?:unknown[];outcomes?:unknown[]}={})=>
  JSON.stringify({version:5,shots,outcomes:extra.outcomes??[],goalObservations:extra.goals??[],grindObservations:grind})
const v4=(goals:unknown[]=[goalEntry],shots:EspressoShotV1[]=[source,other],outcomes:unknown[]=[])=>
  JSON.stringify({version:4,shots,outcomes,goalObservations:goals})
const core=JSON.stringify({app:'brewmate',version:1,logs:[],recipes:[],beans:[],sessions:[],deleted:{}})
const app='brewmate-measurements-backup'
const ledger=JSON.stringify([{kind:'open',bag:'A',bean:'lot',initialMg:20000},{kind:'espresso',bag:'A',revision:0,shotId:'source',recordedAt:100,bean:'lot',lotCreatedAt:1,actualMg:18000}])

describe('V5 grind comparison reader (no writer in this checkpoint)',()=>{
  it('accepts V5 and keeps legacy shots, sharp outcomes and V4 goal observations exact',()=>{
    const raw=wire([grindEntry],[source,child,other,trial],{goals:[goalEntry],outcomes:[sharp]})
    const result=readJournal(raw)
    expect(result.shots).toEqual([source,child,other,trial])
    expect(result.outcomes).toEqual([sharp])
    expect(result.goalObservations).toEqual([goalEntry])
    expect(result.grindObservations).toEqual([grindEntry])
    expect(readJournal(v4()).goalObservations).toEqual([goalEntry])
    expect(readJournal(v4()).grindObservations).toEqual([])
  })

  it('reads exact V1–V4 journals without migrating or deleting grind memory on legacy merge',()=>{
    const {context:_,...contextless}=source
    const v1=appendShot(null,contextless)
    const v2=appendShot(null,source)
    const v3=appendOutcome(v2,sharp)
    for(const raw of [null,v1,v2,v3,v4()]){
      expect(readJournal(raw).grindObservations).toEqual([])
      expect(mergeShotJournals(raw,null)).toBe(raw)
      expect(mergeShotJournals(raw,raw)).toBe(raw)
    }
    const saved=wire()
    expect(mergeShotJournals(saved,v4())).toBe(saved)
    expect(mergeShotJournals(v4(),saved)).toBe(wire())
    expect(mergeShotJournals(saved,null)).toBe(saved)
  })

  it('requires semantically different settings and identical actual conditions and output',()=>{
    expect(recordedGrind(wire())).toBe(true)
    for(const spelling of ['5,1',' 5.1 ','5.10']){
      const equal={...child,context:{...child.context,grind:{...child.context.grind,setting:spelling}}}
      expect(()=>readJournal(wire([{...grindEntry,pair:stableJson([source,equal])}],[source,equal]))).toThrow()
    }
    const zp6={...grinder,id:'1zpresso-zp6',label:'ZP6'}
    const dialSource={...source,context:{...context,grind:{grinder:zp6,setting:'1-4-5'}}}
    const dialEqual={...child,context:{...child.context,grind:{grinder:zp6,setting:'135'}}}
    expect(()=>readJournal(wire([{...grindEntry,sourceId:'source',pair:stableJson([dialSource,dialEqual])}],[dialSource,dialEqual]))).toThrow()
    const dialChild={...child,context:{...child.context,grind:{grinder:zp6,setting:'1-4-6'}}}
    expect(recordedGrind(wire([{...grindEntry,pair:stableJson([dialSource,dialChild])}],[dialSource,dialChild]))).toBe(true)

    const variant=(patch:(c:EspressoShotV1)=>EspressoShotV1)=>{
      const next=patch(child)
      return wire([{...grindEntry,pair:stableJson([source,next])}],[source,next])
    }
    for(const raw of [
      variant(c=>({...c,context:{...c.context,machine:'M2'}})),
      variant(c=>({...c,context:{...c.context,basket:'B2'}})),
      variant(c=>({...c,context:{...c.context,water:{...c.context!.water!,gh:80}}})),
      variant(c=>({...c,context:{...c.context,lot:{...c.context!.lot!,roastDate:'2025-03-01'}}})),
      variant(c=>({...c,context:{...c.context,grind:{...c.context!.grind!,grinder:{...grinder,profileId:'11111111-2222-4333-8444-555555555555'}}}})),
      variant(c=>({...c,context:{...c.context,grind:{...c.context!.grind!,grinder:{...grinder,id:'other'}}}})),
      variant(c=>({...c,context:{...c.context,grind:{...c.context!.grind!,redClix:true}}})),
      variant(c=>({...c,context:{...c.context,temperatureC:93}})),
      variant(c=>({...c,context:{...c.context,pressureBar:10}})),
      variant(c=>({...c,doseG:19})),
      variant(c=>({...c,beverageG:35})),
      variant(c=>({...c,context:{...c.context,machine:'не знаю'}})),
      variant(c=>({...c,context:{...c.context,machine:undefined}})),
      variant(c=>({...c,context:{...c.context,water:undefined}})),
      variant(c=>({...c,context:{...c.context,grind:{grinder}}})),
    ])expect(()=>readJournal(raw)).toThrow()
    // The immutable pair anchor must match the exact two recorded shots even
    // when only a measured result (time) changed.
    expect(()=>readJournal(wire([grindEntry],[source,{...child,seconds:25}]))).toThrow()
  })

  it('keeps unknown, same and no preservation distinct and rejects malformed records',()=>{
    for(const [goal,verdict,preserve,preserved] of [
      ['bitter','unknown','sweetness','unknown'],
      ['sweetness','same','none',null],
      ['dry','worse','pleasant','lost'],
    ] as const){
      expect(readJournal(wire([{...grindEntry,goal,verdict,preserve,preserved}])).grindObservations)
        .toEqual([{...grindEntry,goal,verdict,preserve,preserved}])
    }
    for(const patch of [
      {pair:'stale'},{sourceId:'missing'},{childId:'source'},{sourceId:'child',childId:'source'},
      {changed:'output'},{changed:undefined},{onlyOutputChanged:true},{preparationAndTastingConfirmed:false},
      {goal:'sharp'},{goal:'sweetness',preserve:'sweetness'},{preserve:'none'},{preserve:'none',preserved:'preserved'},
      {preserve:'sweetness',preserved:null},{preserved:''},{verdict:''},{extra:'unknown'},
    ] as Record<string,unknown>[])expect(()=>readJournal(wire([{...grindEntry,...patch}]))).toThrow()
    expect(()=>readJournal(wire([grindEntry,grindEntry]))).toThrow()
    expect(()=>readJournal(wire([{...goalEntry,onlyOutputChanged:true}]))).toThrow()
    const raw=wire(),value=JSON.parse(raw)
    for(const invalid of [
      raw.replace('"version":5','"version":5,"version":5'),
      JSON.stringify({...value,grindObservations:[]}),
      JSON.stringify({...value,goalObservations:undefined}),
      JSON.stringify({...value,extra:true}),
      JSON.stringify({...value,outcomes:null}),
      JSON.stringify({...value,shots:value.shots.map((s:EspressoShotV1)=>s.id==='source'?{...s,seconds:24}:s)}),
      v4([grindEntry],[source,other]),
      JSON.stringify({...JSON.parse(v4()),grindObservations:[grindEntry]}),
    ])expect(()=>readJournal(invalid)).toThrow()
  })

  it('legacy mutations preserve grind observations and never create one',()=>{
    const withOutcome=wire([grindEntry],[source,child,other,trial])
    const nextOutcome=appendOutcome(withOutcome,sharp)
    expect(readJournal(nextOutcome)).toMatchObject({outcomes:[sharp],grindObservations:[grindEntry]})
    expect(JSON.parse(nextOutcome).version).toBe(5)
    const withGoal=wire([grindEntry],[source,child,other])
    const unknownGoal={...goalEntry,verdict:'unknown',preserved:'unknown'} as const
    const nextGoal=appendGoalObservation(withGoal,unknownGoal)
    expect(readJournal(nextGoal)).toMatchObject({goalObservations:[unknownGoal],grindObservations:[grindEntry]})
    expect(JSON.parse(nextGoal).version).toBe(5)
    expect(appendGoalObservation(nextGoal,unknownGoal)).toBe(nextGoal)
    expect(()=>appendGoalObservation(nextGoal,{...unknownGoal,verdict:'worse'})).toThrow()
    const nextShot=appendShot(withGoal,{...source,id:'next',recordedAt:400})
    expect(readJournal(nextShot).shots).toHaveLength(3)
    expect(readJournal(nextShot).grindObservations).toEqual([grindEntry])
    expect(JSON.parse(nextShot).version).toBe(5)
    expect(appendShot(nextShot,{...source,id:'next',recordedAt:400})).toBe(nextShot)
  })

  it('merges repeated imports, rejects conflicts and same-ID differences before any write',()=>{
    const saved=wire()
    expect(mergeShotJournals(saved,saved)).toBe(saved)
    expect(()=>mergeShotJournals(saved,JSON.stringify({version:2,shots:[source,{...child,seconds:24}]}))).toThrow(/уже существует/)
    expect(()=>mergeShotJournals(saved,wire([{...grindEntry,verdict:'worse'}]))).toThrow(/уже сохранён другой результат/)
    const together=mergeShotJournals(saved,wire([{...grindEntry,goal:'dry',preserve:'sweetness',verdict:'same',preserved:'unknown'}]))
    expect(readJournal(together).grindObservations).toHaveLength(2)
    const storage={getItem:vi.fn(()=>saved),setItem:vi.fn(),removeItem:vi.fn()}
    for(const incoming of [null,saved,v4(),wire([{...grindEntry,verdict:'worse'}]),wire([{...grindEntry,changed:'output'}])]){
      try{expect(planEspressoRestore(saved,incoming,storage)).toBeNull()}catch{/* rejected before write */}
    }
    expect(storage.setItem).not.toHaveBeenCalled();expect(storage.removeItem).not.toHaveBeenCalled()
  })

  it('validates V5/V6 backups and keeps the ledger anchor and exact journal bytes',()=>{
    const saved=wire()
    for(const file of [
      JSON.stringify({app,version:5,wire:core,espressoShots:saved}),
      JSON.stringify({app,version:6,wire:core,ledger,espressoShots:saved}),
    ])expect(parseEspressoBackup(file).espressoShots).toBe(saved)
    expect(parseEspressoBackup(JSON.stringify({app,version:6,wire:core,ledger,espressoShots:saved})).ledger).toBe(ledger)
    const v5=wrapEspressoBackup(core,saved),v6=wrapEspressoBackup(core,saved,ledger)
    expect(JSON.parse(v5)).toMatchObject({version:5,espressoShots:saved})
    expect(JSON.parse(v6)).toMatchObject({version:6,espressoShots:saved,ledger})
    expect(parseEspressoBackup(v5).espressoShots).toBe(saved)
    expect(parseEspressoBackup(v6).espressoShots).toBe(saved)
    expect(()=>parseEspressoBackup(JSON.stringify({app,version:6,wire:core,ledger:ledger.replace('18000','17900'),espressoShots:saved}))).toThrow()
    expect(()=>parseEspressoBackup(v5.replace('"version":5','"version":5,"version":5'))).toThrow()
    expect(()=>parseEspressoBackup(JSON.stringify({app,version:5,wire:core,espressoShots:wire([{...grindEntry,changed:'output'}])}))).toThrow()
    expect(()=>wrapEspressoBackup(core,wire([{...grindEntry,changed:'output'}]))).toThrow()
    expect(parseEspressoBackup(core).espressoShots).toBeNull()
  })
})

function recordedGrind(raw:string){
  return readJournal(raw).grindObservations.length===1
}
