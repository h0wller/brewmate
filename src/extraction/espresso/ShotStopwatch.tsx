import {useEffect,useRef} from 'react'
import type {useShotStopwatch} from './useShotStopwatch'

export function ShotStopwatch({timer,disabled}:{timer:ReturnType<typeof useShotStopwatch>;disabled:boolean}){
  const mainButton=useRef<HTMLButtonElement>(null)
  const focusAfterAction=useRef(false)
  useEffect(()=>{
    if(focusAfterAction.current){focusAfterAction.current=false;mainButton.current?.focus()}
  },[timer.running])
  const minutes=String(Math.floor(timer.seconds/60)).padStart(2,'0')
  const seconds=String(timer.seconds%60).padStart(2,'0')
  return <div className="espresso-stopwatch">
    {timer.running&&<div role="timer" aria-label="Секундомер пролива" aria-live="off">{minutes}:{seconds}</div>}
    <div className="espresso-stopwatch-actions">
      <button key={timer.running?'stop':'start'} ref={mainButton} type="button" className="btn secondary" disabled={disabled} onClick={event=>{
        focusAfterAction.current=document.activeElement===event.currentTarget
        if(timer.running)timer.stop();else timer.start()
      }}>
        {timer.running?'Стоп и подставить время':'Старт секундомера'}
      </button>
      {timer.running&&<button type="button" className="btn secondary" onClick={event=>{focusAfterAction.current=document.activeElement===event.currentTarget;timer.cancel()}}>Отменить отсчёт</button>}
    </div>
    <p className="small" role="status">{timer.running?'Отсчёт идёт. Не закрывай экран.':timer.message}</p>
  </div>
}
