import type { BrewLog } from './types'

type Cup = Pick<BrewLog,'id'|'createdAt'|'startedAt'|'beanId'>
export type Action =
  | {kind:'open'; bag:string; bean:string; initialMg:number|null}
  | {kind:'confirm'; bag:string; revision:number; cup:Cup; actualMg:number}
  | {kind:'espresso'; bag:string; revision:number; shotId:string; recordedAt:number; bean:string; lotCreatedAt:number; actualMg:number}
  | {kind:'weigh'; bag:string; revision:number; measuredMg:number}
type Balance = {bean:string; remainingMg:number|null; revision:number}
export type History = readonly Action[]

function requireValid(ok:unknown):asserts ok {
  if(!ok) throw Error('Invalid or conflicting inventory history')
}
const id=(v:string)=>typeof v==='string' && v.trim()===v && v.length>0 && v.length<=160
const mass=(v:number)=>Number.isSafeInteger(v)&&v>=0
function fields(value:object,expected:string){
  requireValid(Object.keys(value).sort().join(' ')===expected && Object.keys(value).length===expected.split(' ').length)
}
function canonical(a:Action){
  if(a.kind==='open')return [a.kind,a.bag,a.bean,a.initialMg]
  if(a.kind==='weigh')return [a.kind,a.bag,a.revision,a.measuredMg]
  if(a.kind==='espresso')return [a.kind,a.bag,a.revision,a.shotId,a.recordedAt,a.bean,a.lotCreatedAt,a.actualMg]
  return [a.kind,a.bag,a.revision,key(a.cup),a.cup.beanId,a.actualMg]
}
const key=(c:Cup)=>JSON.stringify([c.id,c.createdAt,c.startedAt])

// Narrow subset of #465. One history owns ALL bags, independent of journal
// deletion. Each accepted movement advances the per-bag optimistic revision.
export function replay(history:History) {
  requireValid(Array.isArray(history))
  const bags=new Map<string,Balance>()
  const cups=new Map<string,Action>()
  const lots=new Map<string,number>()
  const shots=new Map<string,Extract<Action,{kind:'espresso'}>>()
  const ids=new Map<string,string>()
  for(const a of history){
    requireValid(a && id(a.bag))
    if(a.kind==='open'){
      fields(a,'bag bean initialMg kind')
      requireValid(!bags.has(a.bag)&&id(a.bean)&&(a.initialMg===null||mass(a.initialMg)))
      bags.set(a.bag,{bean:a.bean,remainingMg:a.initialMg,revision:0})
      continue
    }
    const b=bags.get(a.bag)
    requireValid(b && a.revision===b.revision)
    if(a.kind==='weigh'){
      fields(a,'bag kind measuredMg revision')
      requireValid(mass(a.measuredMg))
      b.remainingMg=a.measuredMg
    }else{
      if(a.kind==='espresso'){
        fields(a,'actualMg bag bean kind lotCreatedAt recordedAt revision shotId')
        requireValid(id(a.shotId)&&!shots.has(a.shotId)&&a.bean===b.bean&&mass(a.recordedAt)&&
          mass(a.lotCreatedAt)&&a.lotCreatedAt>0&&mass(a.actualMg)&&a.actualMg>0&&a.actualMg<=500000)
        requireValid(!lots.has(a.bag)||lots.get(a.bag)===a.lotCreatedAt)
        lots.set(a.bag,a.lotCreatedAt)
        shots.set(a.shotId,a)
      }else{
        requireValid(a.kind==='confirm' && mass(a.actualMg) && a.actualMg>0)
        fields(a,'actualMg bag cup kind revision')
        const c=a.cup
        requireValid(c && id(c.id)&&c.beanId===b.bean && mass(c.createdAt)&&c.createdAt>0 && mass(c.startedAt)&&c.startedAt>0)
        fields(c,'beanId createdAt id startedAt')
        requireValid(!ids.has(c.id))
        ids.set(c.id,key(c))
        cups.set(key(c),a)
      }
      if(b.remainingMg!==null){
        requireValid(a.actualMg<=b.remainingMg)
        b.remainingMg-=a.actualMg
      }
    }
    b.revision++
  }
  return {bags,cups,shots}
}

// A skipped confirmation never reaches storage. Project the anchor explicitly:
// a real BrewLog may also contain a planned dose, notes and measurements.
export function append(history:History, action:Action|null):History {
  if(action===null)return history
  const {cups,shots}=replay(history)
  if(action.kind==='espresso'&&shots.has(action.shotId)){
    requireValid(JSON.stringify(canonical(shots.get(action.shotId)!))===JSON.stringify(canonical(action)))
    return history
  }
  if(action.kind==='confirm'){
    const {id,startedAt,createdAt,beanId}=action.cup
    const prior=cups.get(key(action.cup))
    if(prior){
      requireValid(prior.kind==='confirm' && prior.revision===action.revision && prior.bag===action.bag && prior.actualMg===action.actualMg && prior.cup.beanId===beanId)
      return history
    }
    action={kind:'confirm',bag:action.bag,revision:action.revision,actualMg:action.actualMg,cup:{id,startedAt,createdAt,beanId}}
  }
  const next=[...history,{...action}]
  replay(next)
  return next
}

// Reject forks rather than overwriting physical measurements with older data.
export function recover(local:History, incoming:History|undefined):History {
  replay(local)
  if(incoming===undefined)return local
  replay(incoming)
  const n=Math.min(local.length,incoming.length)
  requireValid(JSON.stringify(local.slice(0,n).map(canonical))===JSON.stringify(incoming.slice(0,n).map(canonical)))
  return incoming.length>local.length?structuredClone(incoming):local
}
