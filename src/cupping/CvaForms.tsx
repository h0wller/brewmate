import { useEffect, useId, useRef, useSyncExternalStore, type ReactNode } from 'react'
import { uid } from '../storage'
import { downloadText } from '../download'
import { CvaAssessmentFields } from './CvaAssessmentFields'
import {
  affectiveScore, blankCva, CVA_STORAGE, readCva, type CvaRecord,
} from './cva'

function readLocal() {
  try { return { records: readCva(localStorage.getItem(CVA_STORAGE)), failed: false } }
  catch { return { records: [] as CvaRecord[], failed: true } }
}

type EditorState = {
  stored: ReturnType<typeof readLocal>
  draft: CvaRecord | null
  loaded: CvaRecord | null
  mode: 'descriptive' | 'affective'
  status: string
  dirty: boolean
  saving: boolean
}
const initial: EditorState = {
  stored: { records: [], failed: false }, draft: null, loaded: null,
  mode: 'descriptive', status: '', dirty: false, saving: false,
}
// One editor per document. Route transitions never write drafts to storage.
let editor = initial
const editorListeners = new Set<() => void>()
export const subscribeCvaEditor = (listener: () => void) => {
  editorListeners.add(listener)
  return () => { editorListeners.delete(listener) }
}
const readEditor = () => editor
export const hasPendingCvaDraft = () => editor.dirty || editor.saving
const updateEditor = (patch: Partial<EditorState>) => {
  editor = { ...editor, ...patch }
  editorListeners.forEach(listener => listener())
}

export function CvaForms({ entry }: {
  entry: (start: (mode: EditorState['mode']) => void) => ReactNode
}) {
  const titleId = useId()
  const editorForm = useRef<HTMLFieldSetElement>(null)
  const focusNewlyOpened = useRef(false)
  const { stored, draft, loaded, mode, status, dirty, saving } = useSyncExternalStore(
    subscribeCvaEditor, readEditor, () => initial,
  )
  useEffect(() => { updateEditor({ stored: readLocal() }) }, [])
  useEffect(() => {
    if (!draft || !focusNewlyOpened.current) return
    focusNewlyOpened.current = false
    editorForm.current?.focus()
  }, [draft])

  function open(id?: string, initialMode: EditorState['mode'] = 'descriptive') {
    if (editor.saving) return
    const previous = editor
    if (!previous.dirty) {
      openFresh(id, previous, initialMode)
      return
    }
    if (!window.confirm('Открыть другую пробу без сохранения изменений?')) return
    // Leave the modal task before reading: cross-tab storage updates may still be queued.
    window.setTimeout(() => {
      if (editor !== previous) return
      const locks = navigator.locks
      if (!locks || typeof locks.request !== 'function') {
        openFresh(id, previous, initialMode)
        return
      }
      void locks.request(CVA_STORAGE, () => openFresh(id, previous, initialMode)).catch(() => {
        if (editor === previous) updateEditor({ status: 'Пробу не удалось открыть. Черновик не изменён.' })
      })
    }, 0)
  }

  function openFresh(id: string | undefined, previous: EditorState, initialMode: EditorState['mode']) {
    if (editor !== previous || editor.saving) return
    const fresh = readLocal()
    const record = fresh.records.find(item => item.id === id)
    if (fresh.failed && (id !== undefined || editor.dirty)) {
      updateEditor({ stored: fresh, status: 'Пробы не удалось прочитать. Черновик не изменён.' })
      return
    }
    if (id !== undefined && !record) {
      updateEditor({ stored: fresh, status: 'Проба больше не доступна. Черновик не изменён.' })
      return
    }
    focusNewlyOpened.current = true
    updateEditor({
      stored: fresh, draft: record ?? blankCva(), loaded: record ?? null,
      dirty: false, mode: initialMode, status: '',
    })
  }

  async function save() {
    const { draft, loaded, saving } = editor
    if (!draft || !draft.name.trim() || saving) return
    const locks = navigator.locks
    if (!locks || typeof locks.request !== 'function') {
      updateEditor({ status: 'В этом браузере нет безопасного сохранения CVA. Данные не записаны.' })
      return
    }
    updateEditor({ saving: true })
    try {
      await locks.request(CVA_STORAGE, () => {
        const current = readCva(localStorage.getItem(CVA_STORAGE))
        const previous = current.find(x => x.id === draft.id)
        if (loaded && JSON.stringify(loaded) !== JSON.stringify(previous)) {
          updateEditor({ stored: { records: current, failed: false }, status: 'Проба изменилась в другой вкладке. Ваши правки не записаны.' })
          return
        }
        const record = { ...draft, id: draft.id || uid(), name: draft.name.trim() }
        const next = [record, ...current.filter(x => x.id !== record.id)]
        localStorage.setItem(CVA_STORAGE, JSON.stringify(next))
        updateEditor({
          stored: { records: next, failed: false }, draft: record, loaded: record,
          dirty: false, status: 'Проба сохранена в этом браузере.',
        })
      })
    } catch { updateEditor({ status: 'Сохранить не удалось. Введённые данные остались на экране.' }) }
    finally { updateEditor({ saving: false }) }
  }

  function exportSavedProbe() {
    const { loaded, dirty, saving } = editor
    if (!loaded || dirty || saving) return
    try {
      const current = readCva(localStorage.getItem(CVA_STORAGE)).find(x => x.id === loaded.id)
      if (!current || JSON.stringify(current) !== JSON.stringify(loaded)) {
        updateEditor({ status: 'Проба изменилась в другой вкладке. Обновите страницу перед выгрузкой.' })
        return
      }
      downloadText('brewmate-cva-probe.json', JSON.stringify({
        format: 'brewmate-cva-probe',
        version: 1,
        standards: ['SCA-103-2024', 'SCA-104-2024'],
        record: current,
        calculatedAffectiveScore: affectiveScore(current),
      }, null, 2))
      updateEditor({ status: '' })
    } catch { updateEditor({ status: 'Не удалось подготовить файл CVA. Данные не изменены.' }) }
  }

  function update(patch: Partial<CvaRecord>) {
    if (editor.saving || !editor.draft) return
    updateEditor({ draft: { ...editor.draft, ...patch }, dirty: true, status: '' })
  }

  return <>
    {entry(mode => open(undefined, mode))}
    <section aria-labelledby={titleId} className="bmux-lab-group">
      <h2 id={titleId}>Каппинг CVA</h2>
      <p className="small">Описание чашки и впечатление о качестве записываются отдельно.
        {' '}<a href="https://sca.coffee/value-assessment/">Методика SCA</a></p>
      {stored.failed && <p role="alert">Сохранённые пробы CVA не удалось прочитать. Они не будут перезаписаны.</p>}
      {stored.records.length > 0 && (
        <ul aria-label="Сохранённые пробы CVA">
          {stored.records.map(record => (
            <li key={record.id}><button type="button" className="chip" onClick={() => open(record.id)}>
              {record.name}
            </button></li>
          ))}
        </ul>
      )}
      {draft && <fieldset ref={editorForm} tabIndex={-1} disabled={saving} aria-label="Редактор пробы CVA" className="cva-editor" style={{ minInlineSize: 0, border: 0, padding: 0, margin: 0 }}>
        <label>Название пробы <input value={draft.name} onChange={e => update({ name: e.target.value })} /></label>
        <div role="group" aria-label="Форма CVA" className="cva-modes">
          <button type="button" className={'chip' + (mode === 'descriptive' ? ' on' : '')} aria-pressed={mode === 'descriptive'} onClick={() => updateEditor({ mode: 'descriptive' })}>Описание · SCA-103</button>
          <button type="button" className={'chip' + (mode === 'affective' ? ' on' : '')} aria-pressed={mode === 'affective'} onClick={() => updateEditor({ mode: 'affective' })}>Качество · SCA-104</button>
        </div>
        <CvaAssessmentFields mode={mode} draft={draft} onChange={update} />
        <button type="button" className="btn" disabled={!draft.name.trim() || stored.failed || saving} onClick={() => void save()}>Сохранить пробу CVA</button>
        <button type="button" className="btn" disabled={!loaded || dirty || stored.failed} onClick={exportSavedProbe}>Скачать пробу CVA (JSON)</button>
        <p role="status">{status}</p>
        <p className="small">Пробы CVA хранятся в этом браузере. JSON-файл содержит только сохранённую пробу. Это не резервная копия: обратного импорта и синхронизации нет.</p>
      </fieldset>}
    </section>
  </>
}
