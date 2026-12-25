import { useMemo, useRef, useState } from 'react'
import { sameGrindWitness, type GrindCheck, type GrindProfileWitness } from './store'
import { checkView, compareChecks } from './compare'
import type { GrindCheckView, GrindComparison } from './compare'
import { SIZE_LABEL } from '../grinders/size'
import { findGrinder } from '../grinders/catalog'

const day = (at: number) => new Date(at).toLocaleDateString('ru-RU')
const settingOf = (v: GrindCheckView) => v.setting === undefined ? 'настройка не указана' : `настройка ${v.setting}`
const grinderOf = (v: GrindCheckView) => v.grinderId ? (findGrinder(v.grinderId)?.label ?? v.grinderId) : 'не указана'
const signed = (n: number) => `${n > 0 ? '+' : ''}${n}`

function Side({ view, title }: { view: GrindCheckView; title: string }) {
  return (
    <div className="grind-compare-side">
      <h3>{title}</h3>
      <p className="small">{day(view.at)} · {view.methodLabel}</p>
      <p>{view.measured}</p>
      <p className="small">{settingOf(view)} · кофемолка: {grinderOf(view)}</p>
      <p className="small">Крупность: {SIZE_LABEL[view.size]} · частиц: {view.n}</p>
      {view.warnings.length > 0 && (
        <ul className="small grind-compare-list">{view.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
      )}
      {view.missing.length > 0 && <p className="small">Не записано: {view.missing.join(', ')}</p>}
    </div>
  )
}

function Changed({ comparison }: { comparison: GrindComparison }) {
  const { settingChange, d50Change } = comparison
  return (
    <>
      {!comparison.comparable && comparison.incomparableReason && (
        <p className="small" role="note">{comparison.incomparableReason}</p>
      )}
      {settingChange && (
        <p className="small">{settingChange.delta === 0
          ? `Настройка не менялась (${settingChange.from}).`
          : `Настройка: ${settingChange.from} → ${settingChange.to} (${signed(settingChange.delta)}).`}</p>
      )}
      {d50Change && (
        <p className="small">{d50Change.basis === 'photo'
          ? `Оценка D50: ≈ ${Math.round(d50Change.from)} → ≈ ${Math.round(d50Change.to)} мкм (Δ ≈ ${signed(Math.round(d50Change.delta))} мкм).`
          : `Сырая оценка камеры: ≈ ${Math.round(d50Change.from)} → ≈ ${Math.round(d50Change.to)} мкм (Δ ≈ ${signed(Math.round(d50Change.delta))} мкм) — до поправки.`}</p>
      )}
      {comparison.notes.length > 0 && (
        <ul className="small grind-compare-list">{comparison.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
      )}
    </>
  )
}

/* История замеров и сравнение двух выбранных. Считает только факты, «идеальную» настройку не выводит. */
export function GrindHistory({ checks, onDeleteCheck, hasCurve, witness }: {
  checks: GrindCheck[]
  onDeleteCheck: (id: string) => void
  hasCurve: boolean
  witness?: GrindProfileWitness
}) {
  const [picked, setPicked] = useState<string[]>([])
  const headingRef = useRef<HTMLHeadingElement>(null)
  /* После удаления/очистки нажатая кнопка исчезает: возвращаем фокус на заголовок секции, а не на body. */
  const focusHeading = () => headingRef.current?.focus()
  const rows = useMemo(() => [...checks].sort((a, b) => b.at - a.at).slice(0, 200), [checks])
  const ids = new Set(rows.map(c => c.id))
  const chosen = picked.filter(id => ids.has(id))
  const a = rows.find(c => c.id === chosen[0])
  const b = rows.find(c => c.id === chosen[1])
  const comparison = chosen.length === 2 && a && b ? compareChecks(a, b) : null

  const toggle = (id: string) => setPicked(p => {
    const live = p.filter(x => ids.has(x))
    if (live.includes(id)) return live.filter(x => x !== id)
    return live.length >= 2 ? live : [...live, id]
  })

  const remove = (id: string) => {
    if (!window.confirm('Удалить этот замер?')) return
    setPicked(p => p.filter(x => x !== id))
    onDeleteCheck(id)
    focusHeading()
  }

  return (
    <section className="grind-history" aria-label="История замеров">
      <h2 ref={headingRef} tabIndex={-1}>История замеров</h2>
      <p className="small">{hasCurve
        ? 'Для совета по настройке используются прошлые замеры на этом физическом профиле.'
        : 'Чтобы уточнить совет по настройке, сделай замеры на двух разных настройках.'}</p>

      {rows.length === 0 ? (
        <p className="small">Замеров пока нет. Сделай первый замер — он появится здесь.</p>
      ) : (
        <>
          <p className="small" role="status">{chosen.length === 2
            ? 'Сними выбор с одного из двух, чтобы выбрать другой.'
            : 'Отметь два замера, чтобы увидеть, что изменилось.'}</p>
          <ul className="grind-history-list">
            {rows.map(c => {
              const view = checkView(c)
              const on = chosen.includes(c.id)
              const blocked = chosen.length === 2 && !on
              const label = `настройка ${c.setting ?? 'не указана'}, ${day(c.at)}`
              // Visible text must stay inside the accessible name (axe: label-content-name-mismatch).
              const pickLabel = `${on ? 'Выбрано' : 'Сравнить'}: ${label}`
              return (
                <li key={c.id} className="grind-history-row" data-check-id={c.id}>
                  <div className="grind-history-facts">
                    <div>{day(c.at)} · {view.methodLabel}</div>
                    <div>{settingOf(view)} · {view.measured}</div>
                    <div className="meta">{sameGrindWitness(c.grinderProfile, witness) ? `Этот физический профиль: ${c.grinderProfile?.label}` : c.grinderProfile
                      ? `Справочно · другой профиль: ${c.grinderProfile.label}` : 'Справочно · физический профиль не подтверждён'}</div>
                    <div className="meta">Крупность: {SIZE_LABEL[c.size]}
                      {view.warnings.length > 0 && ` · предупреждений: ${view.warnings.length}`}</div>
                    {view.missing.length > 0 && <div className="meta">Не записано: {view.missing.join(', ')}</div>}
                  </div>
                  <button type="button" className={'chip grind-history-pick' + (on ? ' on' : '')}
                    aria-pressed={on} disabled={blocked}
                    aria-label={pickLabel}
                    onClick={() => toggle(c.id)}>{on ? 'Выбрано' : 'Сравнить'}</button>
                  <button type="button" className="x" aria-label={`Удалить замер: ${label}`}
                    onClick={() => remove(c.id)}>×</button>
                </li>
              )
            })}
          </ul>
        </>
      )}

      {comparison && (
        <section className="grind-compare" aria-label="Сравнение замеров">
          <h2>Сравнение замеров</h2>
          <div className="grind-compare-sides">
            <Side view={comparison.a} title="Замер A" />
            <Side view={comparison.b} title="Замер B" />
          </div>

          <h3>Что изменилось</h3>
          <Changed comparison={comparison} />

          <h3>Чего не хватает</h3>
          {comparison.missing.length === 0
            ? <p className="small">Недостающих полей нет.</p>
            : <ul className="small grind-compare-list">{comparison.missing.map((m, i) => <li key={i}>{m}</li>)}</ul>}

          <h3>Предупреждения</h3>
          {comparison.a.warnings.length + comparison.b.warnings.length === 0
            ? <p className="small">Предупреждений нет.</p>
            : <ul className="small grind-compare-list">
              {comparison.a.warnings.map((w, i) => <li key={`a${i}`}>A: {w}</li>)}
              {comparison.b.warnings.map((w, i) => <li key={`b${i}`}>B: {w}</li>)}
            </ul>}

          <button type="button" className="btn secondary" onClick={() => { setPicked([]); focusHeading() }}>Очистить сравнение</button>
        </section>
      )}
    </section>
  )
}
