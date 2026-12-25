// The scoring step of a classic or CoE session: one lot at a time.
import { useId } from 'react'
import type { CuppingLot, CuppingSession, Defect } from '../types'
import { confirmLegacyLot, defectPoints, q, removeLotDefect, scoreFor, updateLotDefect } from './sca'
import { uid } from '../storage'
import { ScaleField } from './ScaleField'
import { FORM_SPEC, lotTabState, type SessionStep } from './sessionView'
import { fmt } from './text'

const CUP_STATES = ['не оценена', 'зачёт', 'не зачёт'] as const

export function SessionScoring({ session, lot, onChange, onStep }: {
  session: CuppingSession
  lot: CuppingLot
  onChange: (s: CuppingSession) => void
  /** Opens another step, optionally on a given lot. */
  onStep: (step: SessionStep, lotId?: string) => void
}) {
  const form = session.form
  const spec = FORM_SPEC[form]
  const qualityId = useId(), cupsId = useId(), defectsId = useId(), notesId = useId(), scaleHintId = useId(), lotsId = useId()
  const s = scoreFor(form, lot)

  const update = (patch: Partial<CuppingLot>) =>
    onChange({ ...session, lots: session.lots.map(l => l.id === lot.id ? { ...l, ...patch } : l) })

  const setQuality = (key: string, value: number | null) =>
    update({ quality: { ...lot.quality, [key]: value === null ? null : Math.min(spec.max, Math.max(spec.min, value)) } })

  // One tap steps the cup on: unrated → pass → fail → unrated.
  const toggleCup = (key: 'sweetness' | 'uniformity' | 'clean', i: number) => {
    const states = [...lot.cups[key]]
    const current = states[i] === null ? 0 : states[i] === true ? 1 : 2
    states[i] = [null, true, false][current + 1] ?? null
    update({ cups: { ...lot.cups, [key]: states } })
  }

  const setDef = (id: string, patch: Partial<Omit<Defect, 'id'>>) =>
    onChange({ ...session, lots: session.lots.map(item => item.id === lot.id ? updateLotDefect(lot, id, patch) : item) })
  const removeDef = (id: string) =>
    onChange({ ...session, lots: session.lots.map(item => item.id === lot.id ? removeLotDefect(lot, id) : item) })

  const scores = session.lots.map(item => ({ item, score: scoreFor(form, item) }))
  const scaleHint = `Шкала от ${spec.min} до ${spec.max} с шагом ${fmt(spec.step)}`

  return <>
    <div className="cp-lot-tabs" role="group" aria-label="Лот для оценки">
      {scores.map(({ item, score }) => <button type="button" key={item.id}
        className={'cp-lot-tab' + (item.id === lot.id ? ' on' : '')} data-complete={score.status === 'complete'}
        aria-pressed={item.id === lot.id} onClick={() => onStep('scores', item.id)}>
        <span className="cp-lot-tab-name">{item.name}</span>
        <span className="cp-lot-tab-state">{lotTabState(score)}</span>
      </button>)}
    </div>

    <div className="cp-score-head" data-complete={s.status === 'complete'}>
      {s.status === 'legacy-review' ? <div className="card cp-legacy">
        <strong>Старая сессия — нужна проверка</strong>
        <p className="small">Старая форма не сохраняла, какие оценки и чашки вы проверили. Значения 7 и отмеченные чашки могли быть подставлены автоматически. Просмотрите оценки, статус каждой чашки и список дефектов ниже. Подтверждение отмечает старую оценку и проверку дефектов как просмотренные; отсутствующие оценки сохранят прежний fallback 7.</p>
        <button type="button" className="btn secondary" onClick={() => update(confirmLegacyLot(lot))}>Подтвердить, что лот проверен</button>
      </div> : s.status === 'complete'
        ? <p className="cp-result-line">Итог: <strong>{fmt(s.total!)}</strong>
          <span className="cp-score-parts">качество {fmt(s.quality!)}/{spec.maxQuality} · чашки {fmt(s.cups!)}/{spec.maxCups} · дефекты −{q(s.defects)}</span>
        </p>
        : <p className="cp-progress">Заполнено: оценки {s.qualityDone}/{s.qualityRequired} · проверки чашек {s.cupsDone}/{s.cupsRequired} · дефекты {s.defectsReviewed ? 'проверены' : 'не проверены'}</p>}
    </div>

    <section className="cp-section" aria-labelledby={qualityId}>
      <div className="cp-section-head">
        <h3 id={qualityId}>Качество</h3>
        <span className="cp-section-note" id={scaleHintId}>{spec.min}–{spec.max} · шаг {fmt(spec.step)}</span>
      </div>
      <div className="cp-panel cp-rows cp-scale-list">
        {spec.attrs.map(attribute => <ScaleField key={attribute.key} label={attribute.label} hint={scaleHint}
          min={spec.min} max={spec.max} step={spec.step}
          value={lot.quality[attribute.key] ?? null} onChange={value => setQuality(attribute.key, value)} />)}
      </div>
    </section>

    <section className="cp-section" aria-labelledby={cupsId}>
      <div className="cp-section-head">
        <h3 id={cupsId}>Чашки</h3>
        <span className="cp-section-note">2 балла за зачёт</span>
      </div>
      <p className="cp-help" id={`${cupsId}-help`}>Нажатие: зачёт → не зачёт → сброс.</p>
      <div className="cp-panel cp-cup-rows">
        <div className="cp-cup-head" aria-hidden="true"><span>{[1, 2, 3, 4, 5].map(n => <span key={n}>{n}</span>)}</span></div>
        {spec.cupAttrs.map(cup => <div className="cp-cup-row" key={cup.key}>
          <span className="cp-cup-label" id={`${lotsId}-${cup.key}`}>{cup.label}</span>
          <span className="cups" role="group" aria-labelledby={`${lotsId}-${cup.key}`}>
            {lot.cups[cup.key].map((on, i) => <button type="button" key={i}
              className="cp-cup" data-state={on === true ? 'pass' : on === false ? 'fail' : 'none'}
              aria-pressed={on === true}
              aria-label={`${cup.label}: чашка ${i + 1}, ${CUP_STATES[on === null ? 0 : on === true ? 1 : 2]}`}
              onClick={() => toggleCup(cup.key, i)}>
              <span aria-hidden="true">{i + 1}</span>
              {on === false && <span className="cp-cup-x" aria-hidden="true">×</span>}
            </button>)}
          </span>
        </div>)}
      </div>
    </section>

    <section className="cp-section" aria-labelledby={defectsId}>
      <div className="cp-section-head">
        <h3 id={defectsId}>Дефекты</h3>
        <span className="cp-section-note">taint ×1 · fault ×2</span>
      </div>
      <p className="cp-help" id={`${defectsId}-help`}>Штраф = интенсивность × чашки с дефектом × тип.</p>
      <div className="cp-panel cp-defects">
        <button type="button" className="cp-check" aria-pressed={lot.defectsReviewed === true}
          onClick={() => update({ defectsReviewed: !lot.defectsReviewed })}>
          {lot.defectsReviewed ? 'Дефекты проверены'
            : lot.defects.length ? 'Подтвердить список дефектов' : 'Подтвердить: дефектов нет'}
        </button>
        {lot.defects.map((d, index) => {
          const name = `defect-${d.id}`
          return <div className="attrRow cupping-defect cp-defect" key={d.id} role="group" aria-label={`Дефект ${index + 1}`}>
            <div className="cp-defect-head">
              <div className="cp-defect-main">
                <span className="cp-seg" role="radiogroup" aria-label="Тип">
                  {(['taint', 'fault'] as const).map(type => <label key={type} className="cp-seg-opt">
                    <input type="radio" className="cp-vh" name={name + '-type'} value={type} checked={d.type === type}
                      onChange={() => setDef(d.id, { type })} />
                    {type === 'taint' ? 'Taint' : 'Fault'}
                  </label>)}
                </span>
                <span className="cp-defect-penalty">Штраф <strong>−{q(defectPoints(d))}</strong></span>
              </div>
              <button type="button" className="x cp-defect-remove" aria-label="Удалить дефект" onClick={() => removeDef(d.id)}>×</button>
            </div>
            <div className="cp-defect-field">
              <span className="cp-defect-label" id={name + '-intensity'}>Интенсивность</span>
              <span className="cp-seg" role="radiogroup" aria-labelledby={name + '-intensity'}>
                {[1, 2, 3].map(n => <label key={n} className="cp-seg-opt">
                  <input type="radio" className="cp-vh" name={name + '-intensity'} value={n} checked={d.intensity === n}
                    onChange={() => setDef(d.id, { intensity: n })} />{n}
                </label>)}
              </span>
            </div>
            <div className="cp-defect-field">
              <span className="cp-defect-label" id={name + '-cups'}>Чашек с дефектом</span>
              <span className="cp-seg" role="radiogroup" aria-labelledby={name + '-cups'}>
                {[1, 2, 3, 4, 5].map(n => <label key={n} className="cp-seg-opt">
                  <input type="radio" className="cp-vh" name={name + '-cups'} value={n} checked={d.cups === n}
                    onChange={() => setDef(d.id, { cups: n })} />{n}
                </label>)}
              </span>
            </div>
          </div>
        })}
        <button type="button" className="cp-btn cp-defect-add"
          onClick={() => update({ defects: [...lot.defects, { id: uid(), type: 'taint', intensity: 2, cups: 1 }], defectsReviewed: false })}>
          + Дефект
        </button>
      </div>
    </section>

    <section className="cp-section" aria-labelledby={notesId}>
      <div className="cp-section-head"><h3 id={notesId}>Заметки</h3></div>
      <textarea value={lot.notes ?? ''} aria-labelledby={notesId} placeholder="Заметки по лоту…"
        onChange={e => update({ notes: e.target.value })} />
    </section>

    <div className="cp-step-actions">
      <button type="button" className="cp-btn cp-btn--primary" onClick={() => onStep('compare')}>К сравнению</button>
    </div>
  </>
}
