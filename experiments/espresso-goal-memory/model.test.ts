import {describe,expect,it,vi} from 'vitest'
import {stableJson} from '../../src/sync/merge'
import {appendShot,appendOutcome,readJournal,mergeShotJournals,type EspressoShotV1} from '../../src/extraction/espresso/shotJournal'
import {pairWitness,type ShotOutcome} from '../../src/extraction/espresso/shotOutcome'
import {parseEspressoBackup,wrapEspressoBackup} from '../../src/extraction/espresso/shotBackup'
import {planEspressoRestore} from '../../src/extraction/espresso/shotJournalStorage'
import {appendCandidateOutcome,appendCandidateShot,appendObservation,mergeCandidate,readCandidate,readCandidateBackup,type GoalObservation} from './model'
const context={version:1 as const,lot:{id:'lot',name:'Тест',createdAt:1,roastDate:'2026-10-10'},water:{id:'w',name:'Вода',gh:60},grind:{grinder:{id:'eureka-drogheria',profileId:'01234567-1234-4321-8123-456789abcdef'},setting:'6.1'},machine:'M',basket:'B',temperatureC:93,pressureBar:6}
const a:EspressoShotV1={id:'a',recordedAt:100,source:'user_reported',doseG:15.5,beverageG:36.2,seconds:26,tdsPercent:8.97,context}
const b:EspressoShotV1={...a,id:'b',recordedAt:200,beverageG:33.8,seconds:25,tdsPercent:9.76}
const c:EspressoShotV1={...b,id:'c',recordedAt:300,beverageG:35.5,trialOf:{contract:'espresso-output-v1',shotId:'b',recordedAt:200,expectedOutputG:35.5}}
const first=appendShot(appendShot(null,a),b),legacy=appendShot(first,c)
const sharp:ShotOutcome={version:1,goal:'sharp',childId:c.id,pair:pairWitness(b,c)!,preparationAndTastingConfirmed:true,onlyOutputChanged:true,sharpness:'less',pleasant:'preserved'}
const old=appendOutcome(legacy,sharp)
const entry:GoalObservation={version:1,sourceId:a.id,childId:b.id,pair:stableJson([a,b]),goal:'sweetness',preserve:'strength',verdict:'better',preserved:'preserved',preparationAndTastingConfirmed:true,onlyOutputChanged:true}
const saved=()=>appendObservation(old,entry)
const core=JSON.stringify({app:'brewmate',version:1,logs:[],recipes:[],beans:[],sessions:[],deleted:{}})
const app='brewmate-measurements-backup'
const v5=(espressoShots:string)=>JSON.stringify({app,version:5,wire:core,espressoShots})
const ledger=JSON.stringify([{kind:'open',bag:'A',bean:'lot',initialMg:20000},{kind:'espresso',bag:'A',revision:0,shotId:'a',recordedAt:100,bean:'lot',lotCreatedAt:1,actualMg:15500}])
const v6=(espressoShots:string)=>JSON.stringify({app,version:6,wire:core,ledger,espressoShots})

describe('R5 isolated migration contract',()=>{
  it('legacy V1–V3 and absence preserve exactly; first explicit save alone creates V4',()=>{
    const {context:_,...aV1}=a
    const v1=appendShot(null,aV1)
    for(const raw of [null,v1,legacy,old]){
      expect(readCandidate(raw)).toEqual({...readJournal(raw),goalObservations:[]})
      expect(mergeCandidate(raw,null)).toBe(raw)
      expect(mergeCandidate(raw,raw)).toBe(raw)
    }
    expect(JSON.parse(saved()).version).toBe(4)
    expect(readCandidate(saved())).toEqual({...readJournal(old),goalObservations:[entry]})
    expect(appendObservation(saved(),entry)).toBe(saved())
    expect(mergeCandidate(saved(),old)).toBe(saved())
    expect(mergeCandidate(old,saved())).toBe(saved())
  })
  it('records all three objectives with explicit unknown and no automatic inference from TDS',()=>{
    let raw=old
    for(const goal of ['bitter','dry','sweetness'] as const)raw=appendObservation(raw,{...entry,goal,verdict:'unknown',preserved:'unknown'})
    expect(readCandidate(raw).goalObservations.map(x=>[x.goal,x.verdict,x.preserved])).toEqual(['bitter','dry','sweetness'].map(goal=>[goal,'unknown','unknown']))
    const noKeep=appendObservation(old,{...entry,preserve:'none',preserved:null,verdict:'same'})
    expect(readCandidate(noKeep).goalObservations[0]).toMatchObject({preserve:'none',preserved:null,verdict:'same'})
  })
  it('rejects stale, invalid, contradictory and incomplete observations before returning new bytes',()=>{
    for(const patch of [{pair:'stale'},{sourceId:'missing'},{childId:'a'},{goal:'sharp'},{goal:'sweetness',preserve:'sweetness'},{preserve:'none'},{preserved:''},{verdict:''},{preparationAndTastingConfirmed:false},{onlyOutputChanged:false},{extra:'unknown'}]){
      expect(()=>appendObservation(old,{...entry,...patch} as GoalObservation)).toThrow()
    }
    const changed=appendShot(appendShot(null,a),{...b,context:{...context,pressureBar:9}})
    expect(()=>appendObservation(changed,entry)).toThrow()
    expect(()=>appendObservation(saved(),{...entry,verdict:'worse'})).toThrow()
    expect(()=>mergeCandidate(saved(),appendObservation(old,{...entry,preserved:'lost'}))).toThrow()
    expect(()=>mergeCandidate(saved(),appendShot(null,{...a,beverageG:35}))).toThrow()
  })
  it('rejects malformed, duplicate or unknown wire fields; never silently drops observations',()=>{
    const value=JSON.parse(saved())
    for(const raw of [saved().replace('"version":4','"version":4,"version":4'),JSON.stringify({...value,goalObservations:[]}),JSON.stringify({...value,goalObservations:[entry,entry]}),JSON.stringify({...value,extra:true}),JSON.stringify({...value,outcomes:null}),JSON.stringify({...value,shots:value.shots.map((s:EspressoShotV1)=>s.id==='a'?{...s,seconds:24}:s)})])expect(()=>readCandidate(raw)).toThrow()
  })
  it('new shot or sharp verdict and backup merge preserve existing descriptive results',()=>{
    const pre=appendObservation(legacy,entry)
    expect(appendCandidateOutcome(pre,sharp)).toBe(saved())
    const extra={...a,id:'next',recordedAt:400}
    const newer=appendCandidateShot(saved(),extra)
    expect(readCandidate(newer).shots).toHaveLength(4)
    expect(readCandidate(newer).goalObservations).toEqual([entry])
    expect(appendCandidateShot(newer,extra)).toBe(newer)
    expect(mergeCandidate(newer,saved())).toBe(newer)
    expect(mergeCandidate(saved(),newer)).toBe(newer)
    expect(readCandidate(mergeCandidate(old,appendObservation(old,{...entry,goal:'dry'}))).goalObservations).toHaveLength(1)
    const together=mergeCandidate(saved(),appendObservation(old,{...entry,goal:'dry'}))
    expect(readCandidate(together).goalObservations).toHaveLength(2)
  })
  it('old reader refuses both V5/V6 containing V4; proposed validation preserves exact raw + bag anchors',()=>{
    expect(()=>readJournal(saved())).toThrow()
    expect(()=>mergeShotJournals(old,saved())).toThrow()
    expect(()=>wrapEspressoBackup(core,saved())).toThrow()
    const storage={getItem:vi.fn(()=>old),setItem:vi.fn(),removeItem:vi.fn()}
    expect(()=>planEspressoRestore(old,saved(),storage)).toThrow()
    expect(storage.setItem).not.toHaveBeenCalled();expect(storage.removeItem).not.toHaveBeenCalled()
    for(const file of [v5(saved()),v6(saved())]){
      expect(()=>parseEspressoBackup(file)).toThrow()
      expect(readCandidateBackup(file).espressoShots).toBe(saved())
    }
    expect(readCandidateBackup(v6(saved())).ledger).toBe(ledger)
    expect(()=>readCandidateBackup(v6(saved()).replace('15500','15400'))).toThrow()
    expect(()=>readCandidateBackup(v5(saved()).replace('"version":5','"version":5,"version":5'))).toThrow()
  })
})
