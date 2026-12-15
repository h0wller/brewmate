import { useId, useRef, useState } from 'react'
import { compareManualCupMeasurements } from './compareManual'
import type { CupMeasurementEntry } from './compareManual'

const empty: CupMeasurementEntry = { tds: '', dryDose: '', beverageMass: '' }
const fields = [
  ['tds', 'TDS напитка, %'],
  ['dryDose', 'Фактическая доза сухого кофе, г'],
  ['beverageMass', 'Масса напитка без тары, г'],
] as const
const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 })
const signed = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2, signDisplay: 'exceptZero' })

export function ExtractionComparison({ firstTitle, secondTitle }: { firstTitle: string; secondTitle: string }) {
  const id = useId()
  const errorRef = useRef<HTMLParagraphElement>(null)
  const [first, setFirst] = useState(empty)
  const [second, setSecond] = useState(empty)
  const [result, setResult] = useState<ReturnType<typeof compareManualCupMeasurements> | null>(null)
  const failed = result !== null && (!result.first || !result.second)
  function inputs(order: 'a' | 'b', title: string, entry: CupMeasurementEntry,
    change: (value: CupMeasurementEntry) => void) {
    return (
      <fieldset style={{ minInlineSize: 0, border: 0, padding: 0, marginBlock: 12 }}>
        <legend style={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{title}</legend>
        {fields.map(([name, label]) => {
          const fieldId = `${id}-${order}-${name}`
          return (
            <div key={name} style={{ marginBlock: 8 }}>
              <label htmlFor={fieldId}>{label}</label>
              <input id={fieldId} name={`${order}-${name}`} type="text" inputMode="decimal" required className="select"
                style={{ display: 'block', width: '100%', minHeight: 48, fontSize: 'max(1rem, 1em)' }}
                value={entry[name]} onChange={event => {
                  change({ ...entry, [name]: event.currentTarget.value })
                  setResult(null)
                }} />
            </div>
          )
        })}
      </fieldset>
    )
  }
  return (
    <details style={{ marginBlock: 16 }}>
      <summary id={`${id}-title`} style={{ minHeight: 44, cursor: 'pointer' }}>Сравнить экстракцию по ручным замерам</summary>
      <p className="small" id={`${id}-help`}>Для расчёта нужны все три фактических значения для каждой чашки. Масса напитка не равна массе воды по рецепту. Замеры здесь не сохраняются и сбрасываются при смене чашек.</p>
      <form aria-labelledby={`${id}-title`} aria-describedby={`${id}-help`} onSubmit={event => {
        event.preventDefault()
        const next = compareManualCupMeasurements(first, second, Date.now())
        setResult(next)
        if (!next.first || !next.second) requestAnimationFrame(() => errorRef.current?.focus())
      }}>
        {inputs('a', `Первая чашка: ${firstTitle}`, first, setFirst)}
        {inputs('b', `Вторая чашка: ${secondTitle}`, second, setSecond)}
        <button type="submit" className="btn secondary">Рассчитать и сравнить</button>
        {failed && <p ref={errorRef} tabIndex={-1} role="alert">
          Проверь замеры: {!result.first && 'первая чашка'}{!result.first && !result.second && ' и '}{!result.second && 'вторая чашка'}.
          {' '}Введи TDS в процентах, обе массы в граммах и используй точку или запятую для дробей.
        </p>}
      </form>
      <div role="status">
        {result?.first && result.second && result.deltaTdsPoints !== null && result.deltaYieldPoints !== null && (
          <>
            <table style={{ width: '100%', tableLayout: 'fixed', overflowWrap: 'anywhere', textAlign: 'start' }}>
              <caption>Экстракция по введённым замерам</caption>
              <thead><tr><th scope="col">Показатель</th><th scope="col">Первая чашка</th><th scope="col">Вторая чашка</th></tr></thead>
              <tbody>
                <tr><th scope="row">TDS, %</th><td>{number.format(result.first.tdsPercent)}</td><td>{number.format(result.second.tdsPercent)}</td></tr>
                <tr><th scope="row">Расчётный выход экстракции (EY), %</th><td>{number.format(result.first.yieldPercent)}</td><td>{number.format(result.second.yieldPercent)}</td></tr>
              </tbody>
            </table>
            <p>Вторая минус первая: TDS {signed.format(result.deltaTdsPoints)} п. п.; EY {signed.format(result.deltaYieldPoints)} п. п.</p>
            <p className="small">EY рассчитан для собранного напитка. Разница сама по себе не доказывает, почему изменился вкус.</p>
          </>
        )}
      </div>
    </details>
  )
}
