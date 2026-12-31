import {expect,it} from 'vitest'
import {stableJson} from '../../sync/merge'
import {goalRepeatIndex,goalRepeatStart} from './goalRepeat'
import {goalObservationKey,type GoalObservation} from './goalObservation'
import {appendGoalObservation,appendShot,readJournal,type EspressoShotV1} from './shotJournal'
import type {ShotContext} from './shotContext'
const context:ShotContext={version:1,lot:{id:'lot',name:'Кения',createdAt:1,roastDate:'2026-10-10'},water:{id:'w',name:'Своя вода',gh:60,alkalinity:30},grind:{grinder:{id:'eureka-drogheria',label:'Моя Drogheria',profileId:'01234567-1234-4321-8123-456789abcdef'},setting:'6.1'},machine:'M',basket:'B',temperatureC:93,pressureBar:9}
const a:EspressoShotV1={id:'a',recordedAt:100,source:'user_reported',doseG:15.5,beverageG:36.2,seconds:26,tdsPercent:8.97,context}
const b:EspressoShotV1={...a,id:'b',recordedAt:200,beverageG:33.8,seconds:25,tdsPercent:9.76}
const entry=(source=a,child=b,delta:Partial<GoalObservation>={}):GoalObservation=>({version:1,sourceId:source.id,childId:child.id,pair:stableJson([source,child]),goal:'sweetness',preserve:'strength',verdict:'better',preserved:'preserved',preparationAndTastingConfirmed:true,onlyOutputChanged:true,...delta})
const wire=(entries:GoalObservation[]=[entry()],shots=[a,b])=>entries.reduce((raw,o)=>appendGoalObservation(raw,o),shots.reduce((raw: string|null,shot)=>appendShot(raw,shot),null)!)
const decision=(raw:string,o=entry())=>goalRepeatIndex(readJournal(raw),1000).get(goalObservationKey(o))
const start=(raw:string,shot=b,o=entry(),current=context,now=1000)=>goalRepeatStart(raw,shot,o,current,now)
it('all explicit taste goals can repeat the actual saved output; no new numerical recipe',()=>{
  for(const goal of ['bitter','dry','sweetness'] as const){
    const o=entry(a,b,{goal}),raw=wire([o]);expect(decision(raw,o)).toMatchObject({kind:'ready',shot:{id:'b',beverageG:33.8}})
    expect(start(raw,b,o)).toEqual({doseG:15.5,outputG:33.8})
  }
  const higher={...b,beverageG:38},o=entry(a,higher,{preserve:'low-bitterness'}),raw=wire([o],[a,higher])
  expect(start(raw,higher,o)).toEqual({doseG:15.5,outputG:38})
})
it('unknown, same, worse, lost and missing preservation are not a successful repeat',()=>{
  for(const delta of [{verdict:'unknown'},{verdict:'same'},{verdict:'worse'},{preserved:'unknown'},{preserved:'lost'},{preserve:'none',preserved:null}] as const){
    const o=entry(a,b,delta),raw=wire([o]);expect(decision(raw,o)?.kind).toBe('blocked');expect(start(raw,b,o)).toBeNull()
  }
})
it('contradictory or competing observations in the same conditions veto; other goals/context do not transfer',()=>{
  const c={...b,id:'c',recordedAt:300,beverageG:35}
  for(const delta of [{verdict:'worse'},{verdict:'unknown'},{preserved:'lost'},{}] as const){
    const other=entry(a,c,delta),raw=wire([entry(),other],[a,b,c])
    expect(decision(raw)?.kind).toBe('blocked');expect(start(raw)).toBeNull()
  }
  const repeated={...b,id:'repeat',recordedAt:300};const replay=wire([entry(),entry(a,repeated)],[a,b,repeated]);expect(start(replay)).toEqual({doseG:15.5,outputG:33.8})
  const otherGoal=wire([entry(),entry(a,c,{goal:'bitter',verdict:'worse'})],[a,b,c]);expect(start(otherGoal)).not.toBeNull()
  const changedContext={...context,water:{...context.water!,gh:80}},otherA={...a,id:'other-a',context:changedContext},otherB={...b,id:'other-b',context:changedContext}
  const different=wire([entry(),entry(otherA,otherB,{verdict:'worse'})],[a,b,otherA,otherB]);expect(start(different)).not.toBeNull()
  // Conflicting protection goal for the same pair does not silently disappear.
  const lostOther=wire([entry(),entry(a,b,{preserve:'low-bitterness',preserved:'lost'})]);expect(start(lostOther)).toBeNull()
})
it('fresh action rejects changed snapshots, current profiles, missing or tampered memory and future record dates',()=>{
  const raw=wire()
  for(const changed of [{lot:{...context.lot!,name:'Other'}},{water:{...context.water!,gh:61}},{grind:{...context.grind!,setting:'6.2'}},{grind:{...context.grind!,grinder:{...context.grind!.grinder,profileId:'01234567-1234-4321-8123-456789abcdee'}}},{machine:'other'},{basket:'other'},{temperatureC:94},{pressureBar:8}])expect(start(raw,b,entry(),{...context,...changed})).toBeNull()
  expect(start(raw,{...b,seconds:23})).toBeNull()
  expect(start(raw,b,entry(a,b,{goal:'dry'}))).toBeNull()
  expect(start(raw,b,entry(),context,200)).toBeNull()
  expect(start('broken')).toBeNull()
  expect(start(JSON.stringify({version:2,shots:[a,b]}))).toBeNull()
  const damaged=JSON.parse(raw);damaged.shots[0].seconds=23;expect(start(JSON.stringify(damaged))).toBeNull()
  expect(start(wire([entry(a,b,{preserved:'lost'})]))).toBeNull()
})
