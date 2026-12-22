import { supportsCupWater, waterSnapshot } from './water/profiles'
import './recipeJournal.css'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { BrewLog } from './types'
import { fmt } from './useBrewTimer'
import { fmtDate, journalWeight, stars } from './brewlog/format'
import { linkedSeries } from './brewlog/series'
import { readDecision } from './brewlog/cupDecision'
import { compareCups } from './brewlog/compare'
import { planValue, repeatPlanFromLog, type RepeatPlan } from './brewlog/repeatPlan'
import { formatRoute } from './route'
import { SavedExtractionComparison } from './extraction/SavedExtractionComparison'
import { ExtractionComparison } from './extraction/ExtractionComparison'
import { hasUserReportedBrewLogField } from './brewlog/provenance'
import {
  clearComparisonSelection, readComparisonSelection, saveComparisonSelection,
} from './extraction/comparisonSelection'

type RatingFilter = 'all' | 'rated' | 'unconfirmed'
const COMPARE_OPTION_LIMIT = 30

function searchText(value: string) {
  return value.trim().toLowerCase().replaceAll('ё', 'е')
}

export function JournalList({ logs, onOpen, onRepeat, expandedPair, onExpandedPair }: {
  logs: BrewLog[]
  onOpen: (id: string) => void
  onRepeat?: (cup: BrewLog, plan: RepeatPlan) => string | undefined
  expandedPair?: string
  onExpandedPair?: (pair: string | undefined) => void
}) {
  const [repeatError, setRepeatError] = useState<string>()
  const [query, setQuery] = useState('')
  const terms = searchText(query).split(/\s+/).filter(Boolean)
  const [ratingFilter, setRatingFilter] = useState<RatingFilter>('all')
  const [comparing, setComparing] = useState(false)
  const [compareQuery, setCompareQuery] = useState('')
  const compareSearchId = useId()
  const [initialSelection] = useState(readComparisonSelection)
  const [firstId, setFirstId] = useState(initialSelection?.firstId ?? '')
  const [secondId, setSecondId] = useState(initialSelection?.secondId ?? '')
  const [picked, setPicked] = useState<[string, string]>(
    initialSelection ? [initialSelection.firstRecordId, initialSelection.secondRecordId] : ['', ''],
  )
  const selectionHydrated = useRef(false)
  useEffect(() => {
    if (!selectionHydrated.current) {
      selectionHydrated.current = true
      return
    }
    if (!firstId && !secondId) {
      clearComparisonSelection()
      return
    }
    saveComparisonSelection({
      version: 1, firstId, secondId,
      firstRecordId: picked[0], secondRecordId: picked[1],
    })
  }, [firstId, secondId, picked])
  const first = logs.find(log => log.id === firstId)
  const second = logs.find(log => log.id === secondId)
  const missingSavedCup = (Boolean(firstId) && !first) || (Boolean(secondId) && !second)
  const comparison = first && second && first.id !== second.id ? compareCups(first, second) : null
  const pairKey = JSON.stringify([firstId, secondId])
  const taste = comparison?.rows.find(row => row.label === 'Отметка вкуса')
  const repeatB = second?.method === 'v60' ? repeatPlanFromLog(second) : undefined
  const clearDetails = () => {
    onExpandedPair?.(undefined)
    setRepeatError(undefined)
  }
  const series = useMemo(() => linkedSeries(logs), [logs])
  const sorted = useMemo(() => [...logs].sort((a, b) => b.startedAt - a.startedAt), [logs])
  // Positions in the full journal stay the same as either search changes.
  const cupNumbers = useMemo(() => comparing
    ? new Map(sorted.map((log, index) => [log.id, sorted.length - index]))
    : null, [comparing, sorted])
  const canSearchComparison = sorted.length > COMPARE_OPTION_LIMIT
  const compareResults = useMemo(() => {
    if (!comparing) return { count: 0, recent: [] }
    const query = canSearchComparison ? searchText(compareQuery) : ''
    const byNumber = /^[№#]\s*(\d+)$/.exec(query)
    if (byNumber) {
      const cup = sorted[sorted.length - Number(byNumber[1])]
      return cup ? { count: 1, recent: [cup] } : { count: 0, recent: [] }
    }
    const words = query.split(/\s+/).filter(Boolean)
    if (!words.length) return { count: sorted.length, recent: sorted.slice(0, COMPARE_OPTION_LIMIT) }
    const recent: BrewLog[] = []
    let count = 0
    for (const log of sorted) {
      const text = searchText([log.title, log.beanName, log.notes, fmtDate(log.startedAt)].join(' '))
      if (!words.every(word => text.includes(word))) continue
      count++
      if (recent.length < COMPARE_OPTION_LIMIT) recent.push(log)
    }
    return { count, recent }
  }, [comparing, canSearchComparison, compareQuery, sorted])
  // Keep the selected controls valid even when their cups fall outside the results.
  const compareOptions = [
    ...[first, second].filter((cup): cup is BrewLog => Boolean(cup && !compareResults.recent.some(log => log.id === cup.id))),
    ...compareResults.recent,
  ].map(log => {
    const number = cupNumbers?.get(log.id)
    return {
      id: log.id,
      label: [log.title, number === undefined ? undefined : `№${number}`, log.beanName, planValue(log, 'doseG', ' г'), fmtDate(log.startedAt)]
        .filter(Boolean).join(' · '),
    }
  })
  const matches = terms.length ? sorted.filter(log => {
    const text = searchText([log.title, log.beanName, log.notes].join(' '))
    return terms.every(term => text.includes(term))
  }) : sorted
  const cards = matches.map(log => ({
    log,
    inSeries: log.method === 'v60' && series.has(log),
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
              if (comparing) {
                clearDetails()
                setFirstId(''); setSecondId(''); setCompareQuery(''); setPicked(['', ''])
              }
              setComparing(!comparing)
            }}>{comparing ? 'Закрыть сравнение' : 'Сравнить чашки'}</button>
          )}
        </div>
      )}

      {comparing && sorted.length >= 2 && (
        <section className="journal-comparison" aria-label="Сравнение чашек">
          {(ratingFilter !== 'all' || terms.length > 0) && <p className="small">Фильтр меняет только список. В сравнении можно найти любую чашку.</p>}
          {missingSavedCup && <p className="small" role="status">
            Ранее выбранная чашка удалена или недоступна. Выбери чашки заново.
          </p>}
          {canSearchComparison && (
            <div className="journal-comparison-search">
              <label htmlFor={compareSearchId}>Поиск чашек для сравнения</label>
              <input id={compareSearchId} type="search" value={compareQuery} placeholder="Зерно, заметка или № чашки"
                aria-describedby={compareSearchId + '-results'}
                onChange={event => setCompareQuery(event.currentTarget.value)} />
              <p className="small" role="status" id={compareSearchId + '-results'}>
                {!searchText(compareQuery) ? 'Показаны 30 недавних чашек. Поиск работает по всему журналу.'
                  : compareResults.count === 0 ? 'Чашки не найдены.'
                  : compareResults.count > COMPARE_OPTION_LIMIT
                    ? `Первые 30 из ${compareResults.count}. Уточни поиск или введи номер с карточки, например #2.`
                    : `Найдено чашек: ${compareResults.count}.`}
              </p>
            </div>
          )}
          <label style={{ display: 'block' }}>Первая чашка
            <select className="select" style={{ display: 'block', width: '100%' }} value={first?.id ?? ''} onChange={e => {
              clearDetails()
              setFirstId(e.target.value)
              setPicked(prev => ['', prev[1]])
            }}>
              <option value="">Выбери чашку</option>
              {compareOptions.map(log => <option key={log.id} value={log.id} disabled={log.id === second?.id}>{log.label}</option>)}
            </select>
          </label>
          <label style={{ display: 'block' }}>Вторая чашка
            <select className="select" style={{ display: 'block', width: '100%' }} value={second?.id ?? ''} onChange={e => {
              clearDetails()
              setSecondId(e.target.value)
              setPicked(prev => [prev[0], ''])
            }}>
              <option value="">Выбери чашку</option>
              {compareOptions.map(log => <option key={log.id} value={log.id} disabled={log.id === first?.id}>{log.label}</option>)}
            </select>
          </label>
          {comparison && first && second ? (
            <>
              {comparison.context.length > 0 && <p className="small">Важный контекст: {comparison.context.join('; ')}.</p>}
              {comparison.keyChanges.length > 0 && (
                <section aria-label="Что изменилось в плане">
                  <h3>Что изменилось в плане</h3>
                  <ul style={{ paddingInlineStart: '1.25em', overflowWrap: 'anywhere' }}>
                    {comparison.keyChanges.map(row => <li key={row.label}>
                      <strong>{row.label}:</strong> {row.first} → {row.second}
                    </li>)}
                  </ul>
                </section>
              )}
              <div className="journal-comparison-pair">
                {([first, second] as const).map((cup, index) => {
                  const letter = index === 0 ? 'А' : 'Б'
                  const recordedTaste = index === 0 ? taste?.first : taste?.second
                  const decision = readDecision(cup)
                  const note = typeof cup.notes === 'string' ? cup.notes.trim() : undefined
                  return <section key={cup.id} aria-label={'Чашка ' + letter}>
                    <h3><span className="small">Чашка {letter}</span>{cup.title}</h3>
                    <p>{recordedTaste ?? 'Вкус не отмечен'}</p>
                    {note && <p className="small">{note}</p>}
                    <p className="small">Решение: <strong>{decision === undefined ? 'Отметка недоступна' : decision ?? 'Нет отметки'}</strong></p>
                    <button type="button" className="back" onClick={() => onOpen(cup.id)}>
                      {index === 0 ? 'Открыть первую чашку' : 'Открыть вторую чашку'}
                    </button>
                  </section>
                })}
              </div>
              {comparison.water && <p className="small" style={{ overflowWrap: 'anywhere' }}>
                <strong>Вода</strong> · А — {comparison.water.first} · Б — {comparison.water.second}
              </p>}
              <p className="small">Одной пробы мало, чтобы подтвердить, что повлияло на вкус.</p>
              {repeatB && onRepeat && (
                <button type="button" className="btn journal-repeat-b" onClick={() => setRepeatError(onRepeat(second, repeatB))}>
                  Повторить план Б
                </button>
              )}
              {repeatError && <p className="small" role="status">{repeatError}</p>}
              <div className="row" style={{ flexWrap: 'wrap' }}>
                {([first, second] as const).map((cup, index) =>
                  cup.method === 'v60' && repeatPlanFromLog(cup) && (
                    <a className="btn secondary" key={cup.id} href={formatRoute({ name: 'entry', id: cup.id, intent: 'dose-trial' })}>
                      Изменить один параметр · {index === 0 ? 'первая чашка' : 'вторая чашка'}
                    </a>
                  ))}
              </div>
              <details key={'details:' + pairKey} className="journal-comparison-details" open={expandedPair === pairKey}
                onToggle={event => {
                  const open = event.currentTarget.open
                  if (open !== (expandedPair === pairKey)) onExpandedPair?.(open ? pairKey : undefined)
                }}>
                <summary>Подробнее</summary>
                <table style={{ width: '100%', tableLayout: 'fixed', overflowWrap: 'anywhere', textAlign: 'start' }}>
                  <caption>Параметры и наблюдения</caption>
                  <thead><tr><th scope="col">Показатель</th><th scope="col">Первая чашка</th><th scope="col">Вторая чашка</th></tr></thead>
                  <tbody>
                    {comparison.rows.map(row => (
                      <tr key={row.label}>
                        <th scope="row" style={{ textAlign: 'start' }}>{row.label}{row.differs && <div className="small">Различается</div>}</th>
                        <td>{row.first ?? 'Нет данных'}</td><td>{row.second ?? 'Нет данных'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
              <SavedExtractionComparison key={'saved:' + JSON.stringify([first.id, second.id])} first={first} second={second}
                picked={picked} onPick={(index, recordId) => setPicked(prev =>
                  index === 0 ? [recordId, prev[1]] : [prev[0], recordId])} />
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
      {cards.map(({ log: l, confirmedRating, inSeries }) => (
        <div className="card library-record" key={l.id}>
          <button type="button" className="library-record-primary grow" onClick={() => onOpen(l.id)}>
            <span className="library-record-title">{l.title}{cupNumbers && ` · №${cupNumbers.get(l.id)}`}{confirmedRating !== undefined ? (
              <span className="stars" aria-label={`Оценка: ${confirmedRating} из 5`}> {stars(confirmedRating)}</span>
            ) : null}</span>
            {inSeries && <span className="meta">Серия V60 · {readDecision(l) ?? 'Нет вердикта'}</span>}
            {confirmedRating === undefined && (!inSeries || l.rating !== undefined) && (
              <span className="meta">{l.rating === undefined ? 'Оценка не поставлена'
                : Number.isInteger(l.rating) && l.rating >= 1 && l.rating <= 5
                  ? `Сохранённая оценка: ${l.rating}/5, источник не подтверждён`
                  : 'Сохранённая оценка требует проверки'}</span>
            )}
            <span className="meta">
              {[
                fmtDate(l.startedAt),
                l.beanName,
                supportsCupWater(l.method) && waterSnapshot(l.waterSnapshot)?.name,
                `${planValue(l, 'doseG', ' г') ?? 'Доза не указана'} → ${journalWeight(l)}`,
                Number.isFinite(l.durationS) && l.durationS >= 0 ? `По таймеру: ${fmt(l.durationS)}` : undefined,
              ].filter(Boolean).join(' · ')}
            </span>
          </button>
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
