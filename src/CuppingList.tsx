import { useEffect, useId, useRef, useState } from 'react'
import type { CuppingSession } from './types'
import { CUPPING_METHOD_LABEL } from './cupping/methodLabels'
import { navigate } from './useRoute'
import { activeHostedRooms, activeGuestRooms, createRoom, roomAvailability } from './cupping/roomClient'
import { collectRoomReports, readRoomReportNames } from './cupping/roomReportArchive'
import { collectClosedRoomDrafts } from './cupping/roomDraftRecovery'
import { SavedRoomDraftDownload } from './cupping/SavedRoomDraftDownload'
import { downloadText } from './download'
import type { RoomRoster } from './cupping/roomWorkflow'
import { CuppingStart } from './cupping/CuppingStart'
import { CvaEditor } from './cupping/CvaForms'
import { openCva, useCvaEditor, useCvaStored } from './cupping/cvaEditorStore'
import { affectiveScore, type CvaRecord } from './cupping/cva'
import { emptyLot, q, scoreFor } from './cupping/sca'
import { plural } from './cupping/text'
import { uid } from './storage'
import './cupping/cuppingList.css'

function readRoomHistory() {
  try { const history = collectRoomReports(); return {...history,reports:history.reports.map(report => ({...report,names:readRoomReportNames(report)}))} } catch { return {reports:[],invalid:1} }
}

const probeSummary = (record: CvaRecord) => {
  const score = affectiveScore(record)
  if (score !== null) return `итог ${score.toLocaleString('ru-RU')}`
  return record.quality.some(value => value !== null) ? 'итог не рассчитан' : 'без оценки качества'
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
  const savedId = useId()
  const lotsId = useId()
  const classicHeading = useRef<HTMLHeadingElement>(null)
  const startAction = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (form) classicHeading.current?.focus()
  }, [form])
  const [availability,setAvailability] = useState<Awaited<ReturnType<typeof roomAvailability>> | null>(null)
  const [attempt,setAttempt] = useState(0)
  const [hosted,setHosted] = useState(activeHostedRooms)
  const [guestRooms,setGuestRooms] = useState(activeGuestRooms)
  const [history,setHistory] = useState(readRoomHistory)
  const [closedDrafts,setClosedDrafts] = useState(collectClosedRoomDrafts)
  useEffect(() => {
    const refresh = () => { setHosted(activeHostedRooms()); setGuestRooms(activeGuestRooms()); setHistory(readRoomHistory()); setClosedDrafts(collectClosedRoomDrafts()) }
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
  const createShared = async (roster: RoomRoster & {hostTastes?:boolean;participantName?:string}, code?:string, accessToken?:string) => {
    navigate({name:'cupping-room',id:await createRoom(roster,code,accessToken)})
  }
  const guests = guestRooms.filter(id => !hosted.some(room => room.id === id))
  useCvaStored()
  const { stored: probes } = useCvaEditor()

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
    <div className="cupping-list">
      <h1>Каппинг</h1>
      {hosted.length > 0 && <section className="cp-room-resume" aria-label="Незавершённые комнаты">
        <h2>Незавершённые комнаты</h2>
        {hosted.map(room => <div key={room.id}>
          {hosted.length > 1 && <p className="small">{room.lots?.join(', ') || 'Комната без названия'}</p>}
          <button type="button" className="chip"
            onClick={() => navigate({name:'cupping-room',id:room.id})}>Вернуться в мою комнату</button>
        </div>)}
      </section>}
      {guests.length > 0 && <section className="cp-room-resume" aria-label="Недавние комнаты на этом устройстве">
        <h2>Недавние комнаты на этом устройстве</h2>
        <p className="small">Доступность комнаты проверяется при открытии.</p>
        {guests.map((id,index) => <div key={id}>
          <button type="button" className="chip" onClick={() => navigate({name:'cupping-room',id})}>
            Открыть комнату{guests.length > 1 ? ' ' + (index + 1) : ''}
          </button>
        </div>)}
      </section>}
      <CuppingStart hostAuth={availability?.hostAuth} onCreateRoom={availability?.enabled ? createShared : undefined} requiresOrganizerCode={availability?.organizerCode} groupMethods={availability?.groupMethods} checkingRooms={availability === null} onRetryRooms={retryRooms} onSolo={(method, action) => {
        if (method === 'sca-2004' || method === 'coe') {
          startAction.current = action
          setForm(method === 'coe' ? 'coe' : 'sca')
          if (form === (method === 'coe' ? 'coe' : 'sca')) classicHeading.current?.focus()
          return
        }
        setForm(null)
        openCva(undefined, method === 'sca-104-2024' ? 'affective' : 'descriptive')
      }} />
      {form && (
        <form className="cp-setup" aria-labelledby={setupHeading}
          onSubmit={event => { event.preventDefault(); create() }}>
          <h3 id={setupHeading} ref={classicHeading} tabIndex={-1}>{form === 'sca' ? 'Настройка классического SCA' : 'Настройка CoE'}</h3>
          <div className="cp-setup-row">
            <label htmlFor={titleId}>Название</label>
            <input id={titleId} name="title" value={title} onChange={e => setTitle(e.target.value)} placeholder="Эфиопия vs Кения" />
          </div>
          <div className="cp-setup-row">
            <span id={lotsId}>Лотов</span>
            <div className="stepper" role="group" aria-labelledby={lotsId}>
              <button type="button" aria-label="Меньше лотов" disabled={n <= 1} onClick={() => setN(v => Math.max(1, v - 1))}>−</button>
              <span className="val">{n}</span>
              <button type="button" aria-label="Больше лотов" disabled={n >= 8} onClick={() => setN(v => Math.min(8, v + 1))}>+</button>
            </div>
          </div>
          <p className="small" role="note">{CUPPING_METHOD_LABEL[form]}</p>
          <div className="cp-setup-actions">
            <button type="submit" className="cp-btn cp-btn--primary">Создать</button>
            <button type="button" className="cp-btn" onClick={() => { setForm(null); startAction.current?.focus() }}>Отмена</button>
          </div>
        </form>
      )}
      <CvaEditor />
      <section className="bmux-lab-group cp-saved" aria-labelledby={savedId}>
        <div className="cp-section-head">
          <h2 id={savedId}>Сохранённые</h2>
          <span className="cp-section-note">{sessions.length + (probes.failed ? 0 : probes.records.length) || ''}</span>
        </div>
        {probes.failed && <p role="alert">Сохранённые пробы CVA не удалось прочитать. Они не будут перезаписаны.</p>}
        {probes.records.length > 0 && (
          <ul aria-label="Сохранённые пробы CVA" className="cp-saved-list">
            {probes.records.map(record => (
              <li key={record.id} className="card library-record">
                <div className="grow">
                  <button type="button" className="library-record-primary" onClick={() => openCva(record.id)}>
                    <span className="library-record-title">{record.name}</span>
                  </button>
                  <span className="meta">CVA · {probeSummary(record)}</span>
                </div>
              </li>
            ))}
          </ul>
        )}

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
                    {s.form.toUpperCase()} · {s.lots.length} {plural(s.lots.length, ['лот', 'лота', 'лотов'])} · {best === null ? 'нет оценённых лотов' : `лучший балл ${q(best)}`} · не оценено {pending}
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

        {sessions.length === 0 && !probes.records.length && !probes.failed && <p className="small">Пока ничего не сохранено.</p>}
      </section>
      {(['unsubmitted','expired'] as const).map(reason => {
        const drafts = closedDrafts.filter(item => item.reason === reason)
        if (!drafts.length) return null
        const title = reason === 'expired' ? 'Черновики просроченных комнат' : 'Неотправленные карточки'
        return <section key={reason} aria-label={title}>
          <h2>{title}</h2>
          <p className="small">Локальные оценки, не общие итоги комнаты.</p>
          {drafts.map(item => <details className="card cp-record" key={item.id}>
            <summary>{item.names.join(', ')}</summary>
            <SavedRoomDraftDownload id={item.id} />
          </details>)}
        </section>
      })}
      <section aria-label="История групповых каппингов" className="bmux-lab-group">
        <h2>История групповых каппингов</h2>
        {!history.reports.length && <p className="small">Завершённых групповых каппингов пока нет.</p>}
        {history.invalid > 0 && <p role="status">Не удалось прочитать некоторые сохранённые отчёты. Исходные данные не изменены.</p>}
        {history.reports.map(item => <details className="card cp-record" key={item.id}>
          <summary>{item.method === 'sca-103-2024' ? 'CVA-103' : 'CVA-104'} · {item.lots.join(', ')} · {new Date(item.savedAt).toLocaleDateString('ru-RU')}</summary>
          <pre>{item.report}</pre>
          {item.names.length > 0 && <><p className="small">Имена участников (только на этом устройстве, без экспорта).</p>
            <ul aria-label="Имена участников">{item.names.map(person => <li key={person.number}>Участник {person.number} · <strong>{person.name}</strong>: {person.submitted ? 'в итогах' : 'не вошёл в итоги'}</li>)}</ul></>}
          <button type="button" className="btn secondary" onClick={() => downloadText('brewmate-cupping-results.txt',item.report,'text/plain;charset=utf-8')}>Скачать итоги</button>
        </details>)}
      </section>
    </div>
  )
}
