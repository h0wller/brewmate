import { MAX_BACKUP_FILE_BYTES } from './backup'
import { parseOutcomeBackupJson } from './brewlog/backupTemperatureOutcomes'
import { inspectRawJsonFidelity } from './rawJsonInspection'
import { recover, replay, type History } from './bagLedger'

export const BAG_KEY='brewmate.bag-ledger.v1'
const app='brewmate-measurements-backup'
const invalid=()=>new Error('История пачек повреждена или несовместима. Сохраните исходный файл.')
function checked(text:string){
  if(typeof text!=='string'||inspectRawJsonFidelity(text)!=='ok')throw invalid()
  return JSON.parse(text)
}
export function history(raw:string):History{
  const rows=checked(raw)
  if(!Array.isArray(rows)||!rows.length)throw invalid()
  try{replay(rows)}catch{throw invalid()}
  return rows
}
function reserved(root:unknown){
  return !!root&&typeof root==='object'&&['ledger','bagLedgers','wire'].some(k=>Object.hasOwn(root,k))
}
export function parseBagBackup(text:string){
  if(inspectRawJsonFidelity(text)!=='ok')return {...parseOutcomeBackupJson(text),ledger:null}
  const root=JSON.parse(text)
  if(root?.app===app&&root.version===4){
    if(Object.keys(root).sort().join(',')!=='app,ledger,version,wire'||typeof root.ledger!=='string')throw invalid()
    if(history(root.ledger).some(a=>a.kind==='espresso'))throw invalid()
    const inner=checked(root.wire)
    if(reserved(inner)||reserved(inner?.data))throw invalid()
    if(inner?.app===app){
      if(![1,2,3].includes(inner.version)||Object.keys(inner).sort().join(',')!=='app,data,version')throw invalid()
    }else if(inner?.app!=='brewmate'||inner.version!==1)throw invalid()
    const parsed=parseOutcomeBackupJson(root.wire)
    const core=parsed.core as Record<string,unknown>
    if(core?.app!=='brewmate'||core.version!==1||!Array.isArray(core.logs))throw invalid()
    assertBagCupAnchors(root.ledger,core.logs)
    return {...parsed,ledger:root.ledger as string}
  }
  if(reserved(root)||reserved(root?.data))throw invalid()
  return {...parseOutcomeBackupJson(text),ledger:null}
}

export async function readBagBackupFile(file:Pick<File,'size'|'arrayBuffer'>){
  if(file.size>MAX_BACKUP_FILE_BYTES)throw Error('Файл слишком большой. Импорт остановлен. Исходный файл не изменён.')
  const buffer=await file.arrayBuffer()
  let text:string
  try{text=new TextDecoder('utf-8',{fatal:true}).decode(buffer)}
  catch{throw Error('Файл не является корректным UTF-8. Исходный файл не изменён.')}
  return parseBagBackup(text)
}

export function wrapBagBackup(wire:string,ledger:string){
  // Recovery-only sections remain exportable even when ordinary import is forbidden.
  if(history(ledger).some(a=>a.kind==='espresso'))throw invalid()
  const inner=checked(wire)
  const core=inner?.app===app?inner.data:inner
  if(!Array.isArray(core?.logs))throw invalid()
  assertBagCupAnchors(ledger,core.logs)
  const text=JSON.stringify({app,version:4,wire,ledger})
  checked(text)
  return text
}

// A deleted cup need not exist. A reused ID must still name the same cup.
export function assertBagCupAnchors(raw:string,logs:readonly {id:string;createdAt:number;startedAt?:number;beanId?:string}[]){
  const cups=new Map(logs.map(c=>[c.id,c]))
  for(const action of history(raw)){
    if(action.kind!=='confirm')continue
    const anchor=action.cup
    const cup=cups.get(anchor.id)
    if(cup&&(cup.createdAt!==anchor.createdAt||cup.startedAt!==anchor.startedAt||cup.beanId!==anchor.beanId))throw invalid()
  }
}

export function assertBagBaseline(raw:string|null){
  if(localStorage.getItem(BAG_KEY)!==raw)throw Error('История пачек изменилась. Повторите действие.')
}

// All callers hold the journal mutation lock. Never rewrite a matching
// prefix or compensate over a concurrent writer's bytes.
export function planBagRestore(before:string|null,incoming:string|null){
  if(incoming===null)return null
  assertBagBaseline(before)
  const local=before===null?[]:history(before)
  const next=history(incoming)
  let merged:History
  try{merged=recover(local,next)}catch{throw invalid()}
  if(next.length<local.length)throw Error('В файле устаревшая история пачек. Импорт остановлен, местная история сохранена.')
  if(merged===local)return null
  return ()=>{
    try{assertBagBaseline(before)}catch{return false}
    try{
      localStorage.setItem(BAG_KEY,incoming)
      assertBagBaseline(incoming)
      return true
    }catch{
      try{
        if(localStorage.getItem(BAG_KEY)===incoming){
          if(before===null)localStorage.removeItem(BAG_KEY)
          else localStorage.setItem(BAG_KEY,before)
          assertBagBaseline(before)
        }
      }catch{/* Caller reports an unconfirmed import. */}
      return false
    }
  }
}

export function hasBagUse(id:string){
  try{
    const raw=localStorage.getItem(BAG_KEY)
    return raw!==null&&history(raw).some(a=>a.kind==='confirm'&&a.cup.id===id)
  }catch{return true}
}
