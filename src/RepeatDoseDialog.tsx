import { useEffect, useId, useRef, useState } from 'react'
import type { RepeatDoseContext } from './brewlog/repeatDose'
import './repeatWaterDialog.css'

const grams = (value: number) => String(value).replace('.',',') + ' г'
export function RepeatDoseDialog({ planned, context, onChoose, onDismiss }: {
  planned: number; context: Exclude<RepeatDoseContext,{kind:'none'}>
  onChoose: (dose: number) => string | undefined | Promise<string | undefined>
  onDismiss: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const selecting = useRef(false)
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  useEffect(() => { if (ref.current && !ref.current.open) ref.current.showModal() }, [])
  const choose = async (dose:number) => {
    if (!ref.current?.open || selecting.current) return
    selecting.current = true
    setBusy(true);setError('')
    try {
      const problem = await onChoose(dose)
      if (problem) setError(problem)
      else ref.current?.close()
    } catch { setError('Не удалось подтвердить повтор. Откройте чашку заново.') }
    finally { selecting.current=false;setBusy(false) }
  }
  return <dialog ref={ref} className="repeat-water-dialog" aria-labelledby={titleId} aria-busy={busy} onClose={onDismiss} onCancel={event=>{if(selecting.current)event.preventDefault()}}>
    <h1 id={titleId}>Какую дозу взять для повтора?</h1>
    <p>{context.kind==='different'?'Фактическая доза из замера отличается от сохранённого плана.':'В замерах чашки записаны разные фактические дозы: '+context.doses.map(grams).join(', ')+'. Не выбираю одну автоматически.'} Выбор изменит только план нового рецепта. Остальные условия не подтверждены этим замером.</p>
    <p className="small">Фактическая доза — масса сухого кофе после подготовки, попавшего в заварочное устройство, а не расход из пачки.</p>
    {context.kind==='different'&&<button type="button" className="btn secondary" disabled={busy} onClick={()=>void choose(context.actual)}>Фактическая доза: {grams(context.actual)}</button>}
    <button type="button" className="btn secondary" disabled={busy} onClick={()=>void choose(planned)}>Доза по плану: {grams(planned)}</button>
    <button type="button" className="btn secondary" disabled={busy} ref={node=>{node?.setAttribute('autofocus','')}} onClick={()=>ref.current?.close()}>Отмена</button>
    {busy&&<p role="status">Сохранение…</p>}{error&&<p role="alert">{error}</p>}
  </dialog>
}
