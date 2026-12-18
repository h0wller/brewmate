import { useEffect, useState } from 'react'
import type { BrewLog } from '../types'
import { calculateCupExtraction, readExtractionMeasurement } from './measurement'
import { readExtractionHistory } from './history'

const percent = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 })
const signed = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2, signDisplay: 'exceptZero' })
const asPercent = (value: number | null) => value === null ? '—' : percent.format(value) + '%'
const sourceLabel = (source: 'manual' | 'ble') =>
  source === 'ble' ? 'DiFluid R2, Bluetooth' : 'вручную'

export function SavedExtractionComparison({ first, second }: { first: BrewLog; second: BrewLog }) {
  const [picked, setPicked] = useState<[string, string]>(['', ''])
  const [, refresh] = useState(0)
  useEffect(() => {
    const onStorage = () => refresh(v => v + 1)
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  const histories = [readExtractionHistory(first), readExtractionHistory(second)]
  if (!histories.some(h => h.records.length || h.warning || h.unanchored)) return null
  const pair = histories.map((history, i) => {
    const record = history.records.length === 1 ? history.records[0] : history.records.find(r => r.id === picked[i])
    const measurement = readExtractionMeasurement(record?.measurement)
    const reading = measurement ? measurement.readings[measurement.selectedReadingIndex] : null
    return {
      number: record && measurement ? history.records.indexOf(record) + 1 : null,
      tds: reading ? reading.tdsPercent : null,
      source: reading ? sourceLabel(reading.source) : null,
      ey: calculateCupExtraction(measurement)?.yieldPercent ?? null,
      opaque: Boolean(record && !measurement),
    }
  })
  const delta = (key: 'tds' | 'ey') => {
    const a = pair[0][key], b = pair[1][key]
    if (a !== null && b !== null) return signed.format(b - a) + ' п. п.'
    return key === 'ey' && pair[0].number !== null && pair[1].number !== null
      ? 'не рассчитано' : 'нет данных'
  }
  return <div style={{ minInlineSize: 0 }}>
    {histories.map((history, i) => <div key={i}>
      {(history.warning || history.unanchored || pair[i].opaque) && <p role="status">
        {i === 0 ? 'Первая чашка: ' : 'Вторая чашка: '}
        {history.warning ?? 'Есть замеры без подтверждённой привязки или в неподдерживаемом формате; они не используются.'}
      </p>}
      {history.records.length > 1 && <label style={{ display: 'block' }}>
        {i === 0 ? 'Замер первой чашки' : 'Замер второй чашки'}
        <select className="select" style={{ width: '100%' }} value={history.records.some(r => r.id === picked[i]) ? picked[i] : ''}
          onChange={event => {
            const id = event.currentTarget.value
            setPicked(prev => i === 0 ? [id, prev[1]] : [prev[0], id])
          }}>
          <option value="">Выбери замер</option>
          {history.records.map((r, n) => {
            const m = readExtractionMeasurement(r.measurement)
            const reading = m ? m.readings[m.selectedReadingIndex] : null
            return <option key={r.id} value={r.id} disabled={!m}>Замер {n + 1} · {asPercent(reading?.tdsPercent ?? null)}{reading ? ' · ' + sourceLabel(reading.source) : ''}</option>
          })}
        </select>
      </label>}
    </div>)}
    <table style={{ width: '100%', tableLayout: 'fixed', overflowWrap: 'anywhere', textAlign: 'start' }}>
      <caption>Сохранённые измерения чашек</caption>
      <thead><tr><th scope="col">Показатель</th><th scope="col">Первая чашка</th><th scope="col">Вторая чашка</th></tr></thead>
      <tbody>
        <tr><th scope="row">Выбранный замер</th><td>{pair[0].number === null ? '—' : 'Замер ' + pair[0].number}</td><td>{pair[1].number === null ? '—' : 'Замер ' + pair[1].number}</td></tr>
        <tr><th scope="row">Источник замера</th><td>{pair[0].source ?? '—'}</td><td>{pair[1].source ?? '—'}</td></tr>
        <tr><th scope="row">TDS напитка</th><td>{asPercent(pair[0].tds)}</td><td>{asPercent(pair[1].tds)}</td></tr>
        <tr><th scope="row">Расчётный EY</th><td>{asPercent(pair[0].ey)}</td><td>{asPercent(pair[1].ey)}</td></tr>
      </tbody>
    </table>
    <p className="small" role="status">Вторая минус первая: TDS {delta('tds')}; EY {delta('ey')}</p>
    <p className="small">EY рассчитывается только по фактической дозе и массе напитка. Сравнение не меняет записи.</p>
  </div>
}
