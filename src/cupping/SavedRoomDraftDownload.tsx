import { useState } from 'react'
import { downloadText } from '../download'
import { readSavedRoomDraft } from './roomDraftRecovery'

export function SavedRoomDraftDownload({id,lots}:{id:string;lots?:readonly string[]}) {
  const [notice,setNotice] = useState('')
  return <>
    <button type="button" className="btn secondary" onClick={() => {
      const current = readSavedRoomDraft(id,lots)
      if (!current) { setNotice('Не удалось прочитать сохранённый черновик. Исходные данные не изменены.'); return }
      downloadText('brewmate-cupping-my-draft.json',current.raw)
      setNotice('')
    }}>Скачать сохранённый черновик</button>
    {notice && <p role="status">{notice}</p>}
  </>
}
