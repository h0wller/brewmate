import { useState } from 'react'
import type { BrewLog } from './types'
import { fmt } from './useBrewTimer'
import { fmtDate, journalWeight, stars } from './brewlog/format'
import { clickableProps } from './a11y'
import { compareCups } from './brewlog/compare'

export function JournalList({ logs, onOpen }: {
  logs: BrewLog[]
  onOpen: (id: string) => void
}) {
  const [comparing, setComparing] = useState(false)
  const [firstId, setFirstId] = useState('')
  const [secondId, setSecondId] = useState('')
  const first = logs.find(log => log.id === firstId)
  const second = logs.find(log => log.id === secondId)
  const comparison = first && second && first.id !== second.id ? compareCups(first, second) : null
  const sorted = [...logs].sort((a, b) => b.startedAt - a.startedAt)
  return (
    <div>
      <div className="header"><h1>Журнал 📓</h1></div>

      {sorted.length >= 2 && (
        <button type="button" className="btn secondary" aria-expanded={comparing} onClick={() => {
          if (comparing) { setFirstId(''); setSecondId('') }
          setComparing(!comparing)
        }}>{comparing ? 'Закрыть сравнение' : 'Сравнить чашки'}</button>
      )}

      {comparing && sorted.length >= 2 && (
        <section className="card" aria-label="Сравнение чашек" style={{ display: 'block' }}>
          <label style={{ display: 'block' }}>Первая чашка
            <select className="select" style={{ display: 'block', width: '100%' }} value={first?.id ?? ''} onChange={e => setFirstId(e.target.value)}>
              <option value="">Выбери чашку</option>
              {sorted.map(log => <option key={log.id} value={log.id} disabled={log.id === second?.id}>{log.title} · {fmtDate(log.startedAt)}</option>)}
            </select>
          </label>
          <label style={{ display: 'block' }}>Вторая чашка
            <select className="select" style={{ display: 'block', width: '100%' }} value={second?.id ?? ''} onChange={e => setSecondId(e.target.value)}>
              <option value="">Выбери чашку</option>
              {sorted.map(log => <option key={log.id} value={log.id} disabled={log.id === first?.id}>{log.title} · {fmtDate(log.startedAt)}</option>)}
            </select>
          </label>
          {comparison && first && second ? (
            <>
              {comparison.context.length > 0 && <p className="small">Важный контекст: {comparison.context.join('; ')}.</p>}
              <p className="small">Это сравнение записей, а не доказательство причин изменения вкуса.</p>
              <div className="row" style={{ flexWrap: 'wrap' }}>
                <button type="button" className="btn secondary" onClick={() => onOpen(first.id)}>Открыть первую чашку</button>
                <button type="button" className="btn secondary" onClick={() => onOpen(second.id)}>Открыть вторую чашку</button>
              </div>
              <table style={{ width: '100%', tableLayout: 'fixed', overflowWrap: 'anywhere', textAlign: 'start' }}>
                <caption>Параметры и наблюдения</caption>
                <thead><tr><th scope="col">Показатель</th><th scope="col">Первая чашка</th><th scope="col">Вторая чашка</th></tr></thead>
                <tbody>{comparison.rows.map(row => (
                  <tr key={row.label}>
                    <th scope="row" style={{ textAlign: 'start' }}>{row.label}{row.differs && <div className="small">Различается</div>}</th>
                    <td>{row.first ?? 'Нет данных'}</td><td>{row.second ?? 'Нет данных'}</td>
                  </tr>
                ))}</tbody>
              </table>
            </>
          ) : <p className="small">Выбери две разные записи. Сравнение ничего не меняет в журнале.</p>}
        </section>
      )}

      {sorted.map(l => (
        <div className="card" key={l.id} {...clickableProps(() => onOpen(l.id))}>
          <div className="grow">
            <div>{l.title}{l.rating ? <span className="stars"> {stars(l.rating)}</span> : null}</div>
            <div className="meta">
              {[
                fmtDate(l.startedAt),
                l.beanName,
                `${l.doseG} → ${journalWeight(l)}`,
                fmt(l.durationS),
              ].filter(Boolean).join(' · ')}
            </div>
          </div>
        </div>
      ))}

      {sorted.length === 0 && (
        <div className="small">
          Пока пусто. Сваришь кофе по рецепту — нажми «Записать в журнал» на экране таймера.
        </div>
      )}
    </div>
  )
}
