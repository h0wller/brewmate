import {MAX_BACKUP_FILE_BYTES} from '../../backup'
import {parseBagBackup} from '../../bagBackup'
import {inspectRawJsonFidelity} from '../../rawJsonInspection'
import {parseShotJournal} from './shotJournal'

const app='brewmate-measurements-backup'
const invalid=()=>new Error('Раздел резервной копии эспрессо повреждён или несовместим. Исходный файл сохранён.')
const record=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x)
function checked(raw:string):unknown{
  if(inspectRawJsonFidelity(raw)!=='ok')throw invalid()
  return JSON.parse(raw)
}
/** A protected v5 envelope is the only allowed place for espresso records.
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
export function parseEspressoBackup(text:string){
  if(inspectRawJsonFidelity(text)!=='ok')return {...parseBagBackup(text),espressoShots:null}
  const root=checked(text)
  if(record(root)&&root.app===app&&root.version===5){
    if(Object.keys(root).sort().join(',')!=='app,espressoShots,version,wire'||typeof root.wire!=='string'||typeof root.espressoShots!=='string')throw invalid()
    parseShotJournal(root.espressoShots)
    checkedInner(root.wire)
    return {...legacyOnly(root.wire),espressoShots:root.espressoShots as string}
  }
  return {...legacyOnly(text),espressoShots:null}
}
export function wrapEspressoBackup(wire:string,espressoShots:string){
  // Export can preserve protected recovery-only envelopes that ordinary
  // import must reject. Their validation belongs to existing export path.
  checkedInner(wire)
  parseShotJournal(espressoShots)
  const text=JSON.stringify({app,version:5,wire,espressoShots})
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
