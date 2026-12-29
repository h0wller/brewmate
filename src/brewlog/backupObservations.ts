import type { BrewLog } from '../types'
import { inspectRawJsonFidelity } from '../rawJsonInspection'
import { brewObservationKey, parseBrewObservation, readBrewObservation } from './brewObservation'
import { wouldDiscardOpaqueCurveEvidence, sanitizeData } from '../sync/merge'
import { retainsOpaqueCupFields } from './opaqueFields'
import { logForStorage } from './grindSource'

export const OBSERVATION_BACKUP_FIELD = 'brewObservations'
const PREFIX = 'brewmate.observation.'
const LOGS = 'brewmate.logs.v1', DELETED = 'brewmate.deleted.v1'
type ReadStore = Pick<Storage,'length'|'key'|'getItem'>
type WriteStore = ReadStore & Pick<Storage,'setItem'>
type RawEntry = { key: string; raw: string }
type Parents = { logs: readonly BrewLog[]; deleted: Readonly<Record<string,number>> }
type Section = {version:1;active:RawEntry[];archived:RawEntry[];recovery:RawEntry[]}
const object = (value:unknown):value is Record<string,unknown> =>
  !!value && typeof value==='object' && !Array.isArray(value) && [Object.prototype,null].includes(Object.getPrototypeOf(value))
const exact = (value:Record<string,unknown>,keys:string[]) => Reflect.ownKeys(value).length===keys.length && keys.every(k=>Object.hasOwn(value,k))
const id = (v:unknown):v is string => typeof v==='string' && !!v.trim() && !Object.hasOwn(Object.prototype,v)
const time = (v:unknown):v is number => typeof v==='number' && Number.isSafeInteger(v) && v>=0 && !Object.is(v,-0)
const invalid = () => new Error('В копии есть некорректные наблюдения Enso. Импорт остановлен до записи. Сохраните исходный файл.')
const changed = () => new Error('Наблюдения Enso или журнал изменились во время операции. Повторите действие.')

function capture(store:ReadStore):RawEntry[] {
  const keys:string[]=[]
  const length=store.length
  if(!Number.isSafeInteger(length)||length<0)throw changed()
  for(let i=0;i<length;i++){
    const key=store.key(i)
    if(key===null)throw changed()
    if(key.startsWith(PREFIX))keys.push(key)
  }
  if(store.length!==length || new Set(keys).size!==keys.length)throw changed()
  return keys.sort().map(key=>{
    const raw=store.getItem(key)
    if(raw===null)throw changed()
    return {key,raw}
  })
}
const sameEntries=(a:RawEntry[],b:RawEntry[])=>a.length===b.length && a.every((e,i)=>e.key===b[i]?.key && e.raw===b[i]?.raw)
function validatedParents(logs:unknown,deleted:unknown):Parents {
  if(!Array.isArray(logs) || logs.some(log=>!object(log)||!id(log.id)) ||
      !object(deleted)||Object.entries(deleted).some(([key,value])=>!id(key)||!time(value))||
      wouldDiscardOpaqueCurveEvidence({logs}))throw invalid()
  for(const entry of logs){
    if(retainsOpaqueCupFields(entry,undefined))continue
    const [projected]=sanitizeData({logs:[entry]}).logs
    if(!retainsOpaqueCupFields(entry,projected?logForStorage(projected):undefined))throw invalid()
  }
  return {logs:logs as BrewLog[],deleted:deleted as Record<string,number>}
}
function parentBytes(store:ReadStore) { return [store.getItem(LOGS),store.getItem(DELETED)] as const }
function decodeParents(bytes:ReturnType<typeof parentBytes>):Parents {
  const [logs,deleted]=[bytes[0]??'[]',bytes[1]??'{}']
  if(inspectRawJsonFidelity(logs)!=='ok'||inspectRawJsonFidelity(deleted)!=='ok')throw invalid()
  return validatedParents(JSON.parse(logs),JSON.parse(deleted))
}
function recordFor(entry:RawEntry) {
  const record=parseBrewObservation(entry.raw)
  if(!record || brewObservationKey({id:record.cup.logId,createdAt:record.cup.createdAt,startedAt:record.cup.startedAt})!==entry.key)return undefined
  return record
}
function archived(entry:RawEntry,parents:Parents) {
  const record=recordFor(entry)
  return !!record && Object.hasOwn(parents.deleted,record.cup.logId) &&
    time(parents.deleted[record.cup.logId]) && parents.deleted[record.cup.logId]>=record.cup.createdAt
}
function active(entry:RawEntry,parents:Parents) {
  const record=recordFor(entry)
  if(!record)return false
  const cup=parents.logs.find(row=>row.id===record.cup.logId)
  if(!cup)return false
  const result=readBrewObservation(cup,{store:{getItem:key=>key===entry.key?entry.raw:null},readLogs:()=>parents.logs,readDeleted:()=>parents.deleted})
  return (result.kind==='saved'||result.kind==='cleared') && result.raw===entry.raw
}
const sectionEmpty=(section:Section)=>!section.active.length&&!section.archived.length&&!section.recovery.length

/** Keeps exact stored strings. Only verified live parents allow active importable reports. */
export function captureObservationBackup(store:ReadStore,backup:{logs:unknown;deleted:unknown},fromMemory=false) {
  const bytes=capture(store)
  let parentRaw:ReturnType<typeof parentBytes>|undefined
  let parents:Parents|undefined
  let backupParents:Parents|undefined
  if(bytes.length&&!fromMemory)try {
    parentRaw=parentBytes(store)
    parents=decodeParents(parentRaw)
    backupParents=validatedParents(backup.logs,backup.deleted)
  } catch { parents=undefined;backupParents=undefined }
  const section:Section={version:1,active:[],archived:[],recovery:[]}
  for(const entry of bytes){
    if(parents && backupParents && archived(entry,parents) && archived(entry,backupParents))section.archived.push(entry)
    else if(parents && backupParents && active(entry,parents) && active(entry,backupParents))section.active.push(entry)
    else section.recovery.push(entry)
  }
  return {section:sectionEmpty(section)?undefined:section, assertUnchanged:()=>{
    const now=parentRaw&&parentBytes(store)
    if(!sameEntries(bytes,capture(store)) || (parentRaw && (now?.[0]!==parentRaw[0]||now?.[1]!==parentRaw[1])))throw changed()
  }}
}

/** Validate the v2 section before any writes. Raw recovery is a file, not a restore source. */
export function readObservationImport(raw:unknown):Section|undefined {
  if(!object(raw)||!Object.hasOwn(raw,OBSERVATION_BACKUP_FIELD))return undefined
  const section=raw[OBSERVATION_BACKUP_FIELD]
  if(!object(section)||!exact(section,['version','active','archived','recovery'])||section.version!==1)throw invalid()
  const keys=new Set<string>()
  const read=(value:unknown):RawEntry[]=>{
    if(!Array.isArray(value))throw invalid()
    return value.map(item=>{
      if(!object(item)||!exact(item,['key','raw'])||typeof item.key!=='string'||!item.key.startsWith(PREFIX)||typeof item.raw!=='string')throw invalid()
      if(keys.has(item.key))throw new Error('В копии повторяется ключ наблюдения Enso. Импорт остановлен до записи.')
      keys.add(item.key)
      return {key:item.key,raw:item.raw}
    })
  }
  const result:Section={version:1,active:read(section.active),archived:read(section.archived),recovery:read(section.recovery)}
  if(sectionEmpty(result))throw invalid()
  if(result.recovery.length)throw new Error('В файле есть исходные наблюдения Enso для ручного восстановления; обычный импорт не применён.')
  const parents=validatedParents(raw.logs??[],raw.deleted??{})
  if(result.active.some(entry=>!active(entry,parents))||result.archived.some(entry=>!archived(entry,parents)))throw invalid()
  return result
}

interface RestorePlan {
  baseline:RawEntry[]
  parentRaw:ReturnType<typeof parentBytes>
  incoming:RawEntry[]
  protectedLocal:RawEntry[]
  inactiveLocal:RawEntry[]
  writes:RawEntry[]
}

/** Pure preflight apart from reading storage. Never overwrite local raw values,
 * including explicit clears, and do not silently rebind/lose local evidence. */
export function planObservationRestore(store:ReadStore,incoming:Section|undefined,merged:Parents):RestorePlan|undefined {
  const baseline=capture(store)
  if(!baseline.length&&!incoming?.active.length)return undefined
  const parentRaw=parentBytes(store)
  // Corrupt parent bytes are not safe witnesses even when normal backup readers
  // would accept their decoded projection.
  const source=decodeParents(parentRaw)
  validatedParents(merged.logs,merged.deleted)
  const protectedLocal:RawEntry[]=[]
  const inactiveLocal:RawEntry[]=[]
  for(const entry of baseline){
    const was=active(entry,source), next=active(entry,merged)
    if((was&&!next&&!archived(entry,merged))||(!was&&next)) {
      throw new Error('Импорт изменит привязку локального наблюдения Enso. Импорт остановлен до записи; сохраните обе копии.')
    }
    if(was)protectedLocal.push(entry)
    else inactiveLocal.push(entry)
  }
  const entries=incoming?.active??[]
  const byKey=new Map(baseline.map(entry=>[entry.key,entry.raw]))
  const writes:RawEntry[]=[]
  for(const entry of entries){
    if(!active(entry,merged))throw invalid()
    const prior=byKey.get(entry.key)
    if(prior!==undefined && prior!==entry.raw)throw new Error('В копии и на устройстве конфликт наблюдения Enso. Импорт остановлен до записи; сохраните обе копии.')
    if(prior===undefined)writes.push(entry)
  }
  return {baseline,parentRaw,incoming:entries,protectedLocal,inactiveLocal,writes:writes.sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0)}
}

export function assertObservationRestoreUnchanged(store:ReadStore,plan:RestorePlan) {
  const raw=parentBytes(store)
  if(!sameEntries(plan.baseline,capture(store))||raw[0]!==plan.parentRaw[0]||raw[1]!==plan.parentRaw[1])throw changed()
}

/** Called only after successful core writes. Cooperative lock, exact readback,
 * no transaction, rollback or blind retry. A confirmed prefix can survive. */
export function commitObservationRestore(store:WriteStore,plan:RestorePlan) {
  let written=0
  const total=plan.writes.length
  const failure=()=>({ok:false,written,total})
  try {
    const raw=parentBytes(store)
    const parents=decodeParents(raw)
    if(plan.incoming.some(entry=>!active(entry,parents))||
        plan.protectedLocal.some(entry=>!active(entry,parents)&&!archived(entry,parents))||
        plan.inactiveLocal.some(entry=>active(entry,parents)))return failure()
    const expected=[...plan.baseline]
    const unchanged=()=> {
      const now=parentBytes(store)
      return now[0]===raw[0]&&now[1]===raw[1]&&sameEntries(expected,capture(store))
    }
    if(!unchanged())return failure()
    for(const entry of plan.writes){
      if(!unchanged()||store.getItem(entry.key)!==null)return failure()
      try {store.setItem(entry.key,entry.raw)}catch { /* verify exact bytes once */ }
      if(store.getItem(entry.key)!==entry.raw)return failure()
      written++
      expected.push(entry)
      expected.sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0)
    }
    return {ok:unchanged(),written,total}
  } catch {return failure()}
}
