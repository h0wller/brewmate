import { useEffect, useState } from 'react'
import type { GrinderProfile } from './types'
import type { AppData } from './sync/merge'
import { prepareFreshBackup } from './journalSnapshot'
import { withJournalRead } from './journalMutation'
import { CKEY, CUPPING_PROTECTED, LOCAL_JOURNAL_PROTECTED, LOCAL_JOURNAL_UNREADABLE } from './storage'
import { GRIND_CHECKS_KEY, GRIND_CHECKS_PROTECTED, PHOTO_GRIND_PROFILES_KEY, PHOTO_PROFILES_PROTECTED } from './grind/store'
import { GRINDER_KEY, PROFILE_PROTECTED } from './grinders/profile'
import { downloadText } from './download'
import { subscribeStorageError } from './storageError'
import type { StorageErrorInfo } from './storageError'

/* Сбой записи или удаления должен получить сообщение, соответствующее реально неудачной операции. */
export function StorageWarning({ backup, profile }: { backup: () => AppData; profile: GrinderProfile }) {
  const [failure, setFailure] = useState<StorageErrorInfo | null>(null)
  const [hidden, setHidden] = useState(false)
  const [exportNotice, setExportNotice] = useState('')
  const [showMemoryCopy, setShowMemoryCopy] = useState(false)

  useEffect(() => subscribeStorageError(error => { setFailure(error); setHidden(false) }), [])

  if (!failure || hidden) return null

  const protectedJournal = failure.message === LOCAL_JOURNAL_PROTECTED || failure.message === LOCAL_JOURNAL_UNREADABLE
  const protectedSection = [
    [CKEY, CUPPING_PROTECTED, 'cupping'],
    [GRIND_CHECKS_KEY, GRIND_CHECKS_PROTECTED, 'grind-checks'],
    [PHOTO_GRIND_PROFILES_KEY, PHOTO_PROFILES_PROTECTED, 'photo-profiles'],
    [GRINDER_KEY, PROFILE_PROTECTED, 'grinder'],
  ].find(([key, message]) => key === failure.key && failure.message === message)
  const saveRawSection = () => {
    if (!protectedSection) return
    try {
      const raw = localStorage.getItem(protectedSection[0])
      if (raw === null) throw new Error()
      downloadText(`brewmate-recovery-${protectedSection[2]}.txt`, raw)
      setExportNotice('Скачаны исходные байты этого раздела без изменений. Это файл восстановления, не полная резервная копия.')
    } catch { setExportNotice('Не удалось прочитать исходный раздел. Данные не изменены.') }
  }
  const save = async (memoryOnly = false) => {
    try {
      const file = await withJournalRead(() => prepareFreshBackup(backup(), profile, memoryOnly))
      downloadText(file.filename, file.text)
      if (file.recovery) setShowMemoryCopy(true)
      setExportNotice(file.notice)
    } catch { setShowMemoryCopy(true); setExportNotice('Не удалось создать полную копию. Доступна отдельная неполная копия из памяти.') }
  }

  return (
    <div className="storageWarn" role="alert">
      <div>
        {protectedJournal || protectedSection || failure.message.startsWith('Данные изменились в другой вкладке.') ? failure.message : failure.operation === 'remove'
          ? 'Не удалось удалить настройку из хранилища. Удаление не подтверждено; прежнее значение может оставаться на устройстве. Проверьте доступ к хранилищу и повторите операцию.'
          : 'Не удалось сохранить данные на этом устройстве: возможно, память браузера заполнена или запись запрещена. Последние изменения могут пропасть после перезагрузки.'}
      </div>
      <div className="storageWarnBtns">
        {failure.operation !== 'remove' && (
          <button className="btn" onClick={protectedSection ? saveRawSection : () => save()}>{protectedSection ? 'Скачать исходные данные раздела' : protectedJournal ? 'Скачать защищённую копию' : 'Скачать копию данных'}</button>
        )}
        {showMemoryCopy && <button className="btn secondary" onClick={() => save(true)}>Скачать отдельную копию из памяти</button>}
        <button className="btn secondary" onClick={() => setHidden(true)}>Закрыть</button>
      </div>
      {exportNotice && <div>{exportNotice}</div>}
    </div>
  )
}
