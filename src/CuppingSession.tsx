import { useState } from 'react'
import type { CuppingLot, CuppingSession, Defect } from './types'
import {
  COE_ATTRS, CUP_ATTRS, QUALITY_ATTRS,
  confirmLegacyLot, defectPoints, q, removeLotDefect, scoreFor, updateLotDefect,
} from './cupping/sca'
import { CUPPING_METHOD_LABEL } from './cupping/methodLabels'
import { uid } from './storage'
import './cupping/legacySession.css'

export function CuppingSessionView({ session, onChange, onBack }: {
  session: CuppingSession
  onChange: (s: CuppingSession) => void
  onBack: () => void
}) {
  const isCoe = session.form === 'coe'
  const attrs = isCoe ? COE_ATTRS : QUALITY_ATTRS
  const step = isCoe ? 0.5 : 0.25
  const minQ = isCoe ? 0 : 6
  const maxQ = isCoe ? 90 : 70
  const maxCups = isCoe ? 10 : 30
  const cupAttrs = isCoe ? CUP_ATTRS.filter(c => c.key === 'uniformity') : CUP_ATTRS

  const [lotId, setLotId] = useState(session.lots[0].id)
  const lot = session.lots.find(l => l.id === lotId) ?? session.lots[0]
  if (!lot) return null

  const update = (patch: Partial<CuppingLot>) =>
    onChange({ ...session, lots: session.lots.map(l => l.id === lot.id ? { ...l, ...patch } : l) })

  const s = scoreFor(session.form, lot)

  const setQ = (k: string, v: number) =>
    update({ quality: { ...lot.quality, [k]: Math.min(10, Math.max(minQ, v)) } })

  const adjustQ = (k: string, direction: -1 | 1) => {
    const current = lot.quality[k]
    const next = current === null || current === undefined
      ? (direction < 0 ? minQ : minQ + step)
      : current + direction * step
    setQ(k, next)
  }

  const toggleCup = (k: 'sweetness' | 'uniformity' | 'clean', i: number) => {
    const arr = [...lot.cups[k]]
    arr[i] = arr[i] === null ? true : arr[i] === true ? false : null
    update({ cups: { ...lot.cups, [k]: arr } })
  }

  const setDef = (id: string, patch: Partial<Omit<Defect, 'id'>>) =>
    onChange({ ...session, lots: session.lots.map(item => item.id === lot.id ? updateLotDefect(lot, id, patch) : item) })

  return (
    <div className="cupping-session">
      <button className="back" onClick={onBack}>← Каппинги</button>
      <h1>{session.title} <span className="meta">· {session.form.toUpperCase()}</span></h1>
      <div className="small" role="note" style={{ margin: '0 0 12px' }}>
        {CUPPING_METHOD_LABEL[session.form]}
      </div>

      <div className="lotChips">
        {session.lots.map(l => {
          const lotScore = scoreFor(session.form, l)
          const label = lotScore.total !== null
            ? q(lotScore.total)
            : lotScore.status === 'legacy-review' ? 'проверить старую оценку' : 'не оценён'
          return (
            <button key={l.id} className={'chip' + (l.id === lot.id ? ' on' : '')} onClick={() => setLotId(l.id)}>
              {l.name} · {label}
            </button>
          )
        })}
      </div>

      <div className="scoreBig">{s.total === null ? '—' : q(s.total)}</div>
      {s.status === 'legacy-review' ? (
        <div className="card" style={{ display: 'block', cursor: 'default', marginBottom: 12 }}>
          <strong>Старая сессия — нужна проверка</strong>
          <p className="small">Старая форма не сохраняла, какие оценки и чашки вы проверили. Значения 7 и отмеченные чашки могли быть подставлены автоматически. Просмотрите оценки, статус каждой чашки и список дефектов ниже. Подтверждение отмечает старую оценку и проверку дефектов как просмотренные; отсутствующие оценки сохранят прежний fallback 7.</p>
          <button className="btn secondary" onClick={() => update(confirmLegacyLot(lot))}>
            Подтвердить, что лот проверен
          </button>
        </div>
      ) : s.status === 'incomplete' ? (
        <div className="small" style={{ textAlign: 'center', margin: '0 0 12px' }}>
          Заполнено: оценки {s.qualityDone}/{s.qualityRequired} · проверки чашек {s.cupsDone}/{s.cupsRequired} · дефекты {s.defectsReviewed ? 'проверены' : 'не проверены'}. Итог появится после заполнения всех полей.
        </div>
      ) : null}
      <div className="small" style={{ textAlign: 'center', margin: '0 0 12px' }}>
        качество {s.quality === null ? '—' : q(s.quality)}/{maxQ} · чашки {s.cups === null ? '—' : q(s.cups)}/{maxCups} · дефекты −{q(s.defects)}
      </div>

      {attrs.map(a => {
        const value = lot.quality[a.key]
        return (
          <div className="attrRow" key={a.key}>
            <span className="lbl">{a.label}</span>
            <div className="stepper">
              <button aria-label={`${a.label}: меньше`} onClick={() => adjustQ(a.key, -1)}>−</button>
              <span className="val">{value === null || value === undefined ? '—' : q(value)}</span>
              <button aria-label={`${a.label}: больше`} onClick={() => adjustQ(a.key, 1)}>+</button>
            </div>
          </div>
        )
      })}

      <div className="small">По чашкам · 2 балла за чашку</div>
      {cupAttrs.map(c => (
        <div className="attrRow cupping-cup-row" key={c.key}>
          <span className="lbl">{c.label}</span>
          <div className="cups">
            {lot.cups[c.key].map((on, i) => (
              <button key={i} className={'cupBtn' + (on === true ? ' on' : on === false ? ' off' : '')}
                style={on === null ? { outline: '1px dashed currentColor' } : on === false ? { opacity: 0.55, textDecoration: 'line-through' } : undefined}
                aria-pressed={on === true}
                aria-label={`${c.label}: чашка ${i + 1}, ${on === null ? 'не оценена' : on ? 'зачёт' : 'не зачёт'}`}
                onClick={() => toggleCup(c.key, i)}>
                {i + 1}
              </button>
            ))}
          </div>
        </div>
      ))}

      <div className="small">Дефекты · интенсивность (1–3) × чашки × тип (taint ×1, fault ×2)</div>
      <button className={'chip' + (lot.defectsReviewed ? ' on' : '')} aria-pressed={lot.defectsReviewed === true}
        onClick={() => update({ defectsReviewed: !lot.defectsReviewed })}>
        {lot.defectsReviewed
          ? 'Дефекты проверены'
          : lot.defects.length ? 'Подтвердить список дефектов' : 'Подтвердить: дефектов нет'}
      </button>
      {lot.defects.map((d, index) => (
        <div className="attrRow cupping-defect" key={d.id} role="group" aria-label={`Дефект ${index + 1}`}>
          <div className="cupping-defect-header">
            <button className={'chip' + (d.type === 'fault' ? ' fault' : '')}
              onClick={() => setDef(d.id, { type: d.type === 'taint' ? 'fault' : 'taint' })}>
              {d.type === 'taint' ? 'Taint' : 'Fault'}
            </button>
            <span className="cupping-defect-penalty">Штраф <span>−{q(defectPoints(d))}</span></span>
            <button className="x" aria-label="Удалить дефект"
              onClick={() => onChange({ ...session, lots: session.lots.map(item => item.id === lot.id ? removeLotDefect(lot, d.id) : item) })}>×</button>
          </div>
          <div className="cupping-defect-field">
            <span className="lbl">Интенсивность</span>
            <div className="stepper">
              <button aria-label="Интенсивность: меньше" onClick={() => setDef(d.id, { intensity: Math.max(1, d.intensity - 1) })}>−</button>
              <span className="val">{d.intensity}</span>
              <button aria-label="Интенсивность: больше" onClick={() => setDef(d.id, { intensity: Math.min(3, d.intensity + 1) })}>+</button>
            </div>
          </div>
          <div className="cupping-defect-field">
            <span className="lbl">Чашек с дефектом</span>
            <div className="stepper">
              <button aria-label="Чашек с дефектом: меньше" onClick={() => setDef(d.id, { cups: Math.max(1, d.cups - 1) })}>−</button>
              <span className="val">{d.cups}</span>
              <button aria-label="Чашек с дефектом: больше" onClick={() => setDef(d.id, { cups: Math.min(5, d.cups + 1) })}>+</button>
            </div>
          </div>
        </div>
      ))}
      <button className="btn secondary"
        onClick={() => update({ defects: [...lot.defects, { id: uid(), type: 'taint', intensity: 2, cups: 1 }], defectsReviewed: false })}>
        + Дефект
      </button>

      <div className="small">Заметки</div>
      <textarea value={lot.notes ?? ''} onChange={e => update({ notes: e.target.value })}
        placeholder="Заметки по лоту…" />
    </div>
  )
}