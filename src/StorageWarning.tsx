import { useEffect, useState } from 'react'
import type { GrinderProfile } from './types'
import type { AppData } from './sync/merge'
import { backupFileName, makeBackup } from './backup'
import { downloadText } from './download'
import { subscribeStorageError } from './storageError'
import type { StorageErrorInfo } from './storageError'

/* Сбой записи или удаления должен получить сообщение, соответствующее реально неудачной операции. */
export function StorageWarning({ backup, profile }: { backup: () => AppData; profile: GrinderProfile }) {
  const [failure, setFailure] = useState<StorageErrorInfo | null>(null)
  const [hidden, setHidden] = useState(false)

  useEffect(() => subscribeStorageError(error => { setFailure(error); setHidden(false) }), [])

  if (!failure || hidden) return null

  const save = () => {
    const b = makeBackup(backup(), profile)
    downloadText(backupFileName(b.exportedAt), JSON.stringify(b, null, 2))
  }

  return (
    <div className="storageWarn" role="alert">
      {failure.operation === 'remove' ? (
        <div>
          Не удалось удалить настройку из хранилища. Удаление не подтверждено; прежнее значение может оставаться на устройстве.
          Проверьте доступ к хранилищу и повторите операцию.
        </div>
      ) : (
        <>
          <div>
            Не удалось сохранить данные на этом устройстве: возможно, память браузера заполнена или запись запрещена.
            Последние изменения могут пропасть после перезагрузки.
          </div>
          <div className="storageWarnBtns">
            <button className="btn" onClick={save}>Скачать копию данных</button>
          </div>
        </>
      )}
      <div className="storageWarnBtns">
        <button className="btn secondary" onClick={() => setHidden(true)}>Закрыть</button>
      </div>
    </div>
  )
}
