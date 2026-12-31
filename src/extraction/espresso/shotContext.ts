import {readSnapshotGrind} from '../../grinders/grind'
import type {Grind} from '../../types'
import {waterProfilesFrom,type WaterProfile} from '../../water/profiles'
import {stableJson} from '../../sync/merge'

export type ShotContext={
  version:1
  lot?:{id:string;name:string;createdAt:number;roastDate?:string}
  water?:Pick<WaterProfile,'id'|'name'|'gh'|'alkalinity'|'tds'|'unit'|'ghMgKg'|'alkalinityMgKg'>
  grind?:{grinder:NonNullable<Grind['grinder']>;setting?:string;redClix?:boolean}
  machine?:string
  basket?:string
  temperatureC?:number
  pressureBar?:number
}
function requireValid(value:unknown):asserts value{
  if(!value)throw Error('Проверь условия шота. Контекст повреждён или несовместим.')
}
const label=(x:unknown)=>typeof x==='string'&&!!x.trim()&&x.length<=200
export function checkedContext(value:unknown):ShotContext{
  const c=value as ShotContext
  requireValid(c?.version===1)
  const out:ShotContext={version:1}
  if(c.lot){
    const {id,name,createdAt,roastDate}=c.lot
    requireValid(label(id)&&label(name)&&Number.isSafeInteger(createdAt)&&createdAt>0&&
      (roastDate===undefined||label(roastDate)))
    out.lot={id,name,createdAt,roastDate}
  }
  if(c.water){
    const {id,name,gh,alkalinity,tds,unit,ghMgKg,alkalinityMgKg}=waterProfilesFrom({waterProfiles:[c.water]})[0]
    requireValid(label(id)&&label(name))
    out.water={id,name,gh,alkalinity,tds,unit,ghMgKg,alkalinityMgKg}
  }
  if(c.grind){
    const g=readSnapshotGrind(c.grind)
    const {redClix}=c.grind
    requireValid(g?.grinder&&(redClix===undefined||typeof redClix==='boolean'))
    out.grind={grinder:g.grinder,setting:g.setting,redClix}
  }
  for(const k of ['machine','basket'] as const)if(c[k]!==undefined){
    requireValid(label(c[k]));out[k]=c[k]
  }
  for(const k of ['temperatureC','pressureBar'] as const){
    const n=c[k]
    if(n!==undefined){
      requireValid(Number.isFinite(n)&&n>0&&n<=(k==='temperatureC'?150:50))
      out[k]=n
    }
  }
  requireValid(Object.keys(out).length>1&&stableJson(out)===stableJson(c))
  return out
}

// Missing observations never prove a match. Only veto an explicit contradiction.
export function contextConflict(a?:ShotContext,b?:ShotContext){
  if(!a||!b)return false
  return (Object.keys(a) as (keyof ShotContext)[]).some(k=>
    a[k]!==undefined&&b[k]!==undefined&&stableJson(a[k])!==stableJson(b[k]))
}
