import { useEffect, useId, useRef, useState } from 'react'
import type { CuppingSession } from './types'
import { CUPPING_METHOD_LABEL } from './cupping/methodLabels'
import { navigate } from './useRoute'
import { activeHostedRooms, createRoom, roomAvailability } from './cupping/roomClient'
import { collectRoomReports } from './cupping/roomReportArchive'
import { collectExpiredRoomDrafts } from './cupping/roomDraftRecovery'
import { SavedRoomDraftDownload } from './cupping/SavedRoomDraftDownload'
import { downloadText } from './download'
import type { RoomRoster } from './cupping/roomWorkflow'
import { CuppingStart } from './cupping/CuppingStart'
import { CvaForms } from './cupping/CvaForms'
import { emptyLot, q, scoreFor } from './cupping/sca'
import { uid } from './storage'

function readRoomHistory() {
  try { return collectRoomReports() } catch { return {reports:[],invalid:1} }
}

export function CuppingList({ sessions, onOpen, onCreate, onDelete }: {
  sessions: CuppingSession[]
  onOpen: (id: string) => void
  onCreate: (s: CuppingSession) => boolean | void
  onDelete: (id: string) => void
}) {
  const [title, setTitle] = useState('')
  const [n, setN] = useState(2)
  const [form, setForm] = useState<CuppingSession['form'] | null>(null)
  const titleId = useId()
  const setupHeading = useId()
  const classicHeading = useRef<HTMLHeadingElement>(null)
  const startAction = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (form) classicHeading.current?.focus()
  }, [form])
  const [availability,setAvailability] = useState<Awaited<ReturnType<typeof roomAvailability>> | null>(null)
  const [attempt,setAttempt] = useState(0)
  const [hosted,setHosted] = useState(activeHostedRooms)
  const [history,setHistory] = useState(readRoomHistory)
  const [expiredDrafts,setExpiredDrafts] = useState(collectExpiredRoomDrafts)
  useEffect(() => {
    const refresh = () => { setHosted(activeHostedRooms()); setHistory(readRoomHistory()); setExpiredDrafts(collectExpiredRoomDrafts()) }
    window.addEventListener('storage',refresh)
    window.addEventListener('brewmate-room-report',refresh)
    return () => { window.removeEventListener('storage',refresh); window.removeEventListener('brewmate-room-report',refresh) }
  },[])
  useEffect(() => {
    const controller = new AbortController()
    void roomAvailability(AbortSignal.any([controller.signal,AbortSignal.timeout(3500)])).then(result => {
      if (!controller.signal.aborted) setAvailability(result)
    })
    return () => controller.abort()
  },[attempt])
  const retryRooms = () => { setAvailability(null); setAttempt(value => value + 1) }
  const createShared = async (roster: RoomRoster & {hostTastes?:boolean}, code?:string, accessToken?:string) => {
    navigate({name:'cupping-room',id:await createRoom(roster,code,accessToken)})
  }

  const create = () => {
    if (!form) return
    const saved = onCreate({
      id: uid(),
      title: title.trim() || `Каппинг ${new Date().toLocaleDateString('ru-RU')}`,
      form,
      createdAt: Date.now(),
      lots: Array.from({ length: n }, (_, i) => emptyLot(`Лот ${i + 1}`)),
    })
    if (saved === false) return
    setForm(null)
    setTitle('')
  }

  return (
    <div>
      <h1>Каппинг 🧪</h1>
      {hosted.length > 0 && <section aria-label="Незавершённые комнаты">
        {hosted.length > 1 && <h2>Незавершённые комнаты</h2>}
        {hosted.map(room => <div key={room.id}>
          {hosted.length > 1 && <p className="small">{room.lots?.join(', ') || 'Комната без названия'}</p>}
          <button type="button" className="chip"
            onClick={() => navigate({name:'cupping-room',id:room.id})}>Вернуться в мою комнату</button>
        </div>)}
      </section>}
      <CvaForms entry={openCva => <>
        <CuppingStart hostAuth={availability?.hostAuth} onCreateRoom={availability?.enabled ? createShared : undefined} requiresOrganizerCode={availability?.organizerCode} groupMethods={availability?.groupMethods} checkingRooms={availability === null} onRetryRooms={retryRooms} onSolo={(method, action) => {
          if (method === 'sca-2004' || method === 'coe') {
            startAction.current = action
            setForm(method === 'coe' ? 'coe' : 'sca')
            if (form === (method === 'coe' ? 'coe' : 'sca')) classicHeading.current?.focus()
            return
          }
          setForm(null)
          openCva(method === 'sca-104-2024' ? 'affective' : 'descriptive')
        }} />
        {form && (
          <form className="card" style={{ display: 'block', cursor: 'default' }} aria-labelledby={setupHeading}
            onSubmit={event => { event.preventDefault(); create() }}>
            <h3 id={setupHeading} ref={classicHeading} tabIndex={-1}>{form === 'sca' ? 'Настройка классического SCA' : 'Настройка CoE'}</h3>
            <div className="row">
              <label htmlFor={titleId}>Название</label>
              <input id={titleId} name="title" value={title} onChange={e => setTitle(e.target.value)} placeholder="Эфиопия vs Кения" />
            </div>
            <div className="row">
              <span>Лотов</span>
              <div className="stepper">
                <button type="button" aria-label="Меньше лотов" onClick={() => setN(v => Math.max(1, v - 1))}>−</button>
                <span className="val">{n}</span>
                <button type="button" aria-label="Больше лотов" onClick={() => setN(v => Math.min(8, v + 1))}>+</button>
              </div>
            </div>
            <p className="small" role="note">{CUPPING_METHOD_LABEL[form]}</p>
            <button type="submit" className="btn">Создать</button>
            <button type="button" className="chip" onClick={() => { setForm(null); startAction.current?.focus() }}>Отмена</button>
          </form>
        )}
      </>} />
      {expiredDrafts.length > 0 && <section aria-label="Черновики просроченных комнат">
        <h2>Черновики просроченных комнат</h2>
        <p className="small">Локальные оценки, не общие итоги комнаты.</p>
        {expiredDrafts.map(item => <details className="card" key={item.id} style={{display:'block',cursor:'default'}}>
          <summary>{item.names.join(', ')}</summary>
          <SavedRoomDraftDownload id={item.id} />
        </details>)}
      </section>}
      <section aria-label="История групповых каппингов">
        <h2>История групповых каппингов</h2>
        {!history.reports.length && <p className="small">Завершённых групповых каппингов пока нет.</p>}
        {history.invalid > 0 && <p role="status">Не удалось прочитать некоторые сохранённые отчёты. Исходные данные не изменены.</p>}
        {history.reports.map(item => <details className="card" key={item.id} style={{display:'block',cursor:'default'}}>
          <summary>{item.method === 'sca-103-2024' ? 'CVA-103' : 'CVA-104'} · {item.lots.join(', ')} · {new Date(item.savedAt).toLocaleDateString('ru-RU')}</summary>
          <pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{item.report}</pre>
          <button type="button" className="btn secondary" onClick={() => downloadText('brewmate-cupping-results.txt',item.report,'text/plain;charset=utf-8')}>Скачать итоги</button>
        </details>)}
      </section>
      <h2>Классические сессии</h2>

      {sessions.map(s => {
        const scores = s.lots.map(l => scoreFor(s.form, l))
        const completed = scores.map(x => x.total).filter((value): value is number => value !== null)
        const best = completed.length ? Math.max(...completed) : null
        const pending = scores.length - completed.length
        return (
          <div className="card library-record" key={s.id}>
            <div className="grow">
              <button type="button" className="library-record-primary" onClick={() => onOpen(s.id)}>
                <span className="library-record-title">{s.title}</span>
                <span className="meta">
                  {s.form.toUpperCase()} · {s.lots.length} лот. · {best === null ? 'нет оценённых лотов' : `лучший балл ${q(best)}`} · не оценено {pending}
                </span>
              </button>
              <div className="meta" role="note">
                {CUPPING_METHOD_LABEL[s.form]}
              </div>
            </div>
            <button type="button" className="library-record-action x" aria-label={`Удалить: ${s.title}`}
              onClick={() => onDelete(s.id)}>×</button>
          </div>
        )
      })}

      {sessions.length === 0 && <p className="small">Классических сессий пока нет.</p>}
    </div>
  )
}
