import './recipeJournal.css'
import { useState } from 'react'
import type { BrewLog } from './types'
import { fmt } from './useBrewTimer'
import { fmtDate, journalWeight, stars } from './brewlog/format'
import { clickableProps } from './a11y'
import { compareCups } from './brewlog/compare'
import { ExtractionComparison } from './extraction/ExtractionComparison'
import { hasUserReportedBrewLogField } from './brewlog/provenance'

type RatingFilter = 'all' | 'rated' | 'unconfirmed'

function searchText(value: string) {
  return value.trim().toLowerCase().replaceAll('ё', 'е')
}

export function JournalList({ logs, onOpen }: {
  logs: BrewLog[]
  onOpen: (id: string) => void
}) {
  const [query, setQuery] = useState('')
  const terms = searchText(query).split(/\s+/).filter(Boolean)
  const [ratingFilter, setRatingFilter] = useState<RatingFilter>('all')
  const [comparing, setComparing] = useState(false)
  const [firstId, setFirstId] = useState('')
  const [secondId, setSecondId] = useState('')
  const first = logs.find(log => log.id === firstId)
  const second = logs.find(log => log.id === secondId)
  const comparison = first && second && first.id !== second.id ? compareCups(first, second) : null
  const sorted = [...logs].sort((a, b) => b.startedAt - a.startedAt)
  const matches = terms.length ? sorted.filter(log => {
    const text = searchText([log.title, log.beanName, log.notes].join(' '))
    return terms.every(term => text.includes(term))
  }) : sorted
  const cards = matches.map(log => ({
    log,
    confirmedRating: hasUserReportedBrewLogField(log, 'rating') ? log.rating : undefined,
  })).filter(({ confirmedRating }) => ratingFilter === 'all' || (ratingFilter === 'rated') === (confirmedRating !== undefined))
  return (
    <div className="journal-page">
      <h1>Журнал</h1>
      {sorted.length > 0 && (
        <div className="journal-tools">
          <label>Поиск по журналу
            <input type="search" value={query} placeholder="Название, зерно или заметка"
              onChange={event => setQuery(event.currentTarget.value)} />
          </label>
          <label>Оценка чашки
            <select className="select" value={ratingFilter} style={{ display: 'block', width: '100%', minHeight: 44 }}
              onChange={event => {
                const next = event.currentTarget.value
                if (next === 'all' || next === 'rated' || next === 'unconfirmed') setRatingFilter(next)
              }}>
              <option value="all">Все чашки</option>
              <option value="rated">С подтверждённой оценкой</option>
              <option value="unconfirmed">Без подтверждённой оценки</option>
            </select>
          </label>
          {sorted.length >= 2 && (
            <button type="button" className="btn secondary" aria-expanded={comparing} onClick={() => {
              if (comparing) { setFirstId(''); setSecondId('') }
              setComparing(!comparing)
            }}>{comparing ? 'Закрыть сравнение' : 'Сравнить чашки'}</button>
          )}
        </div>
      )}

      {comparing && sorted.length >= 2 && (
        <section className="journal-comparison" aria-label="Сравнение чашек">
          {(ratingFilter !== 'all' || terms.length > 0) && <p className="small">Фильтр меняет только список. В сравнении доступны все чашки.</p>}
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
              {first.method === 'v60' && second.method === 'v60' && (
                <ExtractionComparison key={JSON.stringify([first.id, second.id])}
                  firstTitle={first.title} secondTitle={second.title} />
              )}
            </>
          ) : <p className="small">Выбери две разные записи. Сравнение ничего не меняет в журнале.</p>}
        </section>
      )}

      {terms.length > 0 && (
        <p className="journal-count" role="status">
          {cards.length ? `Найдено чашек: ${cards.length} из ${sorted.length}` : 'По этому запросу чашек не найдено.'}
        </p>
      )}
      {!terms.length && ratingFilter !== 'all' && cards.length === 0 && (
        <p className="small" role="status">Нет чашек с таким статусом оценки.</p>
      )}
      {sorted.length > 0 && cards.length === 0 && (
        <button className="btn secondary" onClick={() => {
          setQuery('')
          setRatingFilter('all')
        }}>Показать все чашки</button>
      )}
      {cards.map(({ log: l, confirmedRating }) => (
        <div className="card" key={l.id} {...clickableProps(() => onOpen(l.id))}>
          <div className="grow">
            <div>{l.title}{confirmedRating !== undefined ? (
              <span className="stars" aria-label={`Оценка: ${confirmedRating} из 5`}> {stars(confirmedRating)}</span>
            ) : null}</div>
            {confirmedRating === undefined && (
              <div className="meta">{l.rating === undefined ? 'Оценка не поставлена'
                : Number.isInteger(l.rating) && l.rating >= 1 && l.rating <= 5
                  ? `Сохранённая оценка: ${l.rating}/5, источник не подтверждён`
                  : 'Сохранённая оценка требует проверки'}</div>
            )}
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
        <div className="journal-empty">
          <h2>Здесь появятся твои чашки</h2>
           Завари кофе по рецепту и сохрани чашку с экрана таймера.
          <a href="#/">Открыть рецепты →</a>
        </div>
      )}
    </div>
  )
}
