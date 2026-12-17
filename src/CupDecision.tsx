import { useEffect, useRef, useState } from 'react'
import type { BrewLog, Recipe } from './types'
import type { RepeatPlan } from './brewlog/repeatPlan'
import { decisions, doseTrial, linkSource, readDecision, saveDecision, trialSource, type Decision } from './brewlog/cupDecision'
import { compareCups } from './brewlog/compare'
import { ExtractionComparison } from './extraction/ExtractionComparison'
import { canRepeatStoredPlan, loadRecipeListSnapshot, uid } from './storage'
import './cupDecision.css'

export function CupDecision({ log, history, plan, onMakeTrial, onSave, resumeTrial, doseTrialIntent = false }: {
  log: BrewLog
  history: BrewLog[]
  plan: RepeatPlan
  doseTrialIntent?: boolean
  resumeTrial?: { dose: number; open: () => boolean }
  onMakeTrial: (recipe: Recipe) => void
  onSave: () => void
}) {
  const [decision, setDecision] = useState(() => readDecision(log))
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (!doseTrialIntent) return
    heading.current?.focus({ preventScroll: true })
    heading.current?.scrollIntoView({ block: 'center', inline: 'nearest' })
  }, [doseTrialIntent])
  const mayChangeDose = (choice: Decision | null | undefined) => choice === 'Доработать' ||
    (doseTrialIntent && choice !== 'Не повторять' && choice !== undefined)
  const source = trialSource(log, history)
  const comparison = source && compareCups(source, log)
  const dose = /^\d+(?:[.,]\d+)?$/.test(draft.trim()) ? Number(draft.replace(',', '.')) : NaN
  const valid = Number.isFinite(dose) && dose > 0 && dose !== plan.doseG

  function choose(option: Decision) {
    const next = option === decision ? null : option
    if (decision === undefined || !saveDecision(log, decision, next)) {
      setError('Не удалось сохранить выбор. Проверьте хранилище и заново откройте чашку.')
      return
    }
    setDecision(next)
    setError('')
  }

  function startTrial() {
    const recipe = doseTrial(plan, dose, uid(), Date.now())
    if (!recipe) return
    const current = readDecision(log)
    if (!mayChangeDose(current)) {
      setDecision(current)
      setError('Проба не создана. Проверьте текущий выбор для этой чашки.')
      return
    }
    if (!canRepeatStoredPlan(log)) {
      setError('Исходная чашка изменилась или удалена. Обновите журнал перед новой пробой.')
      return
    }
    const unlink = linkSource(recipe.id, log)
    if (!unlink) {
      setError('Не удалось связать пробу с чашкой. Проверьте свободное место на устройстве.')
      return
    }
    setError('')
    // The existing synchronous save callback returns void. Confirm that this
    // specific new recipe reached storage before retaining the local link.
    try {
      onMakeTrial(recipe)
    } finally {
      const saved = loadRecipeListSnapshot().recipes.some(row =>
        row.id === recipe.id && row.createdAt === recipe.createdAt)
      if (!saved) {
        unlink()
        setError('Проба не сохранена. Проверьте хранилище и обновите список рецептов.')
      }
    }
  }

  return <section className="cup-decision recipe-panel" aria-label="Быстрая оценка">
    <h2 ref={heading} tabIndex={doseTrialIntent ? -1 : undefined}>
      {doseTrialIntent ? 'Новая проба V60: изменить дозу' : 'Как поступить с рецептом?'}
    </h2>
    {doseTrialIntent && <p className="small">Исходная чашка: <strong>{log.title}</strong>. Оценка чашки останется прежней.</p>}
    {doseTrialIntent && decision === 'Не повторять' &&
      <p className="small">Для этой чашки выбрано «Не повторять». Чтобы всё же сделать пробу, сначала измените свой выбор.</p>}
    <div className="cup-options">
      {decisions.map(option => <button key={option} type="button" aria-pressed={option === decision}
        disabled={decision === undefined} onClick={() => choose(option)}>{option}</button>)}
    </div>
    <p className="small" role="status">{decision === undefined
      ? 'Локальная оценка недоступна. План всё ещё можно сохранить.'
      : decision ? 'Выбор сохранён только на этом устройстве.' : 'Личная отметка на этом устройстве. Заметка по желанию.'}</p>
    {error && <p role="alert">{error}</p>}
    {mayChangeDose(decision) && <>
      {resumeTrial && <button type="button" className="btn secondary" onClick={() => {
        const current = readDecision(log)
        if (!mayChangeDose(current)) {
          setDecision(current)
          setError(current === 'Не повторять'
            ? 'Для этой чашки выбрано «Не повторять». Проба не открыта.'
            : 'Не удалось подтвердить текущий выбор. Обновите журнал перед продолжением.')
          return
        }
        if (!resumeTrial.open()) setError('Проба изменилась или уже заварена. Обновите журнал.')
      }}>Продолжить пробу · {resumeTrial.dose} г</button>}
      <label>Новая доза кофе, г
        <input inputMode="decimal" value={draft} placeholder={String(plan.doseG)}
          aria-describedby="trial-help" aria-invalid={!!draft && !valid}
          onChange={event => setDraft(event.target.value)} />
      </label>
      <p className="small" id="trial-help">Сейчас {plan.doseG} г. Укажите другую дозу больше нуля.
        Вода {plan.waterG} г, температура {plan.tempC} °C, помол и проливы останутся прежними.</p>
      <button type="button" className="btn" disabled={!valid} onClick={startTrial}>Создать пробу с новой дозой</button>
    </>}
    {comparison && source && <details className="journal-comparison">
      <summary>Сравнить с исходной чашкой</summary>
      <table>
        <caption>{source.title} → {log.title}</caption>
        <thead><tr><th scope="col">Параметр</th><th scope="col">Было</th><th scope="col">Проба</th></tr></thead>
        <tbody>
          <tr><th scope="row">Мой выбор</th><td>{readDecision(source) ?? '—'}</td><td>{decision ?? '—'}</td></tr>
          {comparison.rows.map(row => <tr key={row.label}>
            <th scope="row">{row.label}</th><td>{row.first ?? '—'}</td><td>{row.second ?? '—'}</td>
          </tr>)}
        </tbody>
      </table>
      {comparison.context.length > 0 && <p className="small">{comparison.context.join(' · ')}</p>}
      {source.method === 'v60' && log.method === 'v60' && (
        <ExtractionComparison key={JSON.stringify([source.id, log.id])}
          firstTitle={source.title} secondTitle={log.title} />
      )}
    </details>}
    {decision !== 'Не повторять' && decision !== 'Доработать' &&
      <button type="button" className="btn" onClick={onSave}>
        {decision === 'Повторить' ? 'Сохранить удачный план' : 'Создать рецепт по плану записи'}
      </button>}
  </section>
}
