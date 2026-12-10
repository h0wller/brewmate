import { useId } from 'react'
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, Ref } from 'react'
import './tokens.css'
import './primitives.css'

export function Button({
  primary = false, type = 'button', ...props
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className'> & { primary?: boolean }) {
  return <button {...props} type={type} className={primary ? 'bmux-button bmux-primary' : 'bmux-button'} />
}

export function TextField({
  label, hint, error, inputRef, ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'id' | 'aria-invalid' | 'aria-describedby' | 'className'> & {
  label: string
  hint?: string
  error?: string
  inputRef?: Ref<HTMLInputElement>
}) {
  const id = useId()
  const describedBy = [hint && id + '-hint', error && id + '-error'].filter(Boolean).join(' ')
  return (
    <div className="bmux-field">
      <label htmlFor={id}>{label}</label>
      <input {...props} id={id} ref={inputRef} aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined} />
      {hint && <p id={id + '-hint'} className="bmux-muted">{hint}</p>}
      {error && <p id={id + '-error'} className="bmux-field-error" role="alert">{error}</p>}
    </div>
  )
}

export function Surface({ title, children }: { title: string; children: ReactNode }) {
  const titleId = useId()
  return <section className="bmux-surface" aria-labelledby={titleId}><h2 id={titleId}>{title}</h2>{children}</section>
}

export function State({ label, children }: { label: string; children: ReactNode }) {
  return <div className="bmux-state" data-ui-status><strong>{label}</strong><p>{children}</p></div>
}

export function CompanionMark() {
  return (
    <svg className="bmux-mark" aria-hidden="true" focusable="false" viewBox="0 0 32 32"
      fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d="M16 3C12 9 6 13 6 20a10 10 0 0 0 20 0c0-7-6-11-10-17Z" />
      <path d="M12 25c-3-3-2-8 2-11s7-2 7 2c0 3-2 4-4 5s-3 3-2 5" />
    </svg>
  )
}
