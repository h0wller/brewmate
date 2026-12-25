import { useId, type CSSProperties } from 'react'
import { scaleSteps } from './scaleSteps'
import './cuppingPrimitives.css'

const shown = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 2 })

/**
 * One sensory scale: a native select (the picker stays the OS one) with its range drawn
 * underneath, so the value is always seen in its scale. Presentation only — the stored
 * value is whatever the option says, or null while "Не оценено".
 */
export function ScaleField({ label, prefix, hint, min, max, step = 1, value, onChange }: {
  label: string
  /** Context kept in the accessible name but out of the visible label, e.g. "Качество:" before "Вкус". */
  prefix?: string
  /** Range announced to assistive technology; the group shows it as a visible caption. */
  hint?: string
  min: number
  max: number
  step?: number
  value: number | null
  onChange: (value: number | null) => void
}) {
  const id = useId()
  const hintId = useId()
  const rated = typeof value === 'number'
  const steps = scaleSteps(min, max, step)
  // A stored value off the current grid (older sessions) must still be shown, never blanked.
  if (rated && !steps.includes(value)) steps.push(value)
  const position = rated ? Math.round(Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100)) * 100) / 100 : 0
  return (
    <div className="cp-scale" data-rated={rated} style={{ '--cp-pos': `${position}%` } as CSSProperties}>
      <label className="cp-scale-label" htmlFor={id}>
        {prefix && <span className="cp-vh">{prefix} </span>}{label}
      </label>
      <span className="cp-scale-control">
        <select id={id} value={rated ? String(value) : ''} aria-describedby={hint ? hintId : undefined}
          onChange={event => onChange(event.target.value === '' ? null : Number(event.target.value))}>
          <option value="">Не оценено</option>
          {[...steps].sort((a, b) => a - b).map(option => <option key={option} value={String(option)}>{shown(option)}</option>)}
        </select>
        <span className="cp-scale-track" aria-hidden="true">
          <span className="cp-scale-end">{shown(min)}</span>
          <span className="cp-scale-rail"><span className="cp-scale-marker" /></span>
          <span className="cp-scale-end">{shown(max)}</span>
        </span>
      </span>
      {hint && <span id={hintId} className="cp-vh">{hint}</span>}
    </div>
  )
}
