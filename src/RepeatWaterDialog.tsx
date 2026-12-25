import { useEffect, useId, useRef, useState } from 'react'
import { describeWater } from './water/profiles'
import { MixInstruction } from './water/MixInstruction'
import type { WaterSnapshot } from './water/profiles'
import './repeatWaterDialog.css'

export function RepeatWaterDialog({ planned, actual, target, onChoose, onDismiss }: {
  planned: WaterSnapshot; actual: WaterSnapshot; target: boolean
  onChoose: (water: WaterSnapshot) => string | undefined | Promise<string | undefined>
  onDismiss: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const [error, setError] = useState('')
  const choosing = useRef(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal()
  }, [])
  const choose = async (water: WaterSnapshot) => {
    if (!ref.current?.open || choosing.current) return
    choosing.current = true
    setBusy(true)
    setError('')
    try {
      const problem = await onChoose(water)
      if (problem) setError(problem)
      else ref.current?.close()
    } catch { setError('Не удалось сохранить рецепт. Повторите после проверки хранилища.') }
    finally { choosing.current = false; setBusy(false) }
  }
  return <dialog ref={ref} className="repeat-water-dialog" aria-labelledby={titleId} aria-busy={busy} onClose={onDismiss} onCancel={event => { if (choosing.current) event.preventDefault() }}>
    <h1 id={titleId}>Какую воду взять для повтора?</h1>
    <p>План и запись о воде чашки отличаются. Выбор изменит только плановую воду нового рецепта.</p>
    <div>
      <button type="button" className="btn secondary" disabled={busy} onClick={() => void choose(actual)}>Вода чашки: {describeWater(actual)}</button>
      <MixInstruction water={actual} label="Инструкция для воды чашки" />
    </div>
    <div>
      <button type="button" className="btn secondary" disabled={busy} onClick={() => void choose(planned)}>{target ? 'Цель пробы' : 'План'}: {describeWater(planned)}</button>
      <MixInstruction water={planned} label="Инструкция для плановой воды" />
    </div>
    <button type="button" className="btn secondary" disabled={busy} ref={node => { node?.setAttribute('autofocus', '') }} onClick={() => ref.current?.close()}>Отмена</button>
    {busy && <p role="status" className="small">Сохранение…</p>}
    {error && <p role="alert" className="small">{error}</p>}
  </dialog>
}
