import { useId, useState } from 'react'
import { readProcessLabelText } from './processLabel'

/** Editor for the user-confirmed text only. Invalid edits never replace saved data. */
export function ProcessLabelTextField({ value, onChange, onBegin }: {
  value?: string
  onChange:(value:string|undefined)=>void
  onBegin:()=>void
}) {
  const id = useId()
  const [draft,setDraft] = useState(value ?? '')
  const valid = draft === '' || readProcessLabelText(draft) !== undefined
  return <div className="row">
    <label htmlFor={id}>Обработка — надпись на пачке</label>
    <textarea id={id} rows={1} value={draft} aria-invalid={!valid || undefined} aria-describedby={!valid ? id+'-error' : undefined}
      onChange={event=>{onBegin();setDraft(event.currentTarget.value)}}
      onBlur={()=>{if(valid && draft !== (value ?? ''))onChange(draft || undefined)}} />
    {!valid && <p id={id+'-error'} role="alert" className="small">Введи одну строку без управляющих символов (до 140 символов).</p>}
  </div>
}
