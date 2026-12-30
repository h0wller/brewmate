import { useEffect, useId, useRef, useState } from 'react'
import './roomStage.css'
import type { LobbyView } from './roomClient'

type Clock = NonNullable<LobbyView['clock']>

const format = (seconds:number) => [Math.floor(seconds / 60),seconds % 60].map(n => String(n).padStart(2,'0')).join(':')

export function RoomStageTimer({clock,receivedAt,stopped,canControl,busy,nextBlocked = false,onAdvance,onPause,canPrevious=false,onPrevious}: {
  clock: Clock; receivedAt: number; stopped: boolean; canControl: boolean; busy: boolean; nextBlocked?:boolean
  onAdvance: () => void; onPause: () => void; canPrevious?:boolean; onPrevious?:()=>void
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
  const dialog = useRef<HTMLDialogElement>(null)
  const promptId = useId()
  const prompted = useRef(false)
  const lastVisit=useRef(clock.stageVisit)
  const isInfusion = clock.stageIndex === 1
  const canPrompt = isInfusion && canControl && !frozen && !busy && Boolean(clock.next) && wait === 0
  useEffect(() => {
    if (!isInfusion || lastVisit.current!==clock.stageVisit) prompted.current = false
    lastVisit.current=clock.stageVisit
    const node = dialog.current
    if (!node) return
    if (!canPrompt) {
      if (node.open) node.close()
      return
    }
    const show = () => {
      if (!prompted.current && document.visibilityState === 'visible' && !node.open) {
        prompted.current = true
        node.showModal()
      }
    }
    show()
    document.addEventListener('visibilitychange',show)
    return () => document.removeEventListener('visibilitychange',show)
  },[isInfusion,canPrompt,clock.stageVisit])
  const requestAdvance = () => {
    if (isInfusion) {
      if (canPrompt && dialog.current && !dialog.current.open) {
        prompted.current = true
        dialog.current.showModal()
      }
    } else onAdvance()
  }
  return <>
    <div className="room-stage-clock">
      <p role="timer" aria-label="Время этапа">{format(seconds)}</p>
      {canControl && !stopped && clock.stageIndex !== undefined && <button type="button" className="btn secondary" disabled={busy} onClick={onPause}>
        {clock.paused ? 'Продолжить таймер' : 'Пауза'}
      </button>}
    </div>
    {!stopped && clock.paused && <p className="small">Таймер на паузе</p>}
    {!stopped && isInfusion && wait > 0 && <p className="small">До подтверждения корки: {format(wait)}</p>}
    {canControl && !stopped && clock.stageIndex !== undefined && <>
      {clock.next && <button type="button" className="btn" disabled={busy || nextBlocked || Boolean(clock.paused) || wait > 0}
        onClick={requestAdvance}>Подтвердить следующий этап</button>}
      {canPrevious && <button type="button" className="btn secondary room-previous" disabled={busy || Boolean(clock.paused)} onClick={onPrevious}>← Предыдущий этап</button>}
    </>}
    {canControl && <dialog ref={dialog} className="room-stage-confirm" aria-labelledby={promptId}>
      <h2 id={promptId}>Разрушить корку?</h2>
      <p>Прошло не менее 3 минут от начала этапа. Проверьте выдержку каждой чашки с момента её заливки. Если ещё рано — подождите.</p>
      <button type="button" className="btn secondary" autoFocus onClick={() => dialog.current?.close()}>Подождать</button>
      <button type="button" className="btn" disabled={!canPrompt} onClick={() => {
        dialog.current?.close()
        if (canPrompt) onAdvance()
      }}>Разрушить корку</button>
    </dialog>}
  </>
}
