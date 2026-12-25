import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { CuppingSession } from './types'
import { defectPoints, q, scoreFor } from './cupping/sca'
import { CUPPING_METHOD_LABEL } from './cupping/methodLabels'
import { SessionScoring } from './cupping/SessionScoring'
import {
  FORM_SPEC, SESSION_STEPS, bestValues, lotProgress, openingStep, rankLots, type SessionStep,
} from './cupping/sessionView'
import { fmt, plural } from './cupping/text'
import './cupping/legacySession.css'

/**
 * A ref callback for a scroll container: the container joins the tab order only while its
 * content is wider than it. Measured after every commit, so a changed table or a resized
 * viewport is caught without an extra render.
 */
function useScrollableRegion<T extends HTMLElement>() {
  // A stateful callback ref, because the region may mount long after its owner did.
  const [element, setElement] = useState<T | null>(null)
  useLayoutEffect(() => {
    if (!element) return
    const update = () => { element.tabIndex = element.scrollWidth > element.clientWidth + 1 ? 0 : -1 }
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  })
  return setElement
}

export function CuppingSessionView({ session, onChange, onBack }: {
  session: CuppingSession
  onChange: (s: CuppingSession) => void
  onBack: () => void
}) {
  const form = session.form
  const spec = FORM_SPEC[form]
  // A session opens where its data is: naming untouched lots, continuing, or the result.
  const [step, setStep] = useState<SessionStep>(() => openingStep(session.lots, form))
  const [lotId, setLotId] = useState<string | undefined>(() =>
    session.lots.find(lot => scoreFor(form, lot).status !== 'complete')?.id ?? session.lots[0]?.id)
  const heading = useRef<HTMLHeadingElement>(null)
  const headingId = useId()
  const panelId = useId()
  const stepped = useRef(false)
  // The comparison region joins the tab order only while it actually scrolls.
  const compareRef = useScrollableRegion<HTMLDivElement>()

  // Focus follows the user into the step they chose.
  useEffect(() => {
    if (!stepped.current) return
    stepped.current = false
    heading.current?.focus()
  }, [step])

  const lot = session.lots.find(item => item.id === lotId) ?? session.lots[0]
  if (!lot) return null

  const go = (next: SessionStep, target?: string) => {
    if (target) setLotId(target)
    if (next === step) { heading.current?.focus(); return }
    stepped.current = true
    setStep(next)
  }
  const renameLot = (id: string, name: string) =>
    onChange({ ...session, lots: session.lots.map(item => item.id === id ? { ...item, name } : item) })
  const openLot = () => session.lots.find(item => scoreFor(form, item).status !== 'complete')?.id

  const ranked = step === 'result' ? rankLots(session.lots, form) : []
  const complete = ranked.filter(row => row.score.status === 'complete')
  const bestTotal = complete.length ? complete[0].score.total : null
  const bestNames = complete.filter(row => row.score.total === bestTotal).map(row => row.lot.name).join(', ')
  const best = step === 'compare' ? bestValues(session.lots, spec.attrs) : {}
  // A leading value is only marked when at least two rated lots differ.
  const hasBest = Object.values(best).some(value => value !== null)
  const notes: Record<SessionStep, string> = {
    lots: `${session.lots.length} ${plural(session.lots.length, ['лот', 'лота', 'лотов'])} · назовите лоты для сравнения`,
    scores: lot.name,
    compare: hasBest ? 'лучшее значение шкалы выделено' : 'оценки лотов по шкалам',
    result: `оценено ${complete.length} из ${session.lots.length} ${plural(session.lots.length, ['лота', 'лотов', 'лотов'])}`,
  }

  const stepLabel = SESSION_STEPS.find(([id]) => id === step)?.[1]

  return (
    <div className="cupping-session">
      <button className="back" onClick={onBack}>← Каппинги</button>
      <h1>{session.title} <span className="meta">· {form.toUpperCase()}</span></h1>
      <div className="small" role="note">{CUPPING_METHOD_LABEL[form]}</div>

      <nav className="cp-steps" aria-label="Этапы каппинга">
        {SESSION_STEPS.map(([id, label], index) => <button type="button" key={id}
          aria-current={step === id ? 'step' : undefined} aria-controls={panelId}
          onClick={() => go(id)}><span className="n" aria-hidden="true">{index + 1}</span>{label}</button>)}
      </nav>

      <section className="cp-step" id={panelId} aria-labelledby={headingId}>
        <div className="cp-section-head">
          <h2 id={headingId} ref={heading} tabIndex={-1}>{stepLabel}</h2>
          <span className="cp-section-note">{notes[step]}</span>
        </div>

        {step === 'lots' && <>
          <ol className="cp-lot-list">
            {session.lots.map((item, index) => {
              const score = scoreFor(form, item)
              return <li key={item.id} className="cp-lot-row">
                <span className="cp-lot-index" aria-hidden="true">{index + 1}</span>
                <label className="cp-vh" htmlFor={`${panelId}-lot-${index}`}>Название лота {index + 1}</label>
                <input id={`${panelId}-lot-${index}`} value={item.name} maxLength={80}
                  onChange={event => renameLot(item.id, event.target.value)}
                  onBlur={() => { if (!item.name.trim()) renameLot(item.id, `Лот ${index + 1}`) }} />
                <span className="cp-lot-progress" data-complete={score.status === 'complete'}>
                  {score.total !== null ? <><strong>{fmt(score.total)}</strong> · оценён полностью</> : lotProgress(score)}
                </span>
              </li>
            })}
          </ol>
          <div className="cp-step-actions">
            <button type="button" className="cp-btn cp-btn--primary" onClick={() => go('scores', openLot())}>К оценкам</button>
          </div>
        </>}

        {step === 'scores' && <SessionScoring session={session} lot={lot} onChange={onChange} onStep={go} />}

        {step === 'compare' && <>
          <div className="cp-scroll" role="region" aria-label="Таблица сравнения лотов" ref={compareRef}>
            <table className="cp-compare">
              <caption className="cp-vh">Лоты по шкалам качества, чашкам, дефектам и итогу</caption>
              <thead><tr>
                <th scope="col">Шкала</th>
                {session.lots.map(item => <th scope="col" key={item.id}>{item.name}</th>)}
              </tr></thead>
              <tbody>
                {spec.attrs.map(attribute => <tr key={attribute.key}>
                  <th scope="row">{attribute.label}</th>
                  {session.lots.map(item => {
                    const value = item.quality[attribute.key]
                    return <td key={item.id} className={value !== null && value !== undefined && value === best[attribute.key] ? 'cp-best' : undefined}>
                      {typeof value === 'number' ? fmt(value) : '—'}
                    </td>
                  })}
                </tr>)}
                <tr className="cp-compare-part">
                  <th scope="row">Чашки</th>
                  {session.lots.map(item => { const s = scoreFor(form, item)
                    return <td key={item.id}>{s.cups !== null ? fmt(s.cups) : `${s.cupsDone}/${s.cupsRequired}`}</td> })}
                </tr>
                <tr className="cp-compare-part">
                  <th scope="row">Дефекты</th>
                  {session.lots.map(item => { const defects = scoreFor(form, item).defects
                    return <td key={item.id}>{defects > 0 ? '−' + q(defects) : '0'}</td> })}
                </tr>
                <tr className="cp-compare-total">
                  <th scope="row">Итог</th>
                  {session.lots.map(item => { const total = scoreFor(form, item).total
                    return <td key={item.id}>{total !== null ? fmt(total) : '—'}</td> })}
                </tr>
              </tbody>
            </table>
          </div>
          <div className="cp-step-actions">
            <button type="button" className="cp-btn cp-btn--primary" onClick={() => go('result')}>К итогу</button>
          </div>
        </>}

        {step === 'result' && <>
          {bestTotal !== null
            ? <p className="cp-result-line">Лучший лот: <strong>{fmt(bestTotal)}</strong><span>{bestNames}</span></p>
            : <p className="cp-progress">Пока нет лота с итоговым баллом.</p>}
          <ol className="cp-ranking cp-panel">
            {ranked.map(row => {
              const { lot: item, score } = row
              // Complete lots lead the list, so their position there is their rank.
              const rank = complete.indexOf(row) + 1
              return <li key={item.id} className="cp-rank-row" data-complete={rank > 0}>
                <span className="cp-rank" aria-hidden="true">{rank > 0 ? rank : '—'}</span>
                <div className="cp-rank-main">
                  <span className="cp-rank-name">{item.name}</span>
                  {rank > 0 ? <span className="cp-rank-score">{fmt(score.total!)}</span>
                    : <span className="cp-rank-progress">{lotProgress(score)}</span>}
                </div>
                {rank === 0 && <button type="button" className="cp-btn"
                  onClick={() => go('scores', item.id)}>{score.status === 'legacy-review' ? 'Проверить' : 'Оценить'}</button>}
              </li>
            })}
          </ol>
          <details className="cp-details">
            <summary>Состав балла и заметки</summary>
            <dl className="cp-breakdown">
              {ranked.map(({ lot: item, score }) => <div key={item.id}>
                <dt>{item.name}</dt>
                <dd>
                  {score.status === 'complete'
                    ? `качество ${fmt(score.quality!)} из ${spec.maxQuality} · чашки ${fmt(score.cups!)} из ${spec.maxCups} · дефекты −${q(score.defects)}`
                    : lotProgress(score)}
                  {item.defects.length > 0 && <ul>
                    {item.defects.map(d => <li key={d.id}>{d.type === 'fault' ? 'Fault' : 'Taint'} · интенсивность {d.intensity} · чашек {d.cups} · −{q(defectPoints(d))}</li>)}
                  </ul>}
                  {item.notes?.trim() && <p>{item.notes}</p>}
                </dd>
              </div>)}
            </dl>
          </details>
        </>}
      </section>
    </div>
  )
}
