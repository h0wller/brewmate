// The "Итог" view of a CVA probe: both assessments read back at a glance.
import { useId, type CSSProperties } from 'react'
import './cuppingPrimitives.css'
import { affectiveScore, CVA_SECTIONS, type CvaRecord } from './cva'
import { CVA_DESCRIPTOR_GROUPS } from './cvaDescriptors'
import { affectiveGaps, cupReviewLine, descriptiveProgress } from './cvaResultText'

const QUALITY = [...CVA_SECTIONS, 'Общее впечатление']

function Bar({ label, min, max, value, outOf }: { label: string; min: number; max: number; value: number | null; outOf: number }) {
  const rated = typeof value === 'number'
  const percent = rated ? Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100)) : 0
  return <div className="cp-bar" data-rated={rated}>
    <span className="cp-bar-label">{label}</span>
    <span className="cp-bar-track" aria-hidden="true">
      <span className="cp-bar-fill" style={{ inlineSize: `${Math.round(percent * 10) / 10}%` } as CSSProperties} />
    </span>
    <span className="cp-bar-value">{rated ? value.toLocaleString('ru-RU') : '—'}{rated && <span className="cp-vh"> из {outOf}</span>}</span>
  </div>
}

export function CvaSummary({ draft }: { draft: CvaRecord }) {
  const id = useId()
  const score = affectiveScore(draft)
  const cups = cupReviewLine(draft)
  const freeText = [
    ...CVA_SECTIONS.map((section, index) => draft.descriptors[index].trim() ? [section, draft.descriptors[index].trim()] : null),
    draft.descriptiveNotes.trim() ? ['Заметки к описанию', draft.descriptiveNotes.trim()] : null,
    draft.affectiveNotes.trim() ? ['Заметки к качеству', draft.affectiveNotes.trim()] : null,
  ].filter((entry): entry is string[] => entry !== null)
  return <div className="cva-summary">
    <section className="cp-section cva-summary-part" aria-labelledby={id + '-quality'}>
      <div className="cp-section-head">
        <h3 id={id + '-quality'}>Впечатление о качестве</h3>
        <span className="cp-section-note">шкалы 1–9</span>
      </div>
      {score === null
        ? <p role="status" className="cp-gaps">Итог пока не рассчитан: {affectiveGaps(draft).join(', ')}.</p>
        : <p className="cp-result-line">Итог SCA-104: <strong>{score.toLocaleString('ru-RU')}</strong></p>}
      <div className="cp-rows">{QUALITY.map((section, index) =>
        <Bar key={section} label={section} min={1} max={9} outOf={9} value={draft.quality[index]} />)}</div>
      {cups && <p className="small cva-summary-line">{cups}</p>}
    </section>
    <section className="cp-section cva-summary-part" aria-labelledby={id + '-descriptive'}>
      <div className="cp-section-head">
        <h3 id={id + '-descriptive'}>Описание чашки</h3>
        <span className="cp-section-note">{descriptiveProgress(draft)}{draft.roast.trim() ? ` · обжарка: ${draft.roast.trim()}` : ''}</span>
      </div>
      <div className="cp-rows">{CVA_SECTIONS.map((section, index) =>
        <Bar key={section} label={section} min={0} max={15} outOf={15} value={draft.intensity[index]} />)}</div>
      {CVA_DESCRIPTOR_GROUPS.map((group, index) => draft.tags[index].length > 0 &&
        <p key={group.title} className="small cva-summary-line"><strong>{group.title}:</strong> {draft.tags[index].join(', ')}</p>)}
    </section>
    {freeText.length > 0 && <details className="cva-summary-notes">
      <summary>Свои описания и заметки</summary>
      <dl>{freeText.map(([term, text]) => <div key={term}><dt>{term}</dt><dd>{text}</dd></div>)}</dl>
    </details>}
  </div>
}
