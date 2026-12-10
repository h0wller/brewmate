import type { createProfileEditor, ProfileEditorState } from './profileEditor'
import { downloadText } from '../download'

export function ProfileEditorControls({ editor, state, onExportSource }: {
  editor: ReturnType<typeof createProfileEditor>
  state: ProfileEditorState
  onExportSource: () => void
}) {
  if (!state.draft && !state.error && !state.busy) return null
  return (
    <div className="small">
      {state.error && <div role="alert">{state.error}</div>}
      {state.busy && <div role="status">Сохранение профиля кофемолки…</div>}
      {state.draft && <>
        <div>Настройки кофемолки ещё не сохранены. До подтверждения используются прежние настройки.</div>
        <button type="button" className="btn secondary" disabled={state.busy || state.staleDraft} onClick={() => void editor.save()}>Сохранить профиль кофемолки</button>
        <button type="button" className="btn secondary" disabled={state.busy} onClick={() => {
          downloadText('brewmate-grinder-draft.json', JSON.stringify({ kind: 'brewmate-grinder-draft', version: 1, draft: state.draft }, null, 2))
        }}>Скачать черновик кофемолки</button>
        <button type="button" className="btn secondary" disabled={state.busy} onClick={() => {
          if (window.confirm('Отбросить несохранённый черновик кофемолки и прочитать сохранённый профиль?')) editor.discard()
        }}>Отбросить черновик кофемолки</button>
        <div>Черновик предназначен для просмотра и ручного восстановления, не для обычного импорта.</div>
      </>}
      {!state.draft && state.error && <>
        <button type="button" className="btn secondary" disabled={state.busy} onClick={() => editor.refresh()}>Перечитать профиль кофемолки</button>
        <button type="button" className="btn secondary" disabled={state.busy} onClick={onExportSource}>Скачать исходный профиль кофемолки</button>
      </>}
    </div>
  )
}
