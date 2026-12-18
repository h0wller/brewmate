import { useEffect, useId, useSyncExternalStore } from 'react'
import { uid } from '../storage'
import { downloadText } from '../download'
import './cvaDescriptors.css'
import {
  affectiveScore, blankCva, CVA_DEFECTS, CVA_SECTIONS, CVA_STORAGE, readCva,
  type CvaDefect, type CvaRecord,
} from './cva'

// Labels remain the stored values. Examples illustrate a sensation, not a score.
const aroma = [
  ['Цветочный', 'Жасмин, роза', 'floral'],
  ['Фруктовый', 'Яблоко, персик', 'fruit'],
  ['Ягоды', 'Смородина, малина', 'berry'],
  ['Сухофрукты', 'Изюм, чернослив', 'roast'],
  ['Цитрусы', 'Лимонная цедра, апельсин', 'citrus'],
  ['Кислый', 'Уксусный, кисломолочный запах', 'citrus'],
  ['Ферментированный', 'Сидр, вино', 'berry'],
  ['Растительный', 'Свежая трава, зелёный горошек', 'green'],
  ['Химический', 'Растворитель, аптечный запах', 'neutral'],
  ['Землистый', 'Влажная земля', 'roast'],
  ['Древесный', 'Сухая древесина', 'roast'],
  ['Жареный', 'Поджаренная хлебная корка', 'roast'],
  ['Злаки', 'Овсяные хлопья, солод', 'roast'],
  ['Горелый', 'Дым, зола', 'neutral'],
  ['Табак', 'Сухой табачный лист', 'roast'],
  ['Орехи', 'Фундук, миндаль', 'roast'],
  ['Какао', 'Какао-порошок, тёмный шоколад', 'roast'],
  ['Пряности', 'Корица, гвоздика', 'roast'],
  ['Ваниль', 'Стручок ванили', 'fruit'],
  ['Коричневый сахар', 'Тростниковый сахар, патока', 'roast'],
] as const
const groups = [
  { title: 'Аромат сухой и заваренной пробы', max: 5, options: aroma },
  { title: 'Вкус и послевкусие: ароматические оттенки', max: 5, options: aroma },
  { title: 'Основные вкусы', max: 2, options: [
    ['Солёный', 'Как щепотка соли', 'neutral'],
    ['Кислый', 'Кислинка, как у лимонного сока', 'citrus'],
    ['Сладкий', 'Сладость, как у сахарного сиропа', 'fruit'],
    ['Горький', 'Как у несладкого какао', 'roast'],
    ['Умами', 'Как у несолёного бульона', 'green'],
  ] },
  { title: 'Тактильность', max: 2, options: [
    ['Шероховатая', 'На языке ощущается шершавость', 'roast'],
    ['Маслянистая', 'Обволакивает, как капля масла', 'fruit'],
    ['Гладкая', 'Ровная, шелковистая', 'floral'],
    ['Вяжущая', 'Сушит рот, как крепкий чай', 'green'],
    ['Металлическая', 'Напоминает ощущение металла во рту', 'neutral'],
  ] },
] as const
// SCA-103 §6.3: both flavor lists share one panel; preserve all stored indices.
const descriptivePanels = [
  { title: groups[0].title, sections: [0, 1], tagGroups: [0] },
  { title: 'Вкус и послевкусие', sections: [2, 3], tagGroups: [1, 2] },
  { title: 'Кислотность', sections: [4], tagGroups: [] },
  { title: 'Сладость', sections: [5], tagGroups: [] },
  { title: groups[3].title, sections: [6], tagGroups: [3] },
] as const
const groupLegends = ['Ароматические дескрипторы', 'Ароматические дескрипторы', 'Основные вкусы', 'Дескрипторы текстуры'] as const
const replaceAt = <T,>(values: T[], i: number, value: T) => values.map((v, j) => i === j ? value : v)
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

export function CvaForms() {
  const titleId = useId()
  const { stored, draft, loaded, mode, status, dirty, saving } = useSyncExternalStore(
    subscribeCvaEditor, readEditor, () => initial,
  )
  useEffect(() => { updateEditor({ stored: readLocal() }) }, [])

  function open(id?: string) {
    if (editor.saving) return
    const previous = editor
    if (!previous.dirty) {
      openFresh(id, previous)
      return
    }
    if (!window.confirm('Открыть другую пробу без сохранения изменений?')) return
    // Leave the modal task before reading: cross-tab storage updates may still be queued.
    window.setTimeout(() => {
      if (editor !== previous) return
      const locks = navigator.locks
      if (!locks || typeof locks.request !== 'function') {
        openFresh(id, previous)
        return
      }
      void locks.request(CVA_STORAGE, () => openFresh(id, previous)).catch(() => {
        if (editor === previous) updateEditor({ status: 'Пробу не удалось открыть. Черновик не изменён.' })
      })
    }, 0)
  }

  function openFresh(id: string | undefined, previous: EditorState) {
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
    updateEditor({
      stored: fresh, draft: record ?? blankCva(), loaded: record ?? null,
      dirty: false, mode: 'descriptive', status: '',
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

  const score = draft ? affectiveScore(draft) : null

  return (
    <section aria-labelledby={titleId} className="bmux-lab-group">
      <h2 id={titleId}>Каппинг CVA</h2>
      <p className="small">Описание чашки и впечатление о качестве записываются отдельно.
        {' '}<a href="https://sca.coffee/value-assessment/">Методика SCA</a></p>
      <button type="button" className="btn" onClick={() => open()}>Новая проба CVA</button>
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
      {draft && <fieldset disabled={saving} aria-label="Редактор пробы CVA" className="cva-editor" style={{ minInlineSize: 0, border: 0, padding: 0, margin: 0 }}>
        <label>Название пробы <input value={draft.name} onChange={e => update({ name: e.target.value })} /></label>
        <div role="group" aria-label="Форма CVA" className="cva-modes">
          <button type="button" className={'chip' + (mode === 'descriptive' ? ' on' : '')} aria-pressed={mode === 'descriptive'} onClick={() => updateEditor({ mode: 'descriptive' })}>Описание · SCA-103</button>
          <button type="button" className={'chip' + (mode === 'affective' ? ' on' : '')} aria-pressed={mode === 'affective'} onClick={() => updateEditor({ mode: 'affective' })}>Качество · SCA-104</button>
        </div>
        {mode === 'descriptive' ? <div className="cva-descriptive">
          <h3>Описание чашки</h3>
          <p className="small">Интенсивность: от 0 до 15. Ноль означает, что признак не ощущается.</p>
          <label>Степень обжарки <input value={draft.roast} onChange={e => update({ roast: e.target.value })} /></label>
          <p className="small">Отмечайте категории там, где они есть. Кислотность и сладость опишите своими словами.</p>
          {descriptivePanels.map(panel => <details className="cva-descriptor-group" key={panel.title}>
            <summary>
              <span>{panel.title}{panel.tagGroups.length > 0 && <span className="cva-tag-counts">
                  {panel.tagGroups.map(i => ' · ' + draft.tags[i].length + '/' + groups[i].max).join('')}
                </span>}</span>
              {panel.sections.map(index => draft.intensity[index] === null ? null : (
                <span key={index} className="cva-intensity-summary">
                  {panel.sections.length === 1 ? 'Интенсивность' : CVA_SECTIONS[index]} {draft.intensity[index]} из 15
                </span>
              ))}
            </summary>
            <div className="cva-intensity-fields">
              {panel.sections.map(index => <Scale key={index} label={'Интенсивность: ' + CVA_SECTIONS[index]}
                min={0} max={15} value={draft.intensity[index]}
                onChange={v => update({ intensity: replaceAt(draft.intensity, index, v) })} />)}
            </div>
            {panel.tagGroups.length > 0 ? <details className="cva-specific-notes">
              <summary>Уточнения своими словами (необязательно){panel.sections.some(index => draft.descriptors[index].trim()) ? ' · есть записи' : ''}</summary>
              <p className="small">Запишите конкретные ассоциации, если нужно дополнить выбранные категории.</p>
              {panel.sections.map(index => <label key={index}>Дескрипторы: {CVA_SECTIONS[index]} <input
                value={draft.descriptors[index]}
                onChange={e => update({ descriptors: replaceAt(draft.descriptors, index, e.target.value) })} /></label>)}
            </details> : <div className="cva-intensity-fields">
              {panel.sections.map(index => <label key={index}>Дескрипторы: {CVA_SECTIONS[index]} <input
                value={draft.descriptors[index]}
                onChange={e => update({ descriptors: replaceAt(draft.descriptors, index, e.target.value) })} /></label>)}
            </div>}
            {panel.tagGroups.map(i => {
              const group = groups[i]
              return <fieldset className="cva-descriptor-fieldset" key={i}>
              <legend>{groupLegends[i]}</legend>
              <p className="cva-descriptor-progress" aria-live="polite">
                {draft.tags[i].length >= group.max
                  ? `Выбрано ${draft.tags[i].length} из ${group.max}. Чтобы отметить другое, снимите одну отметку.`
                  : `Выбрано ${draft.tags[i].length} из ${group.max}.`}
              </p>
              <div className="cva-descriptor-grid">
                {group.options.map(([option, example, tone], j) => {
                  const checked = draft.tags[i].includes(option)
                  const id = `${titleId}-descriptor-${i}-${j}`
                  return <label className="cva-descriptor-choice" data-tone={tone}
                    data-checked={checked} data-wide={option.length > 10} key={option}>
                    <input type="checkbox" checked={checked}
                      aria-labelledby={id} aria-describedby={id + '-example'}
                      disabled={!checked && draft.tags[i].length >= group.max}
                      onChange={() => update({ tags: replaceAt(draft.tags, i, checked
                        ? draft.tags[i].filter(x => x !== option) : [...draft.tags[i], option]) })} />
                    <span className="cva-descriptor-copy">
                      <strong id={id}>{option}</strong>
                      <span className="cva-descriptor-example" id={id + '-example'}>{example}</span>
                    </span>
                  </label>
                })}
              </div>
            </fieldset>
            })}
          </details>)}
          <label>Заметки к описанию <textarea value={draft.descriptiveNotes} onChange={e => update({ descriptiveNotes: e.target.value })} /></label>
        </div> : <div>
          <h3>Впечатление о качестве</h3>
          <p className="small">Оценка от 1 до 9. Укажите финальные оценки пробы.</p>
          {[...CVA_SECTIONS, 'Общее впечатление'].map((section, i) => <div key={section}>
            <Scale label={'Качество: ' + section} min={1} max={9} value={draft.quality[i]}
              onChange={v => update({ quality: replaceAt(draft.quality, i, v) })} />
          </div>)}
          <fieldset style={{ minInlineSize: 0 }}>
            <legend>Проверка пяти чашек</legend>
            {draft.uneven.map((flag, i) => <fieldset style={{ minInlineSize: 0 }} key={i}>
              <legend>Чашка {i + 1}</legend>
              <label><input type="checkbox" checked={flag}
                onChange={e => update({ uneven: replaceAt(draft.uneven, i, e.target.checked), reviewed: false })} /> Неоднородная</label>{' '}
              <label><input type="checkbox" checked={draft.defective[i]}
                onChange={e => update({ defective: replaceAt(draft.defective, i, e.target.checked), reviewed: false })} /> С дефектом</label>
            </fieldset>)}
            {draft.defective.some(Boolean) && <label>Тип дефекта <select value={draft.defect}
              onChange={e => update({ defect: e.target.value as CvaDefect | '', reviewed: false })}>
              <option value="">Не указан</option>
              {Object.entries(CVA_DEFECTS).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
            </select></label>}
            <label><input type="checkbox" checked={draft.reviewed}
              onChange={e => update({ reviewed: e.target.checked })} /> Я проверил все пять чашек</label>
          </fieldset>
          <label>Заметки к качеству <textarea value={draft.affectiveNotes} onChange={e => update({ affectiveNotes: e.target.value })} /></label>
          <p aria-live="polite">{score === null
            ? 'Итог пока не рассчитан. Заполните все оценки и отметьте проверку чашек. При дефекте укажите его тип и неоднородность, кроме одинакового дефекта всех чашек.'
            : 'Итог SCA-104: ' + score.toLocaleString('ru-RU')}</p>
        </div>}
        <button type="button" className="btn" disabled={!draft.name.trim() || stored.failed || saving} onClick={() => void save()}>Сохранить пробу CVA</button>
        <button type="button" className="btn" disabled={!loaded || dirty || stored.failed} onClick={exportSavedProbe}>Скачать пробу CVA (JSON)</button>
        <p role="status">{status}</p>
        <p className="small">Пробы CVA хранятся в этом браузере. JSON-файл содержит только сохранённую пробу. Это не резервная копия: обратного импорта и синхронизации нет.</p>
      </fieldset>}
    </section>
  )
}

function Scale({ label, min, max, value, onChange }: {
  label: string; min: number; max: number; value: number | null; onChange: (value: number | null) => void
}) {
  return <label>{label} <select value={value ?? ''} onChange={e => onChange(e.target.value === '' ? null : Number(e.target.value))}>
    <option value="">Не оценено</option>
    {Array.from({ length: max - min + 1 }, (_, i) => i + min).map(n => <option key={n}>{n}</option>)}
  </select></label>
}
