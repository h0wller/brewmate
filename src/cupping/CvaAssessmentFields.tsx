import { useId } from 'react'
import './cvaDescriptors.css'
import { CvaCupReview } from './CvaCupReview'
import { affectiveScore, CVA_SECTIONS, type CvaRecord } from './cva'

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
export function CvaAssessmentFields({ mode, draft, onChange: update, affectiveFields }: {
  mode: 'descriptive' | 'affective'
  draft: CvaRecord
  onChange: (patch: Partial<CvaRecord>) => void
  affectiveFields?: { indices: readonly number[]; showReview: boolean }
}) {
  const titleId = useId()
  const score = mode === 'affective' ? affectiveScore(draft) : null

  return mode === 'descriptive' ? <div className="cva-descriptive">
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
    {!affectiveFields && <h3>Впечатление о качестве</h3>}
    <p className="small">{affectiveFields ? 'Оценка от 1 до 9.' : 'Оценка от 1 до 9. Укажите финальные оценки пробы.'}</p>
    {[...CVA_SECTIONS, 'Общее впечатление'].map((section, i) => (!affectiveFields || affectiveFields.indices.includes(i)) && <div key={section}>
      <Scale label={'Качество: ' + section} min={1} max={9} value={draft.quality[i]}
        onChange={v => update({ quality: replaceAt(draft.quality, i, v) })} />
    </div>)}
    {(!affectiveFields || affectiveFields.showReview) && <>
    <CvaCupReview key={draft.id} review={draft} onChange={update} />
    <label>Заметки к качеству <textarea value={draft.affectiveNotes} onChange={e => update({ affectiveNotes: e.target.value })} /></label>
    <p aria-live="polite">{score === null
      ? 'Итог пока не рассчитан. Заполните все оценки и отметьте проверку чашек. При дефекте укажите его тип и неоднородность, кроме одинакового дефекта всех чашек.'
      : 'Итог SCA-104: ' + score.toLocaleString('ru-RU')}</p>
    </>}
  </div>
}

function Scale({ label, min, max, value, onChange }: {
  label: string; min: number; max: number; value: number | null; onChange: (value: number | null) => void
}) {
  return <label>{label} <select value={value ?? ''} onChange={e => onChange(e.target.value === '' ? null : Number(e.target.value))}>
    <option value="">Не оценено</option>
    {Array.from({ length: max - min + 1 }, (_, i) => i + min).map(n => <option key={n}>{n}</option>)}
  </select></label>
}
