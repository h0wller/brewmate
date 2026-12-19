import { useEffect, useState } from 'react'
import type { LobbyView } from './roomClient'

type Clock = NonNullable<LobbyView['clock']>

const format = (seconds:number) => [Math.floor(seconds / 60),seconds % 60].map(n => String(n).padStart(2,'0')).join(':')

export function RoomStageTimer({clock,receivedAt,stopped,canControl,busy,onAdvance,onPause}: {
  clock: Clock; receivedAt: number; stopped: boolean; canControl: boolean; busy: boolean
  onAdvance: () => void; onPause: () => void
}) {
  const [now,setNow] = useState(receivedAt)
  const frozen = stopped || clock.paused
  const serverMs = clock.stageElapsedMs ?? ((clock.stageSeconds === undefined && clock.elapsedMs !== undefined)
    ? clock.elapsedMs : (clock.stageSeconds ?? clock.elapsedSeconds) * 1000)
  useEffect(() => {
    if (frozen) return
    let timer: ReturnType<typeof setTimeout>
    const sync = () => {
      clearTimeout(timer)
      if (document.visibilityState !== 'visible') return
      const time = performance.now()
      setNow(time)
      const elapsed = serverMs + Math.max(0,time-receivedAt)
      timer = setTimeout(sync,1000-(elapsed % 1000))
    }
    sync()
    document.addEventListener('visibilitychange',sync)
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange',sync) }
  },[frozen,serverMs,receivedAt])
  const localMs = frozen ? 0 : Math.max(0,now-receivedAt)
  const seconds = Math.floor((serverMs+localMs) / 1000)
  const waitUntil = (clock.stageSeconds ?? 0)+(clock.nextInSeconds ?? 0)
  const wait = clock.nextInSeconds ? Math.max(0,waitUntil-seconds) : 0
  return <>
    <p role="timer" aria-label="Время этапа">{format(seconds)}</p>
    {!stopped && clock.paused && <p>Таймер на паузе</p>}
    {canControl && !stopped && clock.stageIndex !== undefined && <>
      <button type="button" className="btn secondary" disabled={busy} onClick={onPause}>
        {clock.paused ? 'Продолжить таймер' : 'Пауза'}
      </button>
      {clock.next && <button type="button" className="btn" disabled={busy || Boolean(clock.paused) || wait > 0}
        onClick={onAdvance}>Подтвердить следующий этап</button>}
    </>}
  </>
}
