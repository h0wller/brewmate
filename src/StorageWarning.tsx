import { useEffect, useState } from 'react'
import { withJournalRead } from './journalMutation'
import type { GrinderProfile } from './types'
import type { AppData } from './sync/merge'
import { prepareLocalBackupDownload } from './backup'
import { LOCAL_JOURNAL_PROTECTED, LOCAL_JOURNAL_UNREADABLE } from './storage'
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
  const save = async (memoryOnly = false) => {
    try {
      const file = await withJournalRead(() => prepareLocalBackupDownload(backup(), profile, undefined, undefined, memoryOnly))
      downloadText(file.filename, file.text)
      if (file.recovery) setShowMemoryCopy(true)
      setExportNotice(file.notice)
    } catch { setExportNotice('Не удалось скачать копию данных.') }
  }

  return (
    <div className="storageWarn" role="alert">
      <div>
        {protectedJournal ? failure.message : failure.operation === 'remove'
          ? 'Не удалось удалить настройку из хранилища. Удаление не подтверждено; прежнее значение может оставаться на устройстве. Проверьте доступ к хранилищу и повторите операцию.'
          : 'Не удалось сохранить данные на этом устройстве: возможно, память браузера заполнена или запись запрещена. Последние изменения могут пропасть после перезагрузки.'}
      </div>
      <div className="storageWarnBtns">
        {failure.operation !== 'remove' && (
          <button className="btn" onClick={() => save()}>{protectedJournal ? 'Скачать защищённую копию' : 'Скачать копию данных'}</button>
        )}
        {showMemoryCopy && <button className="btn secondary" onClick={() => save(true)}>Скачать отдельную копию из памяти</button>}
        <button className="btn secondary" onClick={() => setHidden(true)}>Закрыть</button>
      </div>
      {exportNotice && <div>{exportNotice}</div>}
    </div>
  )
}
