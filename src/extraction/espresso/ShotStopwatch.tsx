import type {useShotStopwatch} from './useShotStopwatch'

export function ShotStopwatch({timer,disabled}:{timer:ReturnType<typeof useShotStopwatch>;disabled:boolean}){
  const minutes=String(Math.floor(timer.seconds/60)).padStart(2,'0')
  const seconds=String(timer.seconds%60).padStart(2,'0')
  return <div className="espresso-stopwatch">
    {timer.running&&<div role="timer" aria-label="Секундомер пролива" aria-live="off">{minutes}:{seconds}</div>}
    <div className="espresso-stopwatch-actions">
      <button type="button" className="btn secondary" disabled={disabled} onClick={timer.running?timer.stop:timer.start}>
        {timer.running?'Стоп и подставить время':'Старт секундомера'}
      </button>
      {timer.running&&<button type="button" className="btn secondary" onClick={timer.cancel}>Отменить отсчёт</button>}
    </div>
    <p className="small" role="status">{timer.running?'Отсчёт идёт. Не закрывай экран.':timer.message}</p>
  </div>
}
