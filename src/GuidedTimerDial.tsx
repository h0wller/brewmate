import { fmt } from './useBrewTimer'

/** One actual clock and one explicitly planned duration. Presentation only. */
export function GuidedTimerDial({ elapsed, total, timePct, beyondPlan, status }: {
  elapsed: number
  total: number
  timePct: number
  beyondPlan: boolean
  status: 'idle' | 'run' | 'pause' | 'done'
}) {
  const label = status === 'idle' ? 'Готов к старту' : status === 'run' ? 'Идёт таймер' : status === 'pause' ? 'На паузе' : 'Заваривание завершено'
  return <div className="guided-dial">
    <div className="guided-dial-heading"><span>Прошло времени</span><span className="guided-dial-status">{label}</span></div>
    <div className="guided-clock-main">
      <div className="time" role="timer" aria-label="Прошло времени">{fmt(elapsed)}</div>
      <div className="guided-clock-total"><span>По плану</span><strong>{fmt(total)}</strong></div>
    </div>
    <div className="bar" role="progressbar" aria-label="Время по плану" aria-valuenow={Math.round(timePct)}>
      <div className="fill" style={{ width: `${timePct}%` }} />
    </div>
    <div className="guided-clock-foot"><span>0:00</span><span>{beyondPlan ? 'План закончился' : 'Шкала времени по плану'}</span><span>{fmt(total)}</span></div>
  </div>
}
