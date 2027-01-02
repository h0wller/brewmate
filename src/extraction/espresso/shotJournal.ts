import {combineGoalObservations,validateGoalObservations,type GoalObservation} from './goalObservation'
import {combineGrindObservations,validateGrindObservations,type GrindObservation} from './grindObservation'
import {validateOutcomes,type ShotOutcome} from './shotOutcome'
import {checkedContext,type ShotContext} from './shotContext'
import {inspectRawJsonFidelity} from '../../rawJsonInspection'
import {calculateCupExtraction} from '../measurement'
import {espressoOutputTrialV1,reviewEspresso} from './review'

export interface EspressoShotV1 {
  id:string
  /** Time the user recorded the shot, not inferred brew start. */
  recordedAt:number
  source:'user_reported'
  doseG:number
  beverageG:number
  seconds:number|null
  tdsPercent:number|null
  context?:ShotContext
  trialOf?:{contract:'espresso-output-v1';shotId:string;recordedAt:number;expectedOutputG:number}
}
const MAX_SHOTS=10000
const invalid=()=>new Error('Журнал эспрессо повреждён или несовместим. Исходные данные сохранены.')
const conflict=()=>new Error('Запись эспрессо с таким ID уже существует и отличается. Исходные данные сохранены.')
const record=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x)
const exact=(obj:Record<string,unknown>,required:string[],optional:string[]=[])=>required.every(k=>Object.hasOwn(obj,k))&&Object.keys(obj).every(k=>required.includes(k)||optional.includes(k))
const validId=(x:unknown):x is string=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(x)
const timestamp=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0&&x<=8640000000000000
const positive=(x:unknown,max:number):x is number=>typeof x==='number'&&Number.isFinite(x)&&x>0&&x<=max
const reported=(x:unknown,max:number):x is number=>positive(x,max)&&/^\d+(?:\.\d{1,3})?$/.test(String(x))
const nullable=(x:unknown,max:number):x is number|null=>x===null||reported(x,max)

/** Facts only; derived measurement uses the existing recovered-solids calculation. */
export function shotStats(shot:EspressoShotV1){
  const extraction=shot.tdsPercent===null?null:calculateCupExtraction({version:1,
    readings:[{source:'manual',instrument:'other-refractometer',tdsPercent:shot.tdsPercent,recordedAtMs:shot.recordedAt}],
    selectedReadingIndex:0,actualDryDose:{grams:shot.doseG,source:'user_reported',recordedAtMs:shot.recordedAt},
    beverageMass:{grams:shot.beverageG,source:'user_reported',recordedAtMs:shot.recordedAt}})
  return {ratio:shot.beverageG/shot.doseG,ey:extraction?.yieldPercent??null}
}

function canonicalShot(value:unknown):EspressoShotV1{
  if(!record(value)||!exact(value,['id','recordedAt','source','doseG','beverageG','seconds','tdsPercent'],['trialOf','context'])||
    !validId(value.id)||!timestamp(value.recordedAt)||value.source!=='user_reported'||
    !reported(value.doseG,500)||!reported(value.beverageG,1000)||!nullable(value.seconds,3600)||!nullable(value.tdsPercent,100))throw invalid()
  const shot:EspressoShotV1={id:value.id,recordedAt:value.recordedAt,source:value.source,doseG:value.doseG,beverageG:value.beverageG,seconds:value.seconds,tdsPercent:value.tdsPercent}
  if(shot.tdsPercent!==null&&shotStats(shot).ey===null)throw invalid()
  if(Object.hasOwn(value,'trialOf')){
    const link=value.trialOf
    if(!record(link)||!exact(link,['contract','shotId','recordedAt','expectedOutputG'])||link.contract!=='espresso-output-v1'||!validId(link.shotId)||!timestamp(link.recordedAt)||!positive(link.expectedOutputG,1000))throw invalid()
    shot.trialOf={contract:link.contract,shotId:link.shotId,recordedAt:link.recordedAt,expectedOutputG:link.expectedOutputG}
  }
  if(Object.hasOwn(value,'context'))shot.context=checkedContext(value.context)
  return shot
}

/** Source must precede child; immutable anchor and the actual offered target
 * are validated. The link does not attest that child was brewed comparably. */
function validateShots(shots:unknown[]):EspressoShotV1[]{
  if(shots.length>MAX_SHOTS)throw invalid()
  const known=new Map<string,EspressoShotV1>(),out:EspressoShotV1[]=[]
  for(const entry of shots){
    const shot=canonicalShot(entry)
    if(known.has(shot.id))throw invalid()
    if(shot.trialOf){
      const source=known.get(shot.trialOf.shotId)
      if(!source||source.recordedAt!==shot.trialOf.recordedAt||source.recordedAt>shot.recordedAt)throw invalid()
      // Only a genuine numerical proposal from the supported Espresso Lab
      // contract can be linked; this is validation, not a new recommendation.
      const expected=espressoOutputTrialV1(source.doseG,source.beverageG)
      if(expected!==shot.trialOf.expectedOutputG)throw invalid()
    }
    known.set(shot.id,shot);out.push(shot)
  }
  return out
}

export function readJournal(raw:string|null):{shots:EspressoShotV1[];outcomes:ShotOutcome[];goalObservations:GoalObservation[];grindObservations:GrindObservation[]}{
  if(raw===null)return {shots:[],outcomes:[],goalObservations:[],grindObservations:[]}
  if(inspectRawJsonFidelity(raw)!=='ok')throw invalid()
  const value:unknown=JSON.parse(raw)
  if(!record(value)||!Array.isArray(value.shots))throw invalid()
  const shots=validateShots(value.shots)
  if(value.version===5){
    if(!exact(value,['version','shots','outcomes','goalObservations','grindObservations'])||!Array.isArray(value.outcomes)||
      !Array.isArray(value.goalObservations)||!Array.isArray(value.grindObservations)||!value.grindObservations.length)throw invalid()
    return {shots,outcomes:validateOutcomes(shots,value.outcomes,'read'),
      goalObservations:validateGoalObservations(shots,value.goalObservations,'read'),
      grindObservations:validateGrindObservations(shots,value.grindObservations)}
  }
  if(value.version===4){
    if(!exact(value,['version','shots','outcomes','goalObservations'])||!Array.isArray(value.outcomes)||!Array.isArray(value.goalObservations)||!value.goalObservations.length)throw invalid()
    return {shots,outcomes:validateOutcomes(shots,value.outcomes,'read'),goalObservations:validateGoalObservations(shots,value.goalObservations,'read'),grindObservations:[]}
  }
  if(value.version===3){
    if(!exact(value,['version','shots','outcomes'])||!Array.isArray(value.outcomes)||!value.outcomes.length)throw invalid()
    return {shots,outcomes:validateOutcomes(shots,value.outcomes,'read'),goalObservations:[],grindObservations:[]}
  }
  if(!exact(value,['version','shots'])||value.version!==journalVersion(shots))throw invalid()
  return {shots,outcomes:[],goalObservations:[],grindObservations:[]}
}
export const parseShotJournal=(raw:string|null)=>readJournal(raw).shots

export function prepareShot(input:{dose:string;beverage:string;seconds:string;tds:string},id:string,recordedAt:number,trialOf?:EspressoShotV1['trialOf'],context?:ShotContext):EspressoShotV1{
  const review=reviewEspresso({...input,goal:'unknown',conditions:false,strength:'unknown',now:recordedAt})
  if(review.kind==='invalid'||review.ratio===null)throw Error('Нужны корректные фактические доза и выход эспрессо.')
  return canonicalShot({id,recordedAt,source:'user_reported',doseG:Number(input.dose.trim().replace(',','.')),beverageG:Number(input.beverage.trim().replace(',','.')),seconds:review.seconds,tdsPercent:review.tds,...(trialOf?{trialOf}:{}),...(context?{context}:{})})
}
const journalVersion=(shots:EspressoShotV1[])=>shots.some(s=>s.context)?2:1
const encode=(shots:EspressoShotV1[],outcomes:ShotOutcome[],goalObservations:GoalObservation[],grindObservations:GrindObservation[])=>JSON.stringify(grindObservations.length
  ?{version:5,shots,outcomes,goalObservations,grindObservations}
  :goalObservations.length?{version:4,shots,outcomes,goalObservations}:outcomes.length?{version:3,shots,outcomes}:{version:journalVersion(shots),shots})

function combine(local:ShotOutcome[],incoming:ShotOutcome[]){
  const map=new Map(local.map(o=>[o.childId,o]))
  for(const item of incoming){
    const prior=map.get(item.childId)
    if(prior&&JSON.stringify(prior)!==JSON.stringify(item))throw Error('Для этой пары уже сохранён другой результат.')
    map.set(item.childId,item)
  }
  return [...map.values()]
}
export function appendOutcome(raw:string|null,entry:ShotOutcome){
  const {shots,outcomes,goalObservations,grindObservations}=readJournal(raw)
  const next=combine(outcomes,validateOutcomes(shots,[entry]))
  return next.length===outcomes.length?raw!:encode(shots,next,goalObservations,grindObservations)
}
/** First explicit goal save upgrades the journal. No migration on read/skip. */
export function appendGoalObservation(raw:string|null,entry:GoalObservation):string{
  const {shots,outcomes,goalObservations,grindObservations}=readJournal(raw)
  const next=combineGoalObservations(goalObservations,validateGoalObservations(shots,[entry]))
  return next.length===goalObservations.length?raw!:encode(shots,outcomes,next,grindObservations)
}
const equal=(a:EspressoShotV1,b:EspressoShotV1)=>JSON.stringify(a)===JSON.stringify(b)
/** Exact immutable retry is a no-op, divergent reuse is refused. */
export function appendShot(raw:string|null,entry:EspressoShotV1):string{
  const {shots:local,outcomes,goalObservations,grindObservations}=readJournal(raw),shot=canonicalShot(entry)
  const existing=local.find(s=>s.id===shot.id)
  if(existing){if(!equal(existing,shot))throw conflict();return raw!}
  return encode(validateShots([...local,shot]),outcomes,goalObservations,grindObservations)
}
/** Legacy absence means leave intact, never delete local measurements.
 * Validate complete snapshots and all shared IDs before returning a merge. */
export function mergeShotJournals(localRaw:string|null,incomingRaw:string|null):string|null{
  const {shots:local,outcomes,goalObservations,grindObservations}=readJournal(localRaw)
  if(incomingRaw===null)return localRaw
  const {shots:incoming,outcomes:extra,goalObservations:extraGoals,grindObservations:extraGrind}=readJournal(incomingRaw),known=new Map(local.map(s=>[s.id,s]))
  const added:EspressoShotV1[]=[]
  for(const shot of incoming){
    const old=known.get(shot.id)
    if(old){if(!equal(old,shot))throw conflict()}
    else {known.set(shot.id,shot);added.push(shot)}
  }
  const merged=combine(outcomes,extra)
  const mergedGoals=combineGoalObservations(goalObservations,extraGoals)
  const mergedGrind=combineGrindObservations(grindObservations,extraGrind)
  if(!added.length&&merged.length===outcomes.length&&mergedGoals.length===goalObservations.length&&mergedGrind.length===grindObservations.length)return localRaw
  if(localRaw===null)return incomingRaw
  return encode(validateShots([...local,...added]),merged,mergedGoals,mergedGrind)
}

export function appendGrindObservation(raw:string|null,entry:GrindObservation):string{
  const {shots,outcomes,goalObservations,grindObservations}=readJournal(raw)
  const next=combineGrindObservations(grindObservations,validateGrindObservations(shots,[entry]))
  return next.length===grindObservations.length?raw!:encode(shots,outcomes,goalObservations,next)
}
