import { useEffect, useState } from 'react'
import type { BrewLog } from '../types'
import { calculateCupExtraction, readExtractionMeasurement } from './measurement'
import { readExtractionHistory } from './history'

const percent = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 })
const signed = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2, signDisplay: 'exceptZero' })
const asPercent = (value: number | null) => value === null ? '—' : percent.format(value) + '%'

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
  useEffect(() => {
    for (const index of [0, 1] as const) {
      const history = histories[index]
      if (picked[index] || history.records.length !== 1) continue
      const record = history.records[0]
      if (readExtractionMeasurement(record.measurement)) onPick(index, record.id)
    }
  })
  if (!histories.some(h => h.records.length || h.warning || h.unanchored) && !picked[0] && !picked[1]) return null
  const pair = histories.map((history, i) => {
    const wanted = picked[i]
    const matching = wanted ? history.records.find(record => record.id === wanted) : undefined
    const record = matching ?? (!wanted && history.records.length === 1 ? history.records[0] : undefined)
    const measurement = readExtractionMeasurement(record?.measurement)
    const tds = measurement ? measurement.readings[measurement.selectedReadingIndex].tdsPercent : null
    return {
      tds,
      ey: calculateCupExtraction(measurement)?.yieldPercent ?? null,
      opaque: Boolean(record && !measurement),
      missingSaved: Boolean(wanted && (!matching || !measurement)),
    }
  })
  const delta = (key: 'tds' | 'ey') => {
    const a = pair[0][key], b = pair[1][key]
    return a === null || b === null ? '—' : signed.format(b - a) + ' п. п.'
  }
  return <div style={{ minInlineSize: 0 }}>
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
          <select className="select" style={{ width: '100%' }} value={history.records.some(r => r.id === picked[i]) ? picked[i] : ''}
            onChange={event => onPick(side, event.currentTarget.value)}>
            <option value="">Выбери замер</option>
            {history.records.map((r, n) => {
              const m = readExtractionMeasurement(r.measurement)
              const tds = m ? m.readings[m.selectedReadingIndex].tdsPercent : null
              return <option key={r.id} value={r.id} disabled={!m}>Замер {n + 1} · {asPercent(tds)}</option>
            })}
          </select>
        </label>}
      </div>
    })}
    <table style={{ width: '100%', tableLayout: 'fixed', overflowWrap: 'anywhere', textAlign: 'start' }}>
      <caption>Сохранённые измерения чашек</caption>
      <thead><tr><th scope="col">Показатель</th><th scope="col">Первая чашка</th><th scope="col">Вторая чашка</th></tr></thead>
      <tbody>
        <tr><th scope="row">TDS напитка</th><td>{asPercent(pair[0].tds)}</td><td>{asPercent(pair[1].tds)}</td></tr>
        <tr><th scope="row">Расчётный EY</th><td>{asPercent(pair[0].ey)}</td><td>{asPercent(pair[1].ey)}</td></tr>
      </tbody>
    </table>
    <p className="small" role="status">Вторая минус первая: TDS {delta('tds')}; EY {delta('ey')}</p>
    <p className="small">EY рассчитывается только по фактической дозе и массе напитка. Сравнение не меняет записи.</p>
  </div>
}
