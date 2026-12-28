import { useState } from 'react'
import { measureSieveMass, type SieveMassInput, type SieveMassResult } from './sieveMassMath'
import { sameGrindWitness, type GrindProfileWitness } from './store'

const fmt = (n: number) => n.toLocaleString('ru-RU', { maximumFractionDigits: 3, useGrouping: false })
const pct = (n: number) => n.toLocaleString('ru-RU', { maximumFractionDigits: 1, useGrouping: false })
const fractionText = (n: number) => n > 0 && n < 0.05 ? '< 0,1' : n < 100 && n > 99.95 ? '> 99,9' : `≈ ${pct(n)}`
type Observation = { measurement: SieveMassResult; setting: string; unit: string; grinder: string; witness?: GrindProfileWitness }
const fields: [keyof SieveMassInput, string][] = [['mesh', 'Ячейка сита, мкм'], ['sample', 'Исходная масса, г'], ['passed', 'Прошло через сито, г'], ['retained', 'Осталось на сите, г']]

export function SieveMass({ grinder, unit, initialSetting, witness, isCurrent }: {
  grinder?: string; unit: string; initialSetting: number | null; witness?: GrindProfileWitness; isCurrent: () => boolean
}) {
  const [values, setValues] = useState<SieveMassInput>({ mesh: '', sample: '', passed: '', retained: '' })
  const [setting, setSetting] = useState(initialSetting === null ? '' : String(initialSetting))
  const [error, setError] = useState('')
  const [current, setCurrent] = useState<Observation>()
  const [previous, setPrevious] = useState<Observation>()
  const invalidate = () => { setCurrent(undefined); setError('') }
  const compare = !!current && !!previous && sameGrindWitness(current.witness, previous.witness) && current.measurement.meshUm === previous.measurement.meshUm && isCurrent()
  const record = current && `${current.grinder}${current.witness?.redClix ? ' · Red Clix' : ''} · ${current.setting || 'настройка не указана'}${current.setting ? ` ${current.unit}` : ''}${!current.witness ? ' · профиль не подтверждён' : ''}
Сито ${fmt(current.measurement.meshUm)} мкм: исходная ${fmt(current.measurement.sampleMg / 1000)} г; прошло ${fmt(current.measurement.passedMg / 1000)} г; осталось ${fmt(current.measurement.retainedMg / 1000)} г.
Доля прошедшей массы ${fractionText(current.measurement.percent)}%. Не D50.`
  return <section aria-label="Измерение фракции по массе" className="grind-sieve-mass">
    <p>Взвесь образец, просей и взвесь обе фракции отдельно. Укажи известную ячейку сита. До трёх знаков после запятой.</p>
    <form onSubmit={event => {
      event.preventDefault()
      const measured = measureSieveMass(values)
      if ('error' in measured) { setCurrent(undefined); setError(measured.error); return }
      if (grinder && (!setting.trim() || !/^[+-]?\d+(?:[.,]\d+)?$/.test(setting.trim()) || !Number.isFinite(Number(setting.replace(',', '.'))) || (unit === 'кл.' && (!Number.isInteger(Number(setting.replace(',', '.'))) || Number(setting.replace(',', '.')) < 0)))) {
        setCurrent(undefined); setError('Укажи фактическую настройку на своей шкале.'); return
      }
      if (witness && !isCurrent()) { setCurrent(undefined); setError('Профиль изменился. Открой инструмент заново.'); return }
      setError(''); setCurrent({ measurement: measured.result, setting: setting.trim(), unit, grinder: grinder ?? 'Кофемолка не указана', witness })
    }}>
      <div className="grind-setup-fields">
        {fields.map(([key, label]) => <label key={key}>{label}<input type="text" inputMode="decimal" value={values[key]} onChange={event => { setValues(v => ({ ...v, [key]: event.target.value })); invalidate() }} /></label>)}
        {grinder && <label>Фактическая настройка, {unit}<input type="text" inputMode="decimal" value={setting} onChange={event => { setSetting(event.target.value); invalidate() }} /></label>}
      </div>
      <button type="submit" className="btn">Рассчитать долю</button>
      {error && <p role="alert" className="small">{error}</p>}
    </form>
    {current && <div className="grind-sieve-mass-result">
      <p role="status">Прошло через {fmt(current.measurement.meshUm)} мкм: <b>{fractionText(current.measurement.percent)}%</b> массы</p>
      <p className="small">Не D50. Точность зависит от сита, весов и процедуры. Этот результат не изменяет фото-калибровку.</p>
      {compare && <p>Первый образец: {previous.setting} {previous.unit} · {fractionText(previous.measurement.percent)}%. Разница: {pct(current.measurement.percent - previous.measurement.percent)} п. п.</p>}
      {previous && !compare && <p className="small">Для сравнения нужна та же ячейка сита и тот же подтверждённый физический профиль.</p>}
      {current.witness && <button type="button" className="btn" onClick={() => setPrevious(current)}>Запомнить для сравнения</button>}
      <label>Запись для копирования<textarea readOnly value={record} rows={4} onFocus={event => event.currentTarget.select()} /></label>
    </div>}
    <p className="small">Сравнивай одинаковое зерно и процедуру. Сравнение действует до выхода из режима; в журнал ничего не сохраняется. Скопируй запись, чтобы не потерять результат.</p>
  </section>
}
