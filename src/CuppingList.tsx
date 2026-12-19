import { useEffect, useId, useState } from 'react'
import type { CuppingSession } from './types'
import { CUPPING_METHOD_LABEL } from './cupping/methodLabels'
import { navigate } from './useRoute'
import { activeHostedRoom, createRoom, roomAvailability } from './cupping/roomClient'
import type { RoomRoster } from './cupping/roomWorkflow'
import { CuppingStart } from './cupping/CuppingStart'
import { CvaForms } from './cupping/CvaForms'
import { emptyLot, q, scoreFor } from './cupping/sca'
import { uid } from './storage'
import { clickableProps } from './a11y'

export function CuppingList({ sessions, onOpen, onCreate, onDelete, roomLaunch }: {
  roomLaunch?: string
  sessions: CuppingSession[]
  onOpen: (id: string) => void
  onCreate: (s: CuppingSession) => void
  onDelete: (id: string) => void
}) {
  const [choosing, setChoosing] = useState(false)
  const [creating, setCreating] = useState(false)
  const [title, setTitle] = useState('')
  const [n, setN] = useState(2)
  const [form, setForm] = useState<'sca' | 'coe'>('sca')
  const titleId = useId()
  const [availability,setAvailability] = useState<Awaited<ReturnType<typeof roomAvailability>> | null>(null)
  const [attempt,setAttempt] = useState(0)
  const [hosted] = useState(activeHostedRoom)
  useEffect(() => {
    const controller = new AbortController()
    void roomAvailability(AbortSignal.any([controller.signal,AbortSignal.timeout(3500)])).then(result => {
      if (!controller.signal.aborted) setAvailability(result)
    })
    return () => controller.abort()
  },[attempt])
  const retryRooms = () => { setAvailability(null); setAttempt(value => value + 1) }
  const createShared = async (roster: RoomRoster & {hostTastes?:boolean}, code?:string) => {
    navigate({name:'cupping-room',id:await createRoom(roster,code)})
  }

  const create = () => {
    onCreate({
      id: uid(),
      title: title.trim() || `Каппинг ${new Date().toLocaleDateString('ru-RU')}`,
      form,
      createdAt: Date.now(),
      lots: Array.from({ length: n }, (_, i) => emptyLot(`Лот ${i + 1}`)),
    })
    setCreating(false)
    setTitle('')
  }

  return (
    <div>
      <h1>Каппинг 🧪</h1>
      {hosted && <button type="button" className="chip"
        onClick={() => navigate({name:'cupping-room',id:hosted})}>Вернуться в мою комнату</button>}
      <CvaForms entry={openCva => <CuppingStart onCreateRoom={availability?.enabled ? createShared : undefined} requiresOrganizerCode={availability?.organizerCode} groupMethods={availability?.groupMethods} checkingRooms={availability === null} onRetryRooms={retryRooms} onSolo={method => {
        if (method === 'sca-2004') { setForm('sca'); setCreating(true); return }
        openCva(method === 'sca-104-2024' ? 'affective' : 'descriptive')
      }} />} />
      <div className="header">
        <h2>Классический каппинг</h2>
        <button className="btn" style={{ width: 'auto', marginTop: 0, padding: '10px 18px' }}
          aria-label="Новый каппинг" aria-expanded={creating || choosing}
          onClick={() => {
            if (creating) setCreating(false)
            else if (roomLaunch) setChoosing(c => !c)
            else setCreating(true)
          }}>+</button>
      </div>

      {choosing && roomLaunch && (
        <div className="card" role="group" aria-label="Как провести каппинг">
          <button type="button" className="btn" onClick={() => { setChoosing(false); setCreating(true) }}>Одиночный каппинг</button>
          <a className="btn secondary" href={roomLaunch}>Создать комнату</a>
        </div>
      )}

      {creating && (
        <div className="card" style={{ display: 'block', cursor: 'default' }}>
          <div className="row">
            <label htmlFor={titleId}>Название</label>
            <input id={titleId} value={title} onChange={e => setTitle(e.target.value)} placeholder="Эфиопия vs Кения" />
          </div>
          <div className="row">
            <label>Лотов</label>
            <div className="stepper">
              <button aria-label="Меньше лотов" onClick={() => setN(v => Math.max(1, v - 1))}>−</button>
              <span className="val">{n}</span>
              <button aria-label="Больше лотов" onClick={() => setN(v => Math.min(8, v + 1))}>+</button>
            </div>
          </div>
          <div className="row">
            <label>Форма</label>
            <button className={'chip' + (form === 'sca' ? ' on' : '')} aria-pressed={form === 'sca'}
              onClick={() => setForm('sca')}>SCA</button>
            <button className={'chip' + (form === 'coe' ? ' on' : '')} aria-pressed={form === 'coe'}
              onClick={() => setForm('coe')}>CoE</button>
          </div>
          <p className="small" role="note">{CUPPING_METHOD_LABEL[form]}</p>
          <button className="btn" onClick={create}>Создать</button>
        </div>
      )}

      {sessions.map(s => {
        const scores = s.lots.map(l => scoreFor(s.form, l))
        const completed = scores.map(x => x.total).filter((value): value is number => value !== null)
        const best = completed.length ? Math.max(...completed) : null
        const pending = scores.length - completed.length
        return (
          <div className="card" key={s.id} {...clickableProps(() => onOpen(s.id))}>
            <div className="grow">
              <div>{s.title}</div>
              <div className="meta">
                {s.form.toUpperCase()} · {s.lots.length} лот. · {best === null ? 'нет оценённых лотов' : `лучший балл ${q(best)}`} · не оценено {pending}
              </div>
              <div className="small" role="note" style={{ marginTop: 4 }}>
                {CUPPING_METHOD_LABEL[s.form]}
              </div>
            </div>
            <button className="x" aria-label={`Удалить: ${s.title}`}
              onClick={e => { e.stopPropagation(); onDelete(s.id) }}>×</button>
          </div>
        )
      })}

      {sessions.length === 0 && !creating && !choosing && <div className="small">Нет сессий — создай первую 🧪</div>}
    </div>
  )
}
