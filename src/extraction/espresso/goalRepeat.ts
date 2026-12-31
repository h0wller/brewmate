import {stableJson} from '../../sync/merge'
import {sameGrinderProfile} from '../../grinders/grind'
import {readJournal,type EspressoShotV1} from './shotJournal'
import {recordedPairState} from './goalPair'
import {goalObservationKey,type GoalObservation} from './goalObservation'
import type {ShotContext} from './shotContext'

type History=Pick<ReturnType<typeof readJournal>,'shots'|'goalObservations'>
type RepeatEvidence={kind:'ready';shot:EspressoShotV1}|{kind:'blocked';message:string}
const control='Начни с контрольной чашки без переноса параметров.'
const blocked=(message:string):RepeatEvidence=>({kind:'blocked',message:`${message} ${control}`})
const validTime=(source:EspressoShotV1,child:EspressoShotV1,now:number)=>source.recordedAt>0&&source.recordedAt<child.recordedAt&&child.recordedAt<now
const comparable=(source:EspressoShotV1,child:EspressoShotV1,entry:GoalObservation,now:number)=>
  recordedPairState(source,child).kind==='ready'&&validTime(source,child,now)&&stableJson([source,child])===entry.pair&&entry.preparationAndTastingConfirmed&&entry.onlyOutputChanged

type Group={uncertain:boolean;outputs:Set<number>}
/** Evaluates each saved observation once, scoped to the exact context, dose
 * and goal. An explicit preserved property is needed for a positive repeat.
 * Different contexts/goals never supply or veto evidence. Conflicting,
 * inconclusive or competing outputs in the same context prevent a suggestion. */
export function goalRepeatIndex(history:History,now:number):Map<string,RepeatEvidence>{
  const shots=new Map(history.shots.map(s=>[s.id,s])),groups=new Map<string,Group>()
  const pairs=history.goalObservations.map(entry=>{
    const source=shots.get(entry.sourceId),child=shots.get(entry.childId)
    if(!source||!child)return {entry,source,child,group:undefined}
    const key=stableJson([child.context,child.doseG,entry.goal])
    const group=groups.get(key)??{uncertain:false,outputs:new Set<number>()}
    group.uncertain ||= !comparable(source,child,entry,now)||entry.verdict!=='better'||(entry.preserve!=='none'&&entry.preserved!=='preserved')
    group.outputs.add(child.beverageG);groups.set(key,group)
    return {entry,source,child,group}
  })
  const result=new Map<string,RepeatEvidence>()
  for(const {entry,source,child,group} of pairs){
    const key=goalObservationKey(entry)
    const decision:RepeatEvidence=!source||!child||!group||!comparable(source,child,entry,now)
      ?blocked('Не удалось подтвердить сохранённую пару.')
      :entry.verdict!=='better'||entry.preserve==='none'||entry.preserved!=='preserved'
        ?blocked('Нет подтверждённого улучшения с сохранением выбранного свойства.')
        :group.uncertain?blocked('В тех же условиях есть неполная или противоречивая оценка по этой цели.')
          :group.outputs.size!==1?blocked('Для этой цели есть несколько разных фактических выходов.')
            :{kind:'ready',shot:child}
    result.set(key,decision)
  }
  return result
}

/** Fresh read at the explicit action; current physical context and exact
 * immutable witness must still match. No new numeric recommendation is derived. */
export function goalRepeatStart(raw:string|null,shot:EspressoShotV1,entry:GoalObservation,current:ShotContext,now:number){
  try{
    if(!sameGrinderProfile(shot.context?.grind?.grinder,current.grind?.grinder)||stableJson(shot.context)!==stableJson(current))return null
    const history=readJournal(raw),stored=history.goalObservations.find(o=>goalObservationKey(o)===goalObservationKey(entry))
    if(!stored||stableJson(stored)!==stableJson(entry))return null
    const evidence=goalRepeatIndex(history,now).get(goalObservationKey(entry))
    if(evidence?.kind!=='ready'||stableJson(evidence.shot)!==stableJson(shot))return null
    return {doseG:evidence.shot.doseG,outputG:evidence.shot.beverageG}
  }catch{return null}
}
