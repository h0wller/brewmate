import {MAX_BACKUP_FILE_BYTES} from '../../backup'
import {parseBagBackup,history,assertBagCupAnchors} from '../../bagBackup'
import {inspectRawJsonFidelity} from '../../rawJsonInspection'
import {parseShotJournal,readJournal} from './shotJournal'

const app='brewmate-measurements-backup'
const invalid=()=>new Error('Раздел резервной копии эспрессо повреждён или несовместим. Исходный файл сохранён.')
const record=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x)
function checked(raw:string):unknown{
  if(inspectRawJsonFidelity(raw)!=='ok')throw invalid()
  return JSON.parse(raw)
}
/** A protected v5/v6 envelope is the only allowed place for espresso records.
 * Reject reserved shadow fields in legacy root, data and v4 wire. */
function noShadow(raw:string){
  const root=checked(raw)
  if(record(root)){
    if(Object.hasOwn(root,'espressoShots')||record(root.data)&&Object.hasOwn(root.data,'espressoShots')||root.app===app&&root.version===5)throw invalid()
    if(root.app===app&&root.version===4&&typeof root.wire==='string'){
      const inner=checked(root.wire)
      if(record(inner)&&(Object.hasOwn(inner,'espressoShots')||record(inner.data)&&Object.hasOwn(inner.data,'espressoShots')||inner.version===5&&inner.app===app))throw invalid()
    }
  }
  return root
}
const coreFields=new Set(['app','version','exportedAt','recipes','sessions','beans','logs','grindChecks','dialInProfiles','photoProfiles','deleted','grinderProfile','personal','extractionRecords','rawExtractionRecordsRecovery','archivedExtractionRecordsRecovery','waterProfiles','waterConcentrates','brewObservations','temperatureOutcomes'])
/** V5 may only claim to preserve an actual known BrewMate wire; unlike a
 * standalone legacy import, it cannot silently ignore an unknown root/version. */
function checkedInner(raw:string,allowBag=true){
  const root=noShadow(raw)
  if(!record(root))throw invalid()
  if(root.app===app&&root.version===4){
    if(!allowBag||Object.keys(root).sort().join(',')!=='app,ledger,version,wire'||typeof root.wire!=='string'||typeof root.ledger!=='string')throw invalid()
    checkedInner(root.wire,false);return
  }
  let core:unknown=root
  if(root.app===app){
    if(typeof root.version!=='number'||![1,2,3].includes(root.version)||Object.keys(root).sort().join(',')!=='app,data,version')throw invalid()
    core=root.data
  }
  if(!record(core)||core.app!=='brewmate'||core.version!==1||!Array.isArray(core.logs)||Object.keys(core).some(k=>!coreFields.has(k)))throw invalid()
}
function legacyOnly(raw:string){noShadow(raw);return parseBagBackup(raw)}
// Only V6 carries shot movements. The journal, physical history and
// original V1–3 wire travel together. Legacy V4 stays filter-only.
export function assertShotUses(ledger:string,espressoShots:string|null){
  const uses=history(ledger).filter(a=>a.kind==='espresso')
  if(!uses.length)return false
  const shots=new Map(parseShotJournal(espressoShots).map(s=>[s.id,s]))
  for(const a of uses){
    const shot=shots.get(a.shotId),lot=shot?.context?.lot
    if(!shot||!lot||lot.id!==a.bean||lot.createdAt!==a.lotCreatedAt||
      shot.recordedAt!==a.recordedAt||shot.doseG!==a.actualMg/1000)throw invalid()
  }
  return true
}
function validateV6(wire:string,espressoShots:string,ledger:string){
  checkedInner(wire,false)
  if(!assertShotUses(ledger,espressoShots))throw invalid()
  const root=JSON.parse(wire)
  assertBagCupAnchors(ledger,(root.app===app?root.data:root).logs)
}
const hasGrindMemory=(espressoShots:string)=>readJournal(espressoShots).grindObservations.length>0
export function parseEspressoBackup(text:string){
  if(inspectRawJsonFidelity(text)!=='ok')return {...parseBagBackup(text),espressoShots:null}
  const root=checked(text)
  // New V7/V8 envelopes are the only place for a V5 grind journal; legacy
  // V5/V6 readers reject such a journal before any import write.
  if(record(root)&&root.app===app&&root.version===8){
    const {wire,ledger,espressoShots}=root
    if(Object.keys(root).sort().join(',')!=='app,espressoShots,ledger,version,wire'||
      typeof wire!=='string'||typeof ledger!=='string'||typeof espressoShots!=='string')throw invalid()
    if(!hasGrindMemory(espressoShots))throw invalid()
    validateV6(wire,espressoShots,ledger)
    return {...legacyOnly(wire),ledger,espressoShots}
  }
  if(record(root)&&root.app===app&&root.version===7){
    if(Object.keys(root).sort().join(',')!=='app,espressoShots,version,wire'||
      typeof root.wire!=='string'||typeof root.espressoShots!=='string')throw invalid()
    if(!hasGrindMemory(root.espressoShots))throw invalid()
    checkedInner(root.wire)
    return {...legacyOnly(root.wire),espressoShots:root.espressoShots}
  }
  if(record(root)&&root.app===app&&root.version===6){
    const {wire,ledger,espressoShots}=root
    if(Object.keys(root).sort().join(',')!=='app,espressoShots,ledger,version,wire'||
      typeof wire!=='string'||typeof ledger!=='string'||typeof espressoShots!=='string')throw invalid()
    if(hasGrindMemory(espressoShots))throw invalid()
    validateV6(wire,espressoShots,ledger)
    return {...legacyOnly(wire),ledger,espressoShots}
  }
  if(record(root)&&root.app===app&&root.version===5){
    if(Object.keys(root).sort().join(',')!=='app,espressoShots,version,wire'||typeof root.wire!=='string'||typeof root.espressoShots!=='string')throw invalid()
    if(hasGrindMemory(root.espressoShots))throw invalid()
    checkedInner(root.wire)
    return {...legacyOnly(root.wire),espressoShots:root.espressoShots as string}
  }
  return {...legacyOnly(text),espressoShots:null}
}
export function wrapEspressoBackup(wire:string,espressoShots:string,ledger?:string){
  // Export can preserve protected recovery-only envelopes that ordinary
  // import must reject. Their validation belongs to existing export path.
  const grind=hasGrindMemory(espressoShots)
  checkedInner(wire)
  if(ledger!==undefined)validateV6(wire,espressoShots,ledger)
  else {
    const inner=JSON.parse(wire)
    if(inner.version===4&&assertShotUses(inner.ledger,espressoShots))throw invalid()
  }
  const version=grind?(ledger===undefined?7:8):(ledger===undefined?5:6)
  const text=JSON.stringify({app,version,wire,espressoShots,ledger})
  if(new TextEncoder().encode(text).length>MAX_BACKUP_FILE_BYTES)throw invalid()
  checked(text)
  return text
}
export async function readEspressoBackupFile(file:Pick<File,'size'|'arrayBuffer'>){
  if(file.size>MAX_BACKUP_FILE_BYTES)throw Error('Файл слишком большой. Импорт остановлен. Исходный файл не изменён.')
  let text:string
  try{text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer())}
  catch{throw Error('Файл не является корректным UTF-8. Исходный файл не изменён.')}
  return parseEspressoBackup(text)
}
