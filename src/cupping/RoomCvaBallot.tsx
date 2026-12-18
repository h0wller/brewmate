import { useId, useState } from 'react'
import { CvaAssessmentFields } from './CvaAssessmentFields'
import { affectiveScore, validScale, type CvaRecord } from './cva'

type Method = 'sca-103-2024' | 'sca-104-2024'

function completedRoomCvaLots(method: Method, lots: readonly CvaRecord[]) {
  return lots.filter(lot => method === 'sca-104-2024'
    ? affectiveScore(lot) !== null
    : lot.intensity.length === 7 && lot.intensity.every(value => validScale(value, 0, 15))).length
}

/**
 * Controlled editor for the participant's private drafts. The room must supply
 * stable lot IDs and own persistence, delivery, and the server's acknowledgement.
 */
export function RoomCvaBallot({ method, lots, disabled = false, affectiveFields, onChange }: {
  method: Method
  lots: readonly CvaRecord[]
  disabled?: boolean
  affectiveFields?: { indices: readonly number[]; showReview: boolean }
  onChange: (lotId: string, patch: Partial<CvaRecord>) => void
}) {
  const [selectedId, select] = useState(lots[0]?.id)
  const panel = useId()
  const selected = lots.find(lot => lot.id === selectedId) ?? lots[0]
  if (!selected) return null
  const completed = (cards: readonly CvaRecord[]) => affectiveFields && !affectiveFields.showReview
    ? cards.filter(card => affectiveFields.indices.every(i => validScale(card.quality[i],1,9))).length
    : completedRoomCvaLots(method,cards)
  return <section aria-label="Ваши оценки">
    <h2>Ваши оценки</h2>
    <p role="status">{affectiveFields && !affectiveFields.showReview ? 'Оценено на этом этапе' : 'Заполнено лотов'}: {completed(lots)} из {lots.length}</p>
    <div role="group" aria-label="Лоты">
      {lots.map((lot, index) => <button key={lot.id} type="button"
        className={'chip' + (lot.id === selected.id ? ' on' : '')}
        aria-controls={panel} aria-pressed={lot.id === selected.id}
        onClick={() => select(lot.id)}>
        {index + 1}. {lot.name}
        {completed([lot]) === 1 ? ' · заполнен' : ''}
      </button>)}
    </div>
    <fieldset id={panel} className="cva-editor" style={{ minInlineSize: 0 }} disabled={disabled}>
      <legend>{selected.name}</legend>
      <CvaAssessmentFields key={selected.id} draft={selected} affectiveFields={affectiveFields}
        mode={method === 'sca-104-2024' ? 'affective' : 'descriptive'}
        onChange={patch => onChange(selected.id, patch)} />
    </fieldset>
  </section>
}
