import { useId, type Ref } from 'react'

export function BeanElevationField({ value, onChange, onBlur, inputRef, invalid = false, locale = 'ru', describedBy }: {
  value: string
  onChange: (value: string) => void
  onBlur?: () => void
  inputRef?: Ref<HTMLInputElement>
  invalid?: boolean
  locale?: 'ru' | 'en'
  describedBy?: string
}) {
  const id = useId()
  const english = locale === 'en'
  return <div className="bean-elevation-field">
    <label htmlFor={id}>{english ? 'Elevation, m above sea level' : 'Высота, м над уровнем моря'}</label>
    <input id={id} ref={inputRef} value={value} onChange={e => onChange(e.target.value)} onBlur={onBlur}
      maxLength={14} placeholder={english ? '1800 or 1700–1900' : '1800 или 1700–1900'}
      aria-invalid={invalid || undefined} aria-describedby={[describedBy, invalid ? id + '-error' : undefined].filter(Boolean).join(' ') || undefined} />
    {invalid && <p className="small" role="alert" id={id + '-error'}>{english ? 'Enter a value or range from 0 to 5000 m: 1800 or 1700–1900.' : 'Укажи число или диапазон от 0 до 5000 м: 1800 или 1700–1900.'}</p>}
  </div>
}
