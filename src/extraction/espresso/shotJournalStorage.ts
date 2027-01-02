import type {GrindObservation} from './grindObservation'
import type {GoalObservation} from './goalObservation'
import type {ShotOutcome} from './shotOutcome'
import {assertJournalMutationHeld,withJournalMutation} from '../../journalMutation'
import {appendGrindObservation,appendGoalObservation,appendOutcome,appendShot,mergeShotJournals,parseShotJournal,type EspressoShotV1} from './shotJournal'

export const ESPRESSO_SHOTS_KEY='brewmate.espresso-shots.v1'
const changed=()=>new Error('Журнал эспрессо изменился. Повторите действие; исходные данные сохранены.')
export function readEspressoShots(storage:Pick<Storage,'getItem'>=localStorage){return parseShotJournal(storage.getItem(ESPRESSO_SHOTS_KEY))}
export function assertEspressoBaseline(raw:string|null,storage:Pick<Storage,'getItem'>=localStorage){
  if(storage.getItem(ESPRESSO_SHOTS_KEY)!==raw)throw changed()
}
/** One nonqueued writer gate for shot saves and v5 imports, in addition to
 * the shared core journal lock. Avoid queued cross-tab writes on WebKit. */
export async function withEspressoShotGate<T>(operation:()=>T|Promise<T>):Promise<T>{
  const locks=globalThis.navigator?.locks
  if(!locks||typeof locks.request!=='function')throw Error('Браузер не поддерживает безопасное сохранение эспрессо.')
  return locks.request('brewmate:espresso-shot-write:v1',{ifAvailable:true},lock=>{
    if(!lock)throw Error('Журнал эспрессо занят другой вкладкой. Повторите позже.')
    return operation()
  })
}
function commit(before:string|null,next:string,storage:Pick<Storage,'getItem'|'setItem'|'removeItem'>){
  assertJournalMutationHeld()
  assertEspressoBaseline(before,storage)
  if(next===before)return true
  try{
    storage.setItem(ESPRESSO_SHOTS_KEY,next)
    assertEspressoBaseline(next,storage)
    return true
  }catch{
    // Never overwrite divergent bytes, and never claim unverified success.
    try{
      if(storage.getItem(ESPRESSO_SHOTS_KEY)===next){
        if(before===null)storage.removeItem(ESPRESSO_SHOTS_KEY)
        else storage.setItem(ESPRESSO_SHOTS_KEY,before)
        assertEspressoBaseline(before,storage)
      }
    }catch{/* caller reports unconfirmed persistence */}
    return false
  }
}
export async function saveEspressoShot(shot:EspressoShotV1,expectedRaw:string|null,verify?:()=>void){
  return withEspressoShotGate(()=>withJournalMutation(()=>{
    const before=localStorage.getItem(ESPRESSO_SHOTS_KEY)
    const next=appendShot(before,shot)
    if(next===before)return true // exact retry, no write, before freshness
    if(before!==expectedRaw)throw changed()
    verify?.()
    if(!commit(before,next,localStorage))throw Error('Сохранение эспрессо не подтверждено. Повторите действие.')
    return true
  }))
}
/** Plan synchronously under core lock before any existing backup writes. A
 * V1–V4 file has no shot section, thus must never erase the local key. */
export function planEspressoRestore(before:string|null,incoming:string|null,storage:Pick<Storage,'getItem'|'setItem'|'removeItem'>=localStorage){
  if(incoming===null)return null
  assertEspressoBaseline(before,storage)
  const next=mergeShotJournals(before,incoming)
  if(next===null||next===before)return null
  return ()=>{try{return commit(before,next,storage)}catch{return false}}
}

export function saveOutcome(entry:ShotOutcome){
  return withEspressoShotGate(()=>withJournalMutation(()=>{
    const before=localStorage.getItem(ESPRESSO_SHOTS_KEY)
    const next=appendOutcome(before,entry)
    if(!commit(before,next,localStorage))throw Error('Запись результата не подтверждена.')
  }))
}

/** Fresh validation under both write gates; stale pair or competing result
 * fails before any write, while an unrelated new shot is safe to retain. */
export function saveGoalObservation(entry:GoalObservation){
  return withEspressoShotGate(()=>withJournalMutation(()=>{
    const before=localStorage.getItem(ESPRESSO_SHOTS_KEY)
    const next=appendGoalObservation(before,entry)
    if(!commit(before,next,localStorage))throw Error('Запись оценки не подтверждена. Повторите действие.')
  }))
}

export function saveGrindObservation(entry:GrindObservation,stillCurrent:()=>boolean){
  return withEspressoShotGate(()=>withJournalMutation(()=>{
    const before=localStorage.getItem(ESPRESSO_SHOTS_KEY)
    const next=appendGrindObservation(before,entry)
    if(!stillCurrent())throw changed()
    if(!commit(before,next,localStorage))throw Error('Запись оценки не подтверждена. Повторите действие.')
  }))
}
