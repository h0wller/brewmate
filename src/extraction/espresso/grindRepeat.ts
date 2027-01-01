import {stableJson} from '../../sync/merge'
import {parseActualSetting} from '../../grind/setting'
import {getGrinderScale} from '../../grinders/presets'
import {completeShotContext} from './shotOutcome'
import {readJournal,type EspressoShotV1} from './shotJournal'
import {grindObservationKey,type GrindObservation} from './grindObservation'

function dial(shot:EspressoShotV1,setting=shot.context?.grind?.setting){
  const grind=shot.context?.grind
  if(!grind||!completeShotContext({...shot.context!,grind:{...grind,setting}}))return null
  const scale=getGrinderScale(grind.grinder.id)
  const value=parseActualSetting(setting,scale)
  if(value===null||scale?.unit==='кл.'&&!Number.isSafeInteger(value))return null
  // Bound an observed setting only by the recorded model's explicit dial limits.
  const range=scale?.dialRange?.match(/^(\d+(?:\.\d+)?)\s*[–-]\s*(\d+(?:\.\d+)?)(?=\s|$)/)
  return range&&(value<Number(range[1])||value>Number(range[2]))?null:value
}
export function sameBaseline(source:EspressoShotV1,text:string){
  const value=dial(source,text.trim())
  return value!==null&&value===dial(source)
}

// Only consume canonical reader output. Group by physical baseline, including
// the scale-normalized setting, not by a formatted dial label or shot ID.
export function grindRepeats(history:ReturnType<typeof readJournal>,now:number){
  const shots=new Map(history.shots.map(s=>[s.id,s]))
  const targets=new Map<string,number|null>()
  const groups=new Map<string,string>()
  for(const entry of history.grindObservations){
    const source=shots.get(entry.sourceId)!,child=shots.get(entry.childId)!
    const c=source.context!
    const key=stableJson([entry.goal,entry.preserve,source.doseG,source.beverageG,
      {...c,grind:{...c.grind,setting:dial(source)}}])
    const target=dial(child)
    const ok=dial(source)!==null&&target!==null&&source.recordedAt>0&&child.recordedAt<now&&entry.verdict==='better'&&
      (entry.preserve==='none'||entry.preserved==='preserved')&&
      (!targets.has(key)||targets.get(key)===target)
    targets.set(key,ok?target:null)
    groups.set(grindObservationKey(entry),key)
  }
  return new Set([...groups].filter(([,key])=>targets.get(key)!=null).map(([id])=>id))
}

export function verifyGrindRepeat(raw:string|null,entry:GrindObservation,baseline:string,now:number){
  const history=readJournal(raw),id=grindObservationKey(entry)
  const stored=history.grindObservations.find(o=>grindObservationKey(o)===id)
  const source=history.shots.find(s=>s.id===entry.sourceId)
  if(!source||!stored||stableJson(entry)!==stableJson(stored)||!sameBaseline(source,baseline)||!grindRepeats(history,now).has(id))
    throw Error('Сравнение изменилось.')
}
