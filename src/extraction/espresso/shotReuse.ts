import {stableJson} from '../../sync/merge'
import {contextConflict,type ShotContext} from './shotContext'
import {sameGrinderProfile} from '../../grinders/grind'
import {readJournal,type EspressoShotV1} from './shotJournal'
import {pairWitness} from './shotOutcome'
import type {EspressoReview} from './review'

export type NumericalTrial=Extract<EspressoReview,{kind:'trial'}>
export type ReuseSelection={kind:'none'}|{kind:'blocked';message:string}|
  {kind:'candidate'; pair:string;sourceG:number;targetG:number;action:'hold'|'repeat'}
export const reuseBlocked=(message:string):ReuseSelection=>({kind:'blocked',message})
const control='Повтори контрольную чашку без изменения параметров.'
/** Read-only selection over a validated immutable journal. The same sharpness goal applies
 * to lab trials and an explicit request to start from a journal entry. */
export function selectShotReuse(raw:string|null,trial:Pick<NumericalTrial,'doseG'|'baselineG'>,context:ShotContext|undefined,now:number):ReuseSelection{
  try {
    const {shots,outcomes}=readJournal(raw)
    const byId=new Map(shots.map(shot=>[shot.id,shot]))
    const relevant=outcomes.flatMap(outcome=>{
      const child=byId.get(outcome.childId),source=child?.trialOf&&byId.get(child.trialOf.shotId)
      return child&&source&&source.doseG===trial.doseG&&!contextConflict(context,source.context)?[{source,child,outcome}]:[]
    })
    if(!relevant.length)return {kind:'none'}
    // A partially specified context may match more than one historical cup.
    // Never use it to pick a target or to continue an already-tested direction.
    if(relevant.some(({source})=>!context||stableJson(source.context)!==stableJson(context)))
      return reuseBlocked('Не хватает одинаковых подтверждённых условий для личного опыта. '+control)
    if(relevant.some(({outcome})=>outcome.sharpness!=='less'||outcome.pleasant!=='preserved'))
      return reuseBlocked('Есть прежняя сопоставимая проба без подтверждённого улучшения. '+control)
    if(relevant.length!==1)return reuseBlocked('Есть несколько сопоставимых результатов; однозначной пробы нет. '+control)
    const [{source,child,outcome}]=relevant
    const pair=pairWitness(source,child)
    if(!pair||pair!==outcome.pair||source.recordedAt<=0||child.recordedAt<=source.recordedAt||child.recordedAt>=now)
      return reuseBlocked('Не удалось подтвердить предыдущую пару чашек. '+control)
    if(trial.baselineG!==source.beverageG&&trial.baselineG!==child.beverageG)
      return reuseBlocked('Текущий выход отличается от обоих проверенных выходов. '+control)
    return {kind:'candidate',pair,sourceG:source.beverageG,targetG:child.beverageG,
      action:trial.baselineG===child.beverageG?'hold':'repeat'}
  } catch {
    return reuseBlocked('Журнал эспрессо недоступен или несовместим. '+control)
  }
}

// Start from the specific tasted child, never from the offered output.
// The caller must separately confirm the goal, equipment and preparation.
export function repeatStart(raw:string|null,shot:EspressoShotV1,pair:string,current:ShotContext,now:number){
  if(!sameGrinderProfile(shot.context?.grind?.grinder,current.grind?.grinder)||
     stableJson(current)!==stableJson(shot.context))return null
  const choice=selectShotReuse(raw,{doseG:shot.doseG,baselineG:shot.beverageG},current,now)
  if(choice.kind!=='candidate'||choice.action!=='hold'||choice.pair!==pair)return null
  return {doseG:shot.doseG,outputG:choice.targetG}
}
