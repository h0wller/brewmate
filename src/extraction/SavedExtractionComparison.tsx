import { useEffect, useState } from 'react'
import type { BrewLog } from '../types'
import { calculateCupExtraction, readExtractionMeasurement, readMassObservation } from './measurement'
import { readExtractionHistory } from './history'
import { formatMeasurementNumber, formatMeasurementDelta, formatMeasurementSource } from './measurementFormat'
import './savedExtractionComparison.css'

const asPercent = (value: number | null) => value === null ? '—' : formatMeasurementNumber(value) + '%'
const asGrams = (value: number | null) => value === null ? '—' : formatMeasurementNumber(value) + ' г'

// The phone layout changes table display, which can drop semantics in Safari. Set after mount to keep static markup plain.
function keepTableRoles(table: HTMLTableElement | null) {
  if (!table) return
  table.setAttribute('role', 'table')
  for (const element of table.querySelectorAll('thead, tbody, tr, th, td')) {
    element.setAttribute('role', element.matches('thead, tbody') ? 'rowgroup' : element.matches('tr') ? 'row'
      : element.matches('td') ? 'cell' : element.matches('[scope="row"]') ? 'rowheader' : 'columnheader')
  }
}

export function SavedExtractionComparison({ first, second, picked, onPick }: {
  first: BrewLog
  second: BrewLog
  picked: [string, string]
  onPick: (index: 0 | 1, recordId: string) => void
}) {
  const [, refresh] = useState(0)
  useEffect(() => {
    const onStorage = () => refresh(v => v + 1)
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  const histories = [readExtractionHistory(first), readExtractionHistory(second)]
  // A single record is an implicit display fallback, not an explicit user
  // choice. Only the select's change handler should persist a record id.
  if (!histories.some(h => h.records.length || h.warning || h.unanchored) && !picked[0] && !picked[1]) return null
  const pair = histories.map((history, i) => {
    const wanted = picked[i]
    const matching = wanted ? history.records.find(record => record.id === wanted) : undefined
    const record = matching ?? (!wanted && history.records.length === 1 ? history.records[0] : undefined)
    const measurement = readExtractionMeasurement(record?.measurement)
    const masses = readMassObservation(record?.measurement)
    const reading = measurement ? measurement.readings[measurement.selectedReadingIndex] : null
    return {
      number: record && (measurement || masses) ? history.records.indexOf(record) + 1 : null,
      tds: reading ? reading.tdsPercent : null,
      source: reading ? formatMeasurementSource(reading) : masses ? 'Со слов пользователя' : null,
      ey: calculateCupExtraction(measurement)?.yieldPercent ?? null,
      dose: (measurement ?? masses)?.actualDryDose?.grams ?? null,
      mass: (measurement ?? masses)?.beverageMass?.grams ?? null,
      opaque: Boolean(record && !measurement && !masses),
      missingSaved: Boolean(wanted && (!matching || (!measurement && !masses))),
    }
  })
  const delta = (key: 'tds' | 'ey') => {
    const a = pair[0][key], b = pair[1][key]
    // A signed delta and its unit never split across lines.
    if (a !== null && b !== null) return <span style={{ whiteSpace: 'nowrap' }}>{formatMeasurementDelta(b - a) + ' п. п.'}</span>
    return key === 'ey' && pair[0].number !== null && pair[1].number !== null
      ? 'не рассчитано' : 'нет данных'
  }
  return <div className="saved-comparison" style={{ minInlineSize: 0 }}>
    {histories.map((history, i) => {
      const side = i === 0 ? 0 : 1
      return <div key={i}>
        {(history.warning || history.unanchored || pair[i].opaque) && <p role="status">
          {i === 0 ? 'Первая чашка: ' : 'Вторая чашка: '}
          {history.warning ?? 'Есть замеры без подтверждённой привязки или в неподдерживаемом формате; они не используются.'}
        </p>}
        {pair[i].missingSaved && <p role="status">
          {i === 0 ? 'Первая чашка: ' : 'Вторая чашка: '}
          Ранее выбранный замер удалён или недоступен. Выбери замер заново.
        </p>}
        {history.records.length > 0 && (history.records.length > 1 || pair[i].missingSaved) && <label style={{ display: 'block' }}>
          {i === 0 ? 'Замер первой чашки' : 'Замер второй чашки'}
          <select className="select" style={{ width: '100%' }} value={!pair[i].missingSaved && history.records.some(r => r.id === picked[i]) ? picked[i] : ''}
            onChange={event => onPick(side, event.currentTarget.value)}>
            <option value="">Выбери замер</option>
            {history.records.map((r, n) => {
              const m = readExtractionMeasurement(r.measurement)
              const reading = m ? m.readings[m.selectedReadingIndex] : null
              const masses = readMassObservation(r.measurement)
              return <option key={r.id} value={r.id} disabled={!m && !masses}>Замер {n + 1} · {masses ? 'массы без TDS' : asPercent(reading?.tdsPercent ?? null)}{reading ? ' · ' + formatMeasurementSource(reading) : ''}</option>
            })}
          </select>
        </label>}
      </div>
    })}
    <table ref={keepTableRoles} style={{ width: '100%', tableLayout: 'fixed', overflowWrap: 'anywhere', textAlign: 'start' }}>
      <caption>Сохранённые измерения чашек</caption>
      <thead><tr><th scope="col">Показатель</th><th scope="col">Первая чашка</th><th scope="col">Вторая чашка</th></tr></thead>
      <tbody>
        <tr><th scope="row">Выбранный замер</th><td>{pair[0].number === null ? '—' : 'Замер ' + pair[0].number}</td><td>{pair[1].number === null ? '—' : 'Замер ' + pair[1].number}</td></tr>
        <tr className="saved-comparison-source"><th scope="row">Источник замера</th>
          <td><span className="saved-comparison-source-cup" aria-hidden="true" data-cup="Первая чашка" />{pair[0].source ?? '—'}</td>
          <td><span className="saved-comparison-source-cup" aria-hidden="true" data-cup="Вторая чашка" />{pair[1].source ?? '—'}</td>
        </tr>
        <tr><th scope="row">Фактическая доза</th><td>{asGrams(pair[0].dose)}</td><td>{asGrams(pair[1].dose)}</td></tr>
        <tr><th scope="row">Масса напитка</th><td>{asGrams(pair[0].mass)}</td><td>{asGrams(pair[1].mass)}</td></tr>
        <tr><th scope="row">TDS напитка</th><td>{asPercent(pair[0].tds)}</td><td>{asPercent(pair[1].tds)}</td></tr>
        <tr><th scope="row">Расчётный EY</th><td>{asPercent(pair[0].ey)}</td><td>{asPercent(pair[1].ey)}</td></tr>
      </tbody>
    </table>
    <p className="small" role="status">Вторая минус первая: TDS {delta('tds')}; EY {delta('ey')}</p>
    <p className="small">{pair.some(row => row.number !== null && row.ey === null)
      ? 'EY не рассчитано для замеров без TDS, подтверждённых фактических масс или с недопустимым результатом. '
      : ''}EY рассчитывается для собранного напитка по фактической дозе и массе напитка. Фактическая доза — масса сухого кофе после подготовки, попавшего в заварочное устройство, а не расход из пачки. Сравнение не меняет записи.</p>
  </div>
}
