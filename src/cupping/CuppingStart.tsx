import { useId, useState } from 'react'
import './cuppingStart.css'
import { RoomCreationError } from './roomClient'
import { normalizeRoomRoster, type RoomMethod, type RoomRoster } from './roomWorkflow'

type CuppingMethod = RoomMethod | 'coe'

const methods: ReadonlyArray<{id: CuppingMethod; label: string}> = [
  { id: 'sca-103-2024', label: 'SCA-103 · Описание чашки' },
  { id: 'sca-104-2024', label: 'SCA-104 · Впечатление о качестве' },
  { id: 'sca-2004', label: 'Классический SCA' },
  { id: 'coe', label: 'CoE' },
]

export function CuppingStart({ onSolo, onCreateRoom, requiresOrganizerCode = false, groupMethods = ['sca-104-2024'], checkingRooms = false, onRetryRooms }: {
  onSolo: (method: CuppingMethod, action: HTMLButtonElement) => void
  /** Optional until an authenticated room transport is available. */
  onCreateRoom?: (setup: RoomRoster & {hostTastes?:boolean}, organizerCode?:string) => Promise<void>
  requiresOrganizerCode?:boolean
  groupMethods?:readonly RoomMethod[]
  checkingRooms?:boolean
  onRetryRooms?:() => void
}) {
  const title = useId()
  const lotCount = useId()
  const roomForm = useId()
  const organizerHelp = useId()
  const [method, selectMethod] = useState<CuppingMethod | null>(null)
  const [together, setTogether] = useState(false)
  const [creating, setCreating] = useState(false)
  const [lots, setLots] = useState(['', ''])
  const [target, setTarget] = useState('2')
  const [error, setError] = useState('')
  const [code, setCode] = useState('')
  const [hostTastes,setHostTastes] = useState(true)
  const roomMethod = method === 'sca-103-2024' || method === 'sca-104-2024' ? method : null
  const canCreate = Boolean(roomMethod && onCreateRoom && groupMethods.includes(roomMethod))

  async function create() {
    if (!roomMethod || !onCreateRoom || !canCreate || creating) return
    const setup = normalizeRoomRoster({ method: roomMethod, lots, target: Number(target) })
    if (!setup) { setError('Введите разные названия лотов и число дегустаторов от 2 до 24.'); return }
    if (requiresOrganizerCode && !/^[a-f0-9]{64}$/.test(code.trim())) { setError('Введите одноразовый код ведущего.'); return }
    setCreating(true)
    setError('')
    try { await onCreateRoom({...setup,hostTastes},requiresOrganizerCode ? code.trim() : undefined); setCode('') }
    catch (failure) {
      setError(failure instanceof RoomCreationError ? failure.message :
        'Не удалось создать комнату. Проверьте соединение и попробуйте снова. Введённые данные сохранены на экране.')
    }
    finally { setCreating(false) }
  }

  return <section className="bmux-lab-group cupping-start" aria-labelledby={title}>
    <h2 id={title}>Начать каппинг</h2>
    <fieldset disabled={creating}>
      <legend>1. Формат каппинга</legend>
      {methods.map(option => <div key={option.id}>
        <label className="cupping-start-method"><input type="radio" name={title} value={option.id} checked={method === option.id}
          onChange={() => { selectMethod(option.id); setTogether(false); setError('') }} /> {option.label}</label>
      </div>)}
    </fieldset>
    {method && <fieldset className="cupping-start-mode" disabled={creating}>
      <legend>2. Как провести</legend>
      <button type="button" className="chip" onClick={event => { setError(''); setTogether(false); onSolo(method, event.currentTarget) }}>Самостоятельно</button>
      {canCreate && <button type="button" className="chip" aria-expanded={together} aria-controls={together ? roomForm : undefined}
        onClick={() => { setError(''); setTogether(value => !value) }}>Настроить комнату</button>}
      {!roomMethod ? <p className="small">Этот формат доступен для самостоятельного каппинга.</p> :
        !canCreate && <div>
          <p className="small" role="status">{checkingRooms ? 'Проверяем доступность комнат…' :
            onCreateRoom ? 'Комнаты для этого формата сейчас выключены. Самостоятельная оценка доступна.' :
              'Комнаты сейчас недоступны. Проверьте интернет или начните самостоятельно.'}</p>
          {!checkingRooms && onRetryRooms && <button type="button" className="chip" onClick={onRetryRooms}>Проверить ещё раз</button>}
        </div>}
    </fieldset>}
    {method && together && canCreate && <form id={roomForm} onSubmit={event => { event.preventDefault(); void create() }}>
      <fieldset disabled={creating}>
        <legend>3. Лоты и участники</legend>
        <div className="cupping-room-counts">
          <label>Число дегустаторов <input required name="scorers" type="number" min={2} max={24} value={target}
            onChange={event => { setTarget(event.target.value); setError('') }} /></label>
          <label htmlFor={lotCount}>Число лотов
            <select id={lotCount} name="lot-count" value={lots.length} onChange={event => {
              const count = Number(event.target.value)
              setLots(previous => Array.from({ length: count }, (_, i) => previous[i] ?? ''))
              setError('')
            }}>
              {Array.from({ length: 12 }, (_, i) => i + 1).map(count => <option key={count}>{count}</option>)}
            </select>
          </label>
        </div>
        {lots.map((lot, index) => <label key={index} style={{ display: 'block' }}>Лот {index + 1}
          <input required maxLength={80} name={'lot-' + (index + 1)} value={lot} onChange={event => {
            setLots(previous => previous.map((entry, i) => i === index ? event.target.value : entry))
            setError('')
          }} />
        </label>)}
        <p className="small">Это максимум. Начать можно, когда подключились хотя бы два дегустатора.</p>
        <label className="cupping-start-method"><input type="checkbox" name="host-tastes" checked={hostTastes}
          onChange={event => setHostTastes(event.target.checked)} /> Я тоже оцениваю кофе</label>
        <p className="small">{hostTastes
          ? 'Вы займёте одно место из указанного числа дегустаторов.'
          : 'Вы ведёте сессию, но не занимаете место дегустатора.'}</p>
      </fieldset>
      {requiresOrganizerCode && <fieldset disabled={creating}>
        <legend>Доступ ведущего</legend>
        <label>Одноразовый код ведущего
          <input required name="organizer-code" type="password" autoComplete="off" maxLength={70}
            aria-describedby={organizerHelp} value={code}
            onChange={event => { setCode(event.target.value); setError('') }} />
        </label>
        <p id={organizerHelp} className="small">Код выдаёт администратор закрытого пилота. В приложении его пока не получить. Гостям этот код не нужен: после создания комнаты появится QR для входа.</p>
      </fieldset>}
      <button type="submit" className="btn" disabled={creating}>{creating ? 'Создаём комнату…' : 'Создать комнату'}</button>
      {error && <p role="alert">{error}</p>}
    </form>}
  </section>
}
