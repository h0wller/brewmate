import { useEffect, useRef, useState } from 'react'
import { withJournalMutation } from './journalMutation'
import type { LogDraft, Recipe } from './types'
import { fmt, useBrewTimer } from './useBrewTimer'
import { ScaleChip } from './ScaleChip'
import { finalWeight } from './brewlog/curve'

export function BrewTimer({ recipe, onLog }: { recipe: Recipe; onLog?: (d: LogDraft, requestedAt: number) => boolean }) {
  const {
    status, elapsed, total, stepIndex,
    liveG, setLiveReading, flow, getCurve, restored, lockState, canControl,
    start, pause, resume, reset,
  } = useBrewTimer(recipe)
  const [actionError, setActionError] = useState('')
  const [saving, setSaving] = useState(false)
  const inFlight = useRef(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  /* Сначала приложение должно подтвердить запись BrewLog, только потом удаляем локальный draft. */
  const logBrew = async () => {
    if (inFlight.current) return
    const requestedAt = Date.now()
    const curve = getCurve()
    const draft: LogDraft = {
      recipeId: recipe.id,
      trial: recipe.trial,
      reference: recipe.reference,
      beanId: recipe.beanId,
      beanRoastDate: recipe.beanRoastDate,
      waterTdsBand: recipe.waterTdsBand,
      title: recipe.title,
      method: recipe.method,
      doseG: recipe.doseG,
      waterG: recipe.waterG,
      tempC: recipe.tempC,
      grind: recipe.grind,
      steps: recipe.steps,
      durationS: Math.round(elapsed),
      finalG: finalWeight(curve),
      curve: curve.length ? curve : undefined,
    }
    inFlight.current = true
    setSaving(true)
    try {
      await withJournalMutation(() => {
        if (!alive.current) return
        if (!onLog?.(draft, requestedAt)) {
          setActionError('Не удалось сохранить чашку в журнал. Черновик заваривания оставлен — повторите попытку после проверки хранилища.')
          return
        }
        if (!reset()) {
          setActionError('Чашка записана в журнал, но не удалось удалить локальный черновик. Проверьте предупреждение о хранилище перед повторной записью.')
          return
        }
        setActionError('')
      })
    } catch (error) {
      setActionError('Не удалось сохранить чашку в журнал. Черновик оставлен. ' + (error instanceof Error ? error.message : String(error)))
    } finally { inFlight.current = false; setSaving(false) }
  }

  const resetTimer = () => {
    if (!reset()) {
      setActionError('Не удалось удалить черновик заваривания. Таймер не сброшен, чтобы не потерять данные.')
      return
    }
    setActionError('')
  }

  const ends = recipe.steps.reduce<number[]>((acc, s) => [...acc, (acc.at(-1) ?? 0) + s.duration], [])
  const rows = recipe.steps.map((s, i) => ({ ...s, end: ends[i], i }))
  const cur = rows[stepIndex]
  /* план скорости вливания на текущем шаге, г/с */
  const planRate = cur && cur.duration > 0
    ? (cur.pourTo - (cur.i > 0 ? rows[cur.i - 1].pourTo : 0)) / cur.duration
    : 0

  // прогресс по граммам, если подключены весы
  const progressPct = liveG !== null && cur && cur.pourTo > 0
    ? Math.min(100, Math.max(0, (liveG / cur.pourTo) * 100))
    : total ? Math.min(100, (elapsed / total) * 100) : 0

  return (
    <div>
      {lockState === 'pending' && (
        <div className="small" role="status" aria-live="polite">
          Проверяем, не открыто ли это заваривание в другой вкладке…
        </div>
      )}
      {lockState === 'busy' && (
        <div className="small" role="alert">
          Этот рецепт уже открыт в другой вкладке. Закройте второй таймер и откройте этот экран снова.
        </div>
      )}
      {lockState === 'error' && (
        <div className="small" role="alert">
          Не удалось проверить владение таймером. Чтобы не перезаписать чужой черновик, запуск заблокирован.
        </div>
      )}
      {lockState === 'unsupported' && (
        <div className="small" role="alert">
          Браузер не поддерживает межвкладочную блокировку. Таймер работает, но не запускайте один рецепт в нескольких вкладках.
        </div>
      )}
      {restored && (
        <div className="small" role="status" aria-live="polite">
          {status === 'done'
            ? 'Восстановлена завершённая, но ещё не записанная чашка. Кривая весов сохранена.'
            : 'Восстановлено незавершённое заваривание. Таймер поставлен на паузу; проверьте прошедшее время и продолжайте вручную.'}
        </div>
      )}
      {actionError && <div className="small" role="alert">{actionError}</div>}
      <div className="time">{fmt(elapsed)}</div>

      <div className="bar"><div className="fill" style={{ width: `${progressPct}%` }} /></div>

      {canControl && <ScaleChip onWeight={setLiveReading} />}

      {status !== 'idle' && cur && (
        <div className="now">
          <div className="note">{cur.note || `Шаг ${cur.i + 1}`}</div>
          <div className="sub">
            долить до {cur.pourTo} г{liveG !== null ? ` · сейчас ${liveG.toFixed(1)} г` : ''} · до {fmt(cur.end)}
          </div>
          {flow !== null && (
            <div className="sub">
              скорость {Math.max(0, flow).toFixed(1)} г/с{planRate > 0 ? ` · по плану ${planRate.toFixed(1)}` : ''}
            </div>
          )}
        </div>
      )}

      <ul className="steps">
        {rows.map(r => (
          <li key={r.i}
            className={
              status !== 'idle' && r.i === stepIndex ? 'active'
              : r.i < stepIndex ? 'past'
              : (liveG !== null && r.pourTo <= liveG) ? 'done' : ''
            }>
            <span className="t">{fmt(r.end)}</span>
            <span className="w">{r.pourTo} г</span>
            <span className="n">{r.note}</span>
          </li>
        ))}
      </ul>

      {canControl && status === 'idle' && <button className="btn" onClick={start}>Старт</button>}
      {canControl && status === 'run' && <button className="btn secondary" onClick={pause}>Пауза</button>}
      {canControl && status === 'pause' && <>
        <button className="btn" disabled={saving} onClick={resume}>Продолжить</button>
        {onLog && <button className="btn secondary" disabled={saving} onClick={() => void logBrew()}>📓 Закончить и записать в журнал</button>}
        <button className="btn secondary" disabled={saving} onClick={resetTimer}>Сброс</button>
      </>}
      {canControl && status === 'done' && <>
        <div className="now"><div className="note">Готово ☕️</div></div>
        {onLog && <button className="btn" disabled={saving} onClick={() => void logBrew()}>📓 Записать в журнал</button>}
        <button className="btn secondary" disabled={saving} onClick={resetTimer}>Ещё раз</button>
      </>}
    </div>
  )
}
