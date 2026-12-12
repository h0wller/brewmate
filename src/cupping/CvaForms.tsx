import { useId, useState } from 'react'
import { uid } from '../storage'
import { downloadText } from '../download'
import {
  affectiveScore, blankCva, CVA_DEFECTS, CVA_SECTIONS, CVA_STORAGE, readCva,
  type CvaDefect, type CvaRecord,
} from './cva'

const aroma = [
  'Цветочный', 'Фруктовый', 'Ягоды', 'Сухофрукты', 'Цитрусы', 'Кислый', 'Ферментированный',
  'Растительный', 'Химический', 'Землистый', 'Древесный', 'Жареный', 'Злаки', 'Горелый',
  'Табак', 'Орехи', 'Какао', 'Пряности', 'Ваниль', 'Коричневый сахар',
]
const groups = [
  { title: 'Аромат сухой и заваренной пробы', max: 5, options: aroma },
  { title: 'Вкус и послевкусие: ароматические оттенки', max: 5, options: aroma },
  { title: 'Основные вкусы', max: 2, options: ['Солёный', 'Кислый', 'Сладкий', 'Горький', 'Умами'] },
  { title: 'Текстура', max: 2, options: ['Шероховатая', 'Маслянистая', 'Гладкая', 'Вяжущая', 'Металлическая'] },
]
const replaceAt = <T,>(values: T[], i: number, value: T) => values.map((v, j) => i === j ? value : v)
function readLocal() {
  try { return { records: readCva(localStorage.getItem(CVA_STORAGE)), failed: false } }
  catch { return { records: [] as CvaRecord[], failed: true } }
}

export function CvaForms() {
  const titleId = useId()
  const [stored, setStored] = useState(readLocal)
  const [draft, setDraft] = useState<CvaRecord | null>(null)
  const [mode, setMode] = useState<'descriptive' | 'affective'>('descriptive')
  const [status, setStatus] = useState('')
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [loaded, setLoaded] = useState<CvaRecord | null>(null)

  function open(record?: CvaRecord) {
    if (saving) return
    if (dirty && !window.confirm('Открыть другую пробу без сохранения изменений?')) return
    setDraft(record ?? blankCva())
    setLoaded(record ?? null)
    setDirty(false)
    setMode('descriptive')
    setStatus('')
  }

  async function save() {
    if (!draft || !draft.name.trim() || saving) return
    const locks = navigator.locks
    if (!locks || typeof locks.request !== 'function') {
      setStatus('В этом браузере нет безопасного сохранения CVA. Данные не записаны.')
      return
    }
    setSaving(true)
    try {
      await locks.request(CVA_STORAGE, () => {
        const current = readCva(localStorage.getItem(CVA_STORAGE))
        const previous = current.find(x => x.id === draft.id)
        if (loaded && JSON.stringify(loaded) !== JSON.stringify(previous)) {
          setStatus('Проба изменилась в другой вкладке. Ваши правки не записаны.')
          return
        }
        const record = { ...draft, id: draft.id || uid(), name: draft.name.trim() }
        const next = [record, ...current.filter(x => x.id !== record.id)]
        localStorage.setItem(CVA_STORAGE, JSON.stringify(next))
        setStored({ records: next, failed: false })
        setDraft(record)
        setLoaded(record)
        setDirty(false)
        setStatus('Проба сохранена в этом браузере.')
      })
    } catch { setStatus('Сохранить не удалось. Введённые данные остались на экране.') }
    finally { setSaving(false) }
  }

  function exportSavedProbe() {
    if (!loaded || dirty || saving) return
    try {
      const current = readCva(localStorage.getItem(CVA_STORAGE)).find(x => x.id === loaded.id)
      if (!current || JSON.stringify(current) !== JSON.stringify(loaded)) {
        setStatus('Проба изменилась в другой вкладке. Обновите страницу перед выгрузкой.')
        return
      }
      downloadText('brewmate-cva-probe.json', JSON.stringify({
        format: 'brewmate-cva-probe',
        version: 1,
        standards: ['SCA-103-2024', 'SCA-104-2024'],
        record: current,
        calculatedAffectiveScore: affectiveScore(current),
      }, null, 2))
      setStatus('')
    } catch { setStatus('Не удалось подготовить файл CVA. Данные не изменены.') }
  }

  function update(patch: Partial<CvaRecord>) {
    if (saving) return
    setDraft(current => current ? { ...current, ...patch } : current)
    setDirty(true)
    setStatus('')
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
            <li key={record.id}><button type="button" className="chip" onClick={() => open(record)}>
              {record.name}
            </button></li>
          ))}
        </ul>
      )}
      {draft && <fieldset disabled={saving} aria-label="Редактор пробы CVA" style={{ minInlineSize: 0, border: 0, padding: 0, margin: 0 }}>
        <label>Название пробы <input value={draft.name} onChange={e => update({ name: e.target.value })} /></label>
        <div role="group" aria-label="Форма CVA" style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <button type="button" className="chip" aria-pressed={mode === 'descriptive'} onClick={() => setMode('descriptive')}>Описание · SCA-103</button>
          <button type="button" className="chip" aria-pressed={mode === 'affective'} onClick={() => setMode('affective')}>Качество · SCA-104</button>
        </div>
        {mode === 'descriptive' ? <div>
          <h3>Описание чашки</h3>
          <p className="small">Интенсивность: от 0 до 15. Ноль означает, что признак не ощущается.</p>
          <label>Степень обжарки <input value={draft.roast} onChange={e => update({ roast: e.target.value })} /></label>
          {CVA_SECTIONS.map((section, i) => <details key={section}>
            <summary>{section}{draft.intensity[i] !== null ? ' · ' + draft.intensity[i] : ''}</summary>
            <Scale label={'Интенсивность: ' + section} min={0} max={15} value={draft.intensity[i]}
              onChange={v => update({ intensity: replaceAt(draft.intensity, i, v) })} />
            <label>Дескрипторы: {section} <input value={draft.descriptors[i]}
              onChange={e => update({ descriptors: replaceAt(draft.descriptors, i, e.target.value) })} /></label>
          </details>)}
          {groups.map((group, i) => <details key={group.title}>
            <summary>{group.title} · {draft.tags[i].length}/{group.max}</summary>
            <fieldset style={{ minInlineSize: 0 }}>
              <legend>Отметьте до {group.max}</legend>
              {group.options.map(option => {
                const checked = draft.tags[i].includes(option)
                return <div key={option}><label><input type="checkbox" checked={checked}
                  disabled={!checked && draft.tags[i].length >= group.max}
                  onChange={() => update({ tags: replaceAt(draft.tags, i, checked
                    ? draft.tags[i].filter(x => x !== option) : [...draft.tags[i], option]) })} /> {option}</label></div>
              })}
            </fieldset>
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
