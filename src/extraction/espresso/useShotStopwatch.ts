import {useEffect,useRef,useState} from 'react'

type Start={monotonic:number;wall:number}
type TimerState={started:Start|null;seconds:number;message:string}

/** A temporary manual stopwatch, never a device reading or saved shot.
 * A background/sleep interruption cannot silently become a measured duration. */
export function useShotStopwatch(onStart:()=>void,onStop:(seconds:string)=>void){
  const active=useRef<Start|null>(null)
  const lastBeat=useRef(0)
  const [state,setState]=useState<TimerState>({started:null,seconds:0,message:''})
  function finish(message:string){
    active.current=null
    setState({started:null,seconds:0,message})
  }
  useEffect(()=>{
    if(!state.started)return
    const started=state.started
    function interrupt(){
      if(active.current!==started)return
      active.current=null
      setState({started:null,seconds:0,message:'Отсчёт прерван. Введи время вручную или начни заново.'})
    }
    function tick(){
      if(active.current!==started)return
      const now=performance.now(),elapsed=now-started.monotonic
      // Both clocks may advance together during sleep. An absent heartbeat
      // is conservative evidence that continuous timing was interrupted.
      if(document.hidden||now-lastBeat.current>2000||Math.abs(Date.now()-started.wall-elapsed)>1000||elapsed>3600000){interrupt();return}
      lastBeat.current=now
      setState(previous=>({...previous,seconds:Math.floor(elapsed/1000)}))
    }
    function visibility(){if(document.hidden)interrupt()}
    const interval=window.setInterval(tick,250)
    document.addEventListener('visibilitychange',visibility)
    window.addEventListener('pagehide',interrupt)
    return ()=>{
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange',visibility)
      window.removeEventListener('pagehide',interrupt)
    }
  },[state.started])
  function start(){
    if(active.current||document.hidden)return
    const started={monotonic:performance.now(),wall:Date.now()}
    active.current=started
    lastBeat.current=started.monotonic
    onStart()
    setState({started,seconds:0,message:''})
  }
  function stop(){
    const started=active.current
    if(!started)return
    const now=performance.now(),elapsed=now-started.monotonic
    const seconds=Math.round(elapsed/1000)
    if(document.hidden||now-lastBeat.current>2000||Math.abs(Date.now()-started.wall-elapsed)>1000||seconds<1||elapsed>3600000){
      finish('Время не подтверждено. Введи его вручную или начни заново.')
      return
    }
    onStop(String(seconds))
    finish('Время подставлено в поле. Проверь его перед сохранением.')
  }
  return {...state,running:state.started!==null,start,stop,cancel:()=>finish('Отсчёт отменён. Время в поле не изменилось.')}
}

