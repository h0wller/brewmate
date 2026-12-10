import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Button, CompanionMark, State, Surface, TextField } from '../foundation/primitives'

const themes = [
  ['system', 'Системная'],
  ['light', 'Светлая'],
  ['dark', 'Тёмная'],
] as const
const densities = [
  ['comfortable', 'Повседневная'],
  ['compact', 'Профессиональная'],
] as const

function Options<T extends string>({ name, label, options, current, onChange }: {
  name: string
  label: string
  options: ReadonlyArray<readonly [T, string]>
  current: T
  onChange: (value: T) => void
}) {
  return (
    <fieldset className="bmux-options">
      <legend>{label}</legend>
      <div className="bmux-options-list">
        {options.map(([value, text]) => (
          <label key={value} className="bmux-option">
            <input type="radio" name={name} value={value}
              checked={value === current} onChange={() => onChange(value)} />
            <span>{text}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}

export function Gallery() {
  const [theme, setTheme] = useState<(typeof themes)[number][0]>('system')
  const [density, setDensity] = useState<(typeof densities)[number][0]>('comfortable')
  const [title, setTitle] = useState('')
  const [result, setResult] = useState<'idle' | 'invalid' | 'valid'>('idle')
  const field = useRef<HTMLInputElement>(null)

  function validate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!title.trim()) {
      setResult('invalid')
      field.current?.focus()
      return
    }
    setResult('valid')
  }

  return (
    <main data-bmux data-theme={theme} data-density={density} className="bmux-gallery">
      <div className="bmux-frame">
        <header className="bmux-header">
          <CompanionMark />
          <div>
            <p className="bmux-kicker">Companion &amp; Lab</p>
            <h1>Дизайн-система BrewMate</h1>
            <p className="bmux-muted">Локальная витрина · данные вымышлены</p>
          </div>
        </header>
        <div className="bmux-grid">
          <Surface title="Тема и плотность">
            <Options name="theme" label="Тема" options={themes} current={theme} onChange={setTheme} />
            <Options name="density" label="Плотность" options={densities} current={density} onChange={setDensity} />
          </Surface>
          <Surface title="Карточка чашки">
            <form className="bmux-form" noValidate onSubmit={validate}>
              <TextField label="Название чашки" hint="Например, утренний фильтр."
                required inputRef={field} value={title}
                onChange={event => { setTitle(event.target.value); setResult('idle') }}
                error={result === 'invalid' ? 'Введите название чашки.' : undefined} />
              <Button primary type="submit">Проверить поля</Button>
              <p role="status">{result === 'valid' ? 'Данные примера готовы.' : ''}</p>
            </form>
            <Button disabled>Недоступно</Button>
          </Surface>
          <Surface title="Состояния интерфейса">
            <div className="bmux-states">
              <State label="Пока пусто">Здесь появятся записи о чашках.</State>
              <State label="Загрузка">Ожидаем данные примера.</State>
              <State label="Нет сети">Ручные действия остаются доступны.</State>
              <State label="Ошибка">Не удалось прочитать данные примера.</State>
            </div>
          </Surface>
          <Surface title="Числа и поверхности">
            <div className="bmux-instrument">
              <p>Пример таймера</p>
              <p className="bmux-timer">02:45</p>
              <p className="bmux-metric">250 г</p>
              <p>План; не показание прибора</p>
            </div>
            <div className="bmux-zones">
              <p className="bmux-cup">Чашка</p>
              <p className="bmux-beans">Зерно</p>
              <p className="bmux-environment">Среда</p>
            </div>
          </Surface>
        </div>
      </div>
    </main>
  )
}

