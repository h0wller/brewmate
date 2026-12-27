import { useId } from 'react'
import './roomStage.css'
import { CVA_DESCRIPTOR_GROUPS } from './cvaDescriptors'
import { CvaAssessmentFields } from './CvaAssessmentFields'
import { affectiveScore, validScale, type CvaRecord } from './cva'

export type RoomCvaDraft = CvaRecord & {tagGroupsReviewed?: boolean[]}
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
export function RoomCvaBallot({ method, lots, disabled = false, affectiveFields, descriptiveIndices, descriptiveFinal, selectedId, onSelect, onChange }: {
  method: Method
  lots: readonly RoomCvaDraft[]
  disabled?: boolean
  affectiveFields?: { indices: readonly number[]; showReview: boolean }
  descriptiveIndices?: readonly number[]
  descriptiveFinal?: boolean
  selectedId?: string
  onSelect: (lotId: string) => void
  onChange: (lotId: string, patch: Partial<RoomCvaDraft>) => void
}) {
  const panel = useId()
  const selected = lots.find(lot => lot.id === selectedId) ?? lots[0]
  if (!selected) return null
  const reviewed = selected.tagGroupsReviewed ?? CVA_DESCRIPTOR_GROUPS.map(() => false)
  const stageOnly = affectiveFields && !affectiveFields.showReview
  const descriptiveStageOnly = descriptiveFinal ? undefined : descriptiveIndices
  const completed = (cards:readonly CvaRecord[]) => stageOnly
    ? cards.filter(card => affectiveFields.indices.every(i => validScale(card.quality[i],1,9))).length
    : descriptiveStageOnly
      ? cards.filter(card => descriptiveStageOnly.every(i => validScale(card.intensity[i],0,15))).length
      : completedRoomCvaLots(method,cards)
  const relevantGroups = descriptiveIndices ? [
    descriptiveIndices.some(i => i === 0 || i === 1), descriptiveIndices.includes(2),
    descriptiveIndices.includes(2), descriptiveIndices.includes(6),
  ] : [true,true,true,true]
  return <section className="room-ballot" aria-label="Ваши оценки">
    <h2>Ваши оценки</h2>
    <p role="status">{stageOnly || descriptiveStageOnly ? 'Лоты с заполненными полями' : 'Заполнено лотов'}: {completed(lots)} из {lots.length}</p>
    {lots.length > 1 && <div className="room-lot-picker" role="group" aria-label="Лоты">
      {lots.map((lot, index) => <button key={lot.id} type="button"
        className={'chip' + (lot.id === selected.id ? ' on' : '')}
        aria-controls={panel} aria-pressed={lot.id === selected.id}
        onClick={() => onSelect(lot.id)}>
        {index + 1}. {lot.name}
        {completed([lot]) === 1 ? ' · заполнен' : ''}
      </button>)}
    </div>}
    <fieldset id={panel} className="cva-editor" style={{ minInlineSize: 0 }} disabled={disabled}>
      <legend>{selected.name}</legend>
      <CvaAssessmentFields key={selected.id} draft={selected} affectiveFields={affectiveFields} descriptiveIndices={descriptiveIndices}
        mode={method === 'sca-104-2024' ? 'affective' : 'descriptive'}
        onChange={patch => onChange(selected.id, patch.tags ? {
          ...patch, tagGroupsReviewed:patch.tags.map((tags,index) => tags.length > 0 || reviewed[index]),
        } : patch)} />
      {method === 'sca-103-2024' && <fieldset className="room-cva-reviewed">
        <legend>Какие группы вы проверили</legend>
        <p className="small">Отметьте проверенные группы, даже без дескрипторов. Непроверенные не учитываются. Текстовые заметки остаются на этом устройстве.</p>
        {CVA_DESCRIPTOR_GROUPS.map(({title},i) => relevantGroups[i] && <label key={title} className="cva-cup-toggle">
          <input type="checkbox" checked={reviewed[i]} disabled={selected.tags[i].length > 0}
            onChange={event => onChange(selected.id,{tagGroupsReviewed:reviewed.map((value,index) => index === i ? event.target.checked : value)})} /> {title}
        </label>)}
      </fieldset>}
    </fieldset>
  </section>
}
