import { BAG_KEY, assertBagBaseline, wrapBagBackup } from './bagBackup'
import type { AppData } from './sync/merge'
import type { GrinderProfile } from './types'
import { prepareFreshBackup } from './journalSnapshot'
import { withJournalRead } from './journalMutation'
import { downloadText } from './download'
import { addOutcomeBackupSection, captureOutcomeSnapshot, captureOutcomeRecoverySnapshot, outcomeSnapshotsMatch } from './brewlog/backupTemperatureOutcomes'

/** One actual file-export entry for Settings and the storage warning.
 * A protected raw journal/section is a separate recovery file, not a full
 * backup. Memory fallback can explicitly be incomplete, never silently omit. */
export async function downloadProtectedBackup(memory:()=>AppData,profile:GrinderProfile,memoryOnly=false){
  const captured=await withJournalRead(()=>{
    let baseline:ReturnType<typeof captureOutcomeSnapshot>|undefined
    let capture=captureOutcomeSnapshot
    let captureError:unknown
    try{baseline=capture(localStorage)}catch(error){captureError=error}
    const file=prepareFreshBackup(memory(),profile,memoryOnly)
    if(!baseline){
      // Only a genuinely incomplete core copy may use the raw recovery path.
      // A healthy persisted backup must still fail closed on unreadable data.
      if(!('incomplete' in file)||!file.incomplete)throw captureError
      capture=captureOutcomeRecoverySnapshot
      try{baseline=capture(localStorage)}catch{ /* explicit incomplete notice below */ }
    }
    if(baseline&&!outcomeSnapshotsMatch(baseline,capture(localStorage))){
      throw new Error('Данные сравнения Enso изменились. Повторите создание копии.')
    }
    return {file,baseline,capture,ledger:file.recovery||('incomplete' in file&&file.incomplete)?undefined:localStorage.getItem(BAG_KEY)}
  })
  const original=captured.baseline
    ?await addOutcomeBackupSection(captured.file,captured.baseline,globalThis.crypto?.subtle)
    :{...captured.file,notice:captured.file.notice+' Копия неполная: результаты сравнения Enso не удалось прочитать.'}
  const file=captured.ledger===null?original:
    captured.ledger===undefined
      ?{...original,notice:original.notice+' История пачек в эту отдельную копию не включена.'}
      :{...original,text:wrapBagBackup(original.text,captured.ledger)}
  await withJournalRead(()=>{
    if(captured.ledger!==undefined)assertBagBaseline(captured.ledger)
    if(captured.baseline&&!outcomeSnapshotsMatch(captured.baseline,captured.capture(localStorage))){
      throw new Error('Данные сравнения Enso изменились. Повторите создание копии.')
    }
    downloadText(file.filename,file.text)
  })
  return file
}
