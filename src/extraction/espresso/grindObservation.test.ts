import {grindRepeats,verifyGrindRepeat,sameBaseline} from './grindRepeat'
import {describe,expect,it,vi} from 'vitest'
import {stableJson} from '../../sync/merge'
import {parseBagBackup} from '../../bagBackup'
import {appendGoalObservation,appendOutcome,appendShot,mergeShotJournals,readJournal,type EspressoShotV1} from './shotJournal'
import {parseEspressoBackup,wrapEspressoBackup} from './shotBackup'
import {saveGrindObservation,planEspressoRestore} from './shotJournalStorage'
import {withJournalMutation} from '../../journalMutation'

const grinder={id:'eureka-drogheria',label:'Моя',profileId:'01234567-1234-4321-8123-456789abcdef'}
const context={version:1 as const,lot:{id:'lot',name:'Тест',createdAt:1,roastDate:'2025-02-01'},
  water:{id:'water',name:'Вода',gh:70},machine:'M',basket:'B',temperatureC:92,pressureBar:9,
  grind:{grinder,setting:'5.1'}}
const source={id:'source',recordedAt:100,source:'user_reported',doseG:18,beverageG:36,seconds:28,tdsPercent:9,context} satisfies EspressoShotV1
const child={...source,id:'child',recordedAt:200,seconds:26,tdsPercent:9.5,
  context:{...context,grind:{...context.grind,setting:'5.2'}}} satisfies EspressoShotV1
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

describe('V5 grind comparison reader',()=>{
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
    const v2=appendShot(appendShot(null,source),trial)
    const v3=appendOutcome(v2,sharp)
    for(const raw of [null,v1,v2,v3,v4()]){
      expect(readJournal(raw).grindObservations).toEqual([])
      expect(mergeShotJournals(raw,null)).toBe(raw)
      expect(mergeShotJournals(raw,raw)).toBe(raw)
    }
    const saved=wire()
    expect(mergeShotJournals(saved,v4())).not.toBe(saved)
    const merged=mergeShotJournals(saved,v4())!
    expect(JSON.parse(merged).version).toBe(5)
    expect(readJournal(merged)).toMatchObject({grindObservations:[grindEntry],goalObservations:[goalEntry]})
    expect(readJournal(merged).shots.map(s=>s.id)).toEqual(['source','child','other'])
    const reverse=mergeShotJournals(v4(),saved)!
    expect(readJournal(reverse)).toMatchObject({grindObservations:[grindEntry],goalObservations:[goalEntry]})
    expect(readJournal(reverse).shots.map(s=>s.id)).toEqual(['source','other','child'])
    const legacySameShots=JSON.stringify({version:2,shots:[source,child]})
    expect(mergeShotJournals(saved,legacySameShots)).toBe(saved)
    expect(mergeShotJournals(saved,null)).toBe(saved)
  })

  it('requires semantically different settings and identical actual conditions and output',()=>{
    expect(recordedGrind(wire())).toBe(true)
    for(const spelling of ['5,1',' 5.1 ','5.10']){
      const equal={...child,context:{...child.context,grind:{...child.context.grind,setting:spelling}}}
      expect(()=>readJournal(wire([{...grindEntry,pair:stableJson([source,equal])}],[source,equal]))).toThrow()
    }
    const zp6={...grinder,id:'1zpresso-zp6',label:'Моя ZP6'}
    const dialSource={...source,context:{...context,grind:{grinder:zp6,setting:'1-4-5'}}}
    const dialEqual={...child,context:{...child.context,grind:{grinder:zp6,setting:'135'}}}
    expect(()=>readJournal(wire([{...grindEntry,sourceId:'source',pair:stableJson([dialSource,dialEqual])}],[dialSource,dialEqual]))).toThrow()
    const dialChild={...child,context:{...child.context,grind:{grinder:zp6,setting:'1-4-6'}}}
    expect(recordedGrind(wire([{...grindEntry,pair:stableJson([dialSource,dialChild])}],[dialSource,dialChild]))).toBe(true)
    const unknownGrinder={...grinder,id:'unknown-grinder',label:'Неизвестная'}
    const unknownSource={...source,context:{...context,grind:{grinder:unknownGrinder,setting:'5.1'}}}
    const unknownEqual={...child,context:{...child.context,grind:{...child.context.grind,grinder:unknownGrinder,setting:'5,1'}}}
    expect(()=>readJournal(wire([{...grindEntry,pair:stableJson([unknownSource,unknownEqual])}],[unknownSource,unknownEqual]))).toThrow()
    const unknownDifferent={...unknownEqual,context:{...unknownEqual.context,grind:{...unknownEqual.context.grind,setting:'5.2'}}}
    expect.soft(()=>readJournal(wire([{...grindEntry,pair:stableJson([unknownSource,unknownDifferent])}],[unknownSource,unknownDifferent]))).toThrow()
    const defaultGrinder={...grinder,label:'Eureka Drogheria MCD4'}
    const defaultSource={...source,context:{...context,grind:{grinder:defaultGrinder,setting:'5.1'}}}
    const defaultChild={...child,context:{...context,grind:{grinder:defaultGrinder,setting:'5.2'}}}
    expect.soft(()=>readJournal(wire([{...grindEntry,pair:stableJson([defaultSource,defaultChild])}],[defaultSource,defaultChild]))).toThrow()

    const variant=(patch:(c:typeof child)=>EspressoShotV1)=>{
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
    expect(readJournal(nextShot).shots).toHaveLength(4)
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
  })

  it('restore planning rejects conflicts/invalid data and preserves bytes on write refusal',async()=>{
    const saved=wire()
    let raw:string|null=saved
    const storage={getItem:vi.fn(()=>raw),setItem:vi.fn((_key:string,value:string)=>{raw=value}),removeItem:vi.fn(()=>{raw=null})}
    expect(planEspressoRestore(saved,null,storage)).toBeNull()
    expect(planEspressoRestore(saved,saved,storage)).toBeNull()
    expect(planEspressoRestore(saved,JSON.stringify({version:2,shots:[source,child]}),storage)).toBeNull()
    for(const incoming of [
      JSON.stringify({version:2,shots:[source,{...child,seconds:24}]}),
      wire([{...grindEntry,verdict:'worse'}]),
      wire([{...grindEntry,changed:'output'}]),
    ])expect(()=>planEspressoRestore(saved,incoming,storage)).toThrow()
    expect(raw).toBe(saved)
    expect(storage.setItem).not.toHaveBeenCalled()
    expect(storage.removeItem).not.toHaveBeenCalled()

    const extra=wire([grindEntry,{...grindEntry,goal:'dry',preserve:'sweetness',verdict:'same',preserved:'unknown'}])
    const failing={getItem:vi.fn(()=>raw),setItem:vi.fn(()=>{throw Error('synthetic quota')}),removeItem:vi.fn()}
    // Exercise the real commit path under the shared lock, not the missing-lock refusal.
    vi.stubGlobal('navigator',{locks:{request:(_name:string,_opts:unknown,run:(lock:unknown)=>unknown)=>Promise.resolve(run({name:'test-lock'}))}})
    try{
      const commit=planEspressoRestore(saved,extra,failing)
      expect(typeof commit).toBe('function')
      expect(await withJournalMutation(()=>commit?.())).toBe(false)
      expect(failing.setItem).toHaveBeenCalledTimes(1)
      expect(raw).toBe(saved)
      expect(failing.removeItem).not.toHaveBeenCalled()
      const accept=planEspressoRestore(saved,extra,storage)
      expect(await withJournalMutation(()=>accept?.())).toBe(true)
      expect(readJournal(raw).grindObservations).toHaveLength(2)
    }finally{vi.unstubAllGlobals()}
  })

  it('stores V5 journals only in new strict V7/V8 envelopes and rejects them in legacy V5/V6',()=>{
    const saved=wire()
    const legacyJournal=v4()
    for(const outer of [
      JSON.stringify({app,version:5,wire:core,espressoShots:saved}),
      JSON.stringify({app,version:6,wire:core,ledger,espressoShots:saved}),
    ])expect(()=>parseEspressoBackup(outer)).toThrow()
    const v7=wrapEspressoBackup(core,saved),v8=wrapEspressoBackup(core,saved,ledger)
    expect(JSON.parse(v7)).toMatchObject({version:7,espressoShots:saved})
    expect(JSON.parse(v8)).toMatchObject({version:8,espressoShots:saved,ledger})
    expect(parseEspressoBackup(v7).espressoShots).toBe(saved)
    expect(parseEspressoBackup(v8).espressoShots).toBe(saved)
    expect(parseEspressoBackup(v8).ledger).toBe(ledger)
    for(const invalid of [
      JSON.stringify({app,version:7,wire:core,espressoShots:saved,ledger}),
      JSON.stringify({app,version:8,wire:core,espressoShots:saved}),
      JSON.stringify({app,version:7,wire:core,espressoShots:legacyJournal}),
      JSON.stringify({app,version:8,wire:core,ledger,espressoShots:legacyJournal}),
      JSON.stringify({app,version:8,wire:core,ledger:ledger.replace('18000','17900'),espressoShots:saved}),
      v7.replace('"version":7','"version":7,"version":7'),
      v8.replace('"version":8','"version":8,"version":8'),
    ])expect(()=>parseEspressoBackup(invalid)).toThrow()
    expect(()=>wrapEspressoBackup(core,saved,ledger.replace('18000','17900'))).toThrow()
    // Legacy V5/V6 envelopes keep legacy journals exact, and the old fallback
    // parser rejects the new V7/V8 envelopes through their reserved wire keys.
    const oldV5=wrapEspressoBackup(core,legacyJournal),oldV6=wrapEspressoBackup(core,legacyJournal,ledger)
    expect(JSON.parse(oldV5)).toMatchObject({version:5,espressoShots:legacyJournal})
    expect(JSON.parse(oldV6)).toMatchObject({version:6,espressoShots:legacyJournal,ledger})
    expect(parseEspressoBackup(oldV5).espressoShots).toBe(legacyJournal)
    expect(parseEspressoBackup(oldV6).espressoShots).toBe(legacyJournal)
    expect(()=>parseBagBackup(v7)).toThrow()
    expect(()=>parseBagBackup(v8)).toThrow()
    expect(parseEspressoBackup(core).espressoShots).toBeNull()
  })

  it('validates V7/V8 backups and keeps the ledger anchor and exact journal bytes',()=>{
    const saved=wire()
    for(const file of [
      JSON.stringify({app,version:7,wire:core,espressoShots:saved}),
      JSON.stringify({app,version:8,wire:core,ledger,espressoShots:saved}),
    ])expect(parseEspressoBackup(file).espressoShots).toBe(saved)
    expect(parseEspressoBackup(JSON.stringify({app,version:8,wire:core,ledger,espressoShots:saved})).ledger).toBe(ledger)
    expect(()=>parseEspressoBackup(JSON.stringify({app,version:8,wire:core,ledger:ledger.replace('18000','17900'),espressoShots:saved}))).toThrow()
    expect(()=>parseEspressoBackup(JSON.stringify({app,version:7,wire:core,espressoShots:wire([{...grindEntry,changed:'output'}])}))).toThrow()
    expect(()=>wrapEspressoBackup(core,wire([{...grindEntry,changed:'output'}]))).toThrow()
  })
})

function recordedGrind(raw:string){
  return readJournal(raw).grindObservations.length===1
}

it('writes one validated grind verdict under both gates, retains exact retries and fails closed',async()=>{
  let raw=v4([goalEntry],[source,child,other]),busy=false,quota=false
  const setItem=vi.fn((_key:string,value:string)=>{if(quota)throw Error('quota');raw=value})
  vi.stubGlobal('localStorage',{getItem:()=>raw,setItem})
  vi.stubGlobal('navigator',{locks:{request:async(_name:string,_opts:unknown,run:(lock:unknown)=>unknown)=>run(busy?null:{})}})
  try{
    const save=()=>saveGrindObservation(grindEntry,()=>true)
    busy=true
    await expect(save()).rejects.toThrow()
    busy=false
    await expect(saveGrindObservation(grindEntry,()=>false)).rejects.toThrow()
    for(const index of [0,1]){
      const rows=[source,child];rows[index]={...rows[index],seconds:31}
      raw=JSON.stringify({version:2,shots:rows})
      await expect(save()).rejects.toThrow()
    }
    expect(setItem).not.toHaveBeenCalled()
    raw=v4([goalEntry],[source,child,other]);quota=true
    await expect(save()).rejects.toThrow()
    expect(raw).toBe(v4([goalEntry],[source,child,other]))
    quota=false;setItem.mockClear()
    await save()
    const saved=raw
    await save()
    await expect(saveGrindObservation({...grindEntry,verdict:'worse'},()=>true)).rejects.toThrow()
    expect(setItem).toHaveBeenCalledTimes(1)
    expect(raw).toBe(saved)
    for(const bags of [undefined,ledger]){
      const file=wrapEspressoBackup(core,saved,bags)
      const parsed=parseEspressoBackup(file)
      expect(parsed.espressoShots).toBe(saved)
      expect(wrapEspressoBackup(core,mergeShotJournals(null,parsed.espressoShots)!,bags)).toBe(file)
    }
    for(const verdict of ['same','unknown','worse','better'] as const){
      raw=v4([goalEntry],[source,child,other])
      await saveGrindObservation({...grindEntry,verdict,preserved:'lost'},()=>true)
      expect(readJournal(raw).grindObservations[0]).toEqual({...grindEntry,verdict,preserved:'lost'})
    }
  }finally{vi.unstubAllGlobals()}
})

it('repeats only a single compatible target, including comma spelling and explicit none',()=>{
  expect(sameBaseline(source,'5,10')).toBe(true)
  for(const invalid of ['','примерно 5.1','5.1 мкм','-5.1','5.2'])expect(sameBaseline(source,invalid)).toBe(false)
  expect(()=>verifyGrindRepeat(wire(),grindEntry,'5,1',400)).not.toThrow()
  expect(()=>verifyGrindRepeat(wire(),grindEntry,'5,2',400)).toThrow()
  expect(()=>verifyGrindRepeat(wire(),grindEntry,'5,1',190)).toThrow()
  expect(grindRepeats(readJournal(wire([{...grindEntry,preserve:'none',preserved:null}])),400).size).toBe(1)
  const a={...source,id:'a',context:{...context,grind:{grinder,setting:'5,1'}}}
  const b={...child,id:'b'}
  const again={...grindEntry,sourceId:a.id,childId:b.id,pair:stableJson([a,b])}
  for(const patch of [{verdict:'same'},{verdict:'worse'},{verdict:'unknown'},{preserved:'lost'},{preserved:'unknown'}]){
    const raw=wire([grindEntry,{...again,...patch}],[source,child,a,b])
    expect(grindRepeats(readJournal(raw),400).size).toBe(0)
    expect(()=>verifyGrindRepeat(raw,grindEntry,'5.1',400)).toThrow()
  }
  const alt={...b,context:{...context,grind:{grinder,setting:'5.3'}}}
  expect(grindRepeats(readJournal(wire([grindEntry,{...again,pair:stableJson([a,alt])}],[source,child,a,alt])),400).size).toBe(0)
  for(const patch of [{goal:'dry'},{preserve:'pleasant'}]){
    const raw=wire([grindEntry,{...again,...patch,verdict:'worse'}],[source,child,a,b])
    expect(()=>verifyGrindRepeat(raw,grindEntry,'5.1',400)).not.toThrow()
  }
})

it('retains V5 but rejects an impossible click count on either side of a repeat',()=>{
  const clicks=(setting:string)=>({...context,grind:{grinder:{...grinder,id:'timemore-c3-esp'},setting}})
  for(const [from,to] of [['24','91 кликов'],['24','25,5 клика'],['91','24'],['24,5','25']]){
    const a={...source,context:clicks(from)},b={...child,context:clicks(to)}
    const history=readJournal(wire([{...grindEntry,pair:stableJson([a,b])}],[a,b]))
    expect(history.grindObservations).toHaveLength(1)
    expect(grindRepeats(history,400).size).toBe(0)
  }
})
