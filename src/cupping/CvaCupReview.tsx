import { useId, useState } from 'react'
import { CVA_DEFECTS, type CvaDefect, type CvaRecord } from './cva'
import './cvaCupReview.css'

type Review = Pick<CvaRecord, 'uneven' | 'defective' | 'defect' | 'reviewed'>

export function CvaCupReview({ review, onChange }: { review: Review; onChange: (patch: Partial<Review>) => void }) {
  const [selected, setSelected] = useState(0)
  const detailsId = useId()
  const hasDefects = review.defective.some(Boolean)
  const setFlag = (field: 'uneven' | 'defective', checked: boolean) => {
    onChange({ [field]: review[field].map((flag, i) => i === selected ? checked : flag), reviewed: false })
  }
  return <fieldset className="cva-cup-review" tabIndex={-1}>
    <legend>Проверка пяти чашек</legend>
    <p className="cp-scale-caption">«!» — дефект · «≠» — отличается · «−» — без отметок</p>
    <div className="cva-cup-row">
      {review.uneven.map((uneven, index) => {
        const defective = review.defective[index]
        const status = defective && uneven ? 'дефект, отличается' : defective ? 'дефект' : uneven ? 'отличается' : 'без отметок'
        return <button key={index} type="button" className={'chip cva-cup-choice'}
          aria-label={`Чашка ${index + 1}: ${status}`} aria-pressed={selected === index} aria-controls={detailsId}
          onClick={() => setSelected(index)}>
          <span aria-hidden="true">{index + 1}</span>
          <span aria-hidden="true" className="cva-cup-mark" data-mark={defective ? 'defect' : uneven ? 'uneven' : 'none'}>
            {defective ? '!' : ''}{uneven ? '≠' : ''}{!defective && !uneven ? '−' : ''}
          </span>
        </button>
      })}
    </div>
    <fieldset id={detailsId} className="cva-cup-detail">
      <legend>Чашка {selected + 1}</legend>
      <label className="cva-cup-toggle"><input type="checkbox" checked={review.uneven[selected]}
        onChange={event => setFlag('uneven', event.target.checked)} /> Неоднородная</label>
      <label className="cva-cup-toggle"><input type="checkbox" checked={review.defective[selected]}
        onChange={event => setFlag('defective', event.target.checked)} /> С дефектом</label>
    </fieldset>
    {hasDefects && <label className="cva-cup-defect">Тип дефекта для пробы
      <span className="cp-select"><select value={review.defect}
        onChange={event => onChange({ defect: event.target.value as CvaDefect | '', reviewed: false })}>
        <option value="">Не указан</option>
        {Object.entries(CVA_DEFECTS).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
      </select></span>
    </label>}
    <label className="cva-cup-toggle cva-cup-confirm"><input type="checkbox" checked={review.reviewed}
      onChange={event => onChange({ reviewed: event.target.checked })} /> Я проверил все пять чашек</label>
  </fieldset>
}
