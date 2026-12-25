// The single CVA probe editor of this document. The store, its locking and its
// save/export rules live here, apart from the components that render them.
import { useEffect, useSyncExternalStore } from 'react'
import { uid } from '../storage'
import { downloadText } from '../download'
import { affectiveScore, blankCva, CVA_STORAGE, readCva, type CvaRecord } from './cva'

function readLocal() {
  try { return { records: readCva(localStorage.getItem(CVA_STORAGE)), failed: false } }
  catch { return { records: [] as CvaRecord[], failed: true } }
}

export type CvaMode = 'descriptive' | 'affective' | 'summary'

type EditorState = {
  stored: ReturnType<typeof readLocal>
  draft: CvaRecord | null
  loaded: CvaRecord | null
  mode: CvaMode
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
let focusOnOpen = false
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

export function useCvaEditor(): EditorState {
  return useSyncExternalStore(subscribeCvaEditor, readEditor, () => initial)
}

/** Reads saved probes once per mount; only the screen that lists probes needs it. */
export function useCvaStored() {
  useEffect(() => { updateEditor({ stored: readLocal() }) }, [])
}

/** Lets the editor take focus the next time a draft opens. Cleared by the editor. */
export const takeCvaFocus = () => {
  const pending = focusOnOpen
  focusOnOpen = false
  return pending
}

function openFresh(id: string | undefined, previous: EditorState, initialMode: CvaMode) {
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
  focusOnOpen = true
  updateEditor({
    stored: fresh, draft: record ?? blankCva(), loaded: record ?? null,
    dirty: false, mode: initialMode, status: '',
  })
}

/** Opens a blank probe or a saved one; a dirty draft asks before it is replaced. */
export function openCva(id?: string, initialMode: CvaMode = 'descriptive') {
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

export async function saveCva() {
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

export function exportSavedCva() {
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

export function updateCva(patch: Partial<CvaRecord>) {
  if (editor.saving || !editor.draft) return
  updateEditor({ draft: { ...editor.draft, ...patch }, dirty: true, status: '' })
}

/** Switches the open draft between the two assessments and their result. */
export function showCvaMode(mode: CvaMode) {
  updateEditor({ mode })
}
