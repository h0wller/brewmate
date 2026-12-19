import { useId, type Ref } from 'react'

export function BeanElevationField({ value, onChange, onBlur, inputRef, invalid = false }: {
  value: string
  onChange: (value: string) => void
  onBlur?: () => void
  inputRef?: Ref<HTMLInputElement>
  invalid?: boolean
}) {
  const id = useId()
  return <div className="bean-elevation-field">
    <label htmlFor={id}>Высота, м над уровнем моря</label>
    <input id={id} ref={inputRef} value={value} onChange={e => onChange(e.target.value)} onBlur={onBlur}
      maxLength={14} placeholder="1800 или 1700–1900"
      aria-invalid={invalid || undefined} aria-describedby={invalid ? id + '-error' : undefined} />
    {invalid && <p className="small" role="alert" id={id + '-error'}>Укажи число или диапазон от 0 до 5000 м: 1800 или 1700–1900.</p>}
  </div>
}
