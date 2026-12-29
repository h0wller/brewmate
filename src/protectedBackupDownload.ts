import type { AppData } from './sync/merge'
import type { GrinderProfile } from './types'
import { prepareFreshBackup } from './journalSnapshot'
import { withJournalRead } from './journalMutation'
import { downloadText } from './download'
import { addOutcomeBackupSection, captureOutcomeSnapshot, outcomeSnapshotsMatch } from './brewlog/backupTemperatureOutcomes'

/** One actual file-export entry for Settings and the storage warning.
 * A protected raw journal/section is a separate recovery file, not a full
 * backup. Memory fallback can explicitly be incomplete, never silently omit. */
export async function downloadProtectedBackup(memory:()=>AppData,profile:GrinderProfile,memoryOnly=false){
  const captured=await withJournalRead(()=>{
    let baseline:ReturnType<typeof captureOutcomeSnapshot>|undefined
    try{baseline=captureOutcomeSnapshot(localStorage)}catch(error){if(!memoryOnly)throw error}
    const file=prepareFreshBackup(memory(),profile,memoryOnly)
    if(baseline&&!outcomeSnapshotsMatch(baseline,captureOutcomeSnapshot(localStorage))){
      throw new Error('Данные сравнения Enso изменились. Повторите создание копии.')
    }
    return {file,baseline}
  })
  const file=captured.baseline
    ?await addOutcomeBackupSection(captured.file,captured.baseline,globalThis.crypto?.subtle)
    :{...captured.file,notice:captured.file.notice+' Копия неполная: результаты сравнения Enso не удалось прочитать.'}
  await withJournalRead(()=>{
    if(captured.baseline&&!outcomeSnapshotsMatch(captured.baseline,captureOutcomeSnapshot(localStorage))){
      throw new Error('Данные сравнения Enso изменились. Повторите создание копии.')
    }
    downloadText(file.filename,file.text)
  })
  return file
}
