import { useEffect, useId, useRef } from 'react'
import { CvaAssessmentFields } from './CvaAssessmentFields'
import { CvaSummary } from './CvaSummary'
import {
  exportSavedCva, saveCva, showCvaMode, takeCvaFocus, updateCva, useCvaEditor, type CvaMode,
} from './cvaEditorStore'
import './cvaWorkspace.css'

// The PWA update prompt reads the same store to wait for an unsaved probe.
export { hasPendingCvaDraft, subscribeCvaEditor } from './cvaEditorStore'

const TABS: ReadonlyArray<readonly [CvaMode, string]> = [
  ['descriptive', 'Описание · SCA-103'],
  ['affective', 'Качество · SCA-104'],
  ['summary', 'Итог'],
]

/** The open probe editor. Renders nothing until a draft is opened. */
export function CvaEditor() {
  const titleId = useId()
  const { stored, draft, loaded, mode, status, dirty, saving } = useCvaEditor()
  const editorForm = useRef<HTMLFieldSetElement>(null)
  useEffect(() => {
    if (!draft || !takeCvaFocus()) return
    editorForm.current?.focus()
  }, [draft])
  if (!draft) return null

  return <section className="cva-workspace" aria-labelledby={titleId}>
    <div className="cp-section-head">
      <h2 id={titleId}>Проба CVA</h2>
      <p className="cp-section-note">Описание чашки и впечатление о качестве записываются отдельно.</p>
    </div>
    <fieldset ref={editorForm} tabIndex={-1} disabled={saving} aria-label="Редактор пробы CVA" className="cva-editor">
      <label>Название пробы <input value={draft.name} onChange={e => updateCva({ name: e.target.value })} /></label>
      <div role="group" aria-label="Форма CVA" className="cva-modes">
        {TABS.map(([id, label]) => <button type="button" key={id}
          className={'chip cp-tab' + (mode === id ? ' on' : '')} aria-pressed={mode === id}
          onClick={() => showCvaMode(id)}>{label}</button>)}
      </div>
      {mode === 'summary' ? <CvaSummary draft={draft} />
        : <CvaAssessmentFields mode={mode} draft={draft} onChange={updateCva} />}
      <div className="cva-actions">
        <button type="button" className="btn" disabled={!draft.name.trim() || stored.failed || saving}
          onClick={() => void saveCva()}>Сохранить пробу CVA</button>
        <button type="button" className="btn secondary" disabled={!loaded || dirty || stored.failed}
          onClick={exportSavedCva}>Скачать пробу CVA (JSON)</button>
      </div>
      <p role="status">{status}</p>
      <details className="cva-storage-note">
        <summary>Хранение и экспорт</summary>
        <p className="small">Пробы CVA хранятся в этом браузере. JSON-файл содержит только сохранённую пробу. Это не резервная копия: обратного импорта и синхронизации нет.</p>
      </details>
    </fieldset>
  </section>
}
