import { useId, useState } from 'react'
import './cuppingStart.css'
import { normalizeRoomRoster, type RoomMethod, type RoomRoster } from './roomWorkflow'

const methods: ReadonlyArray<{id: RoomMethod; label: string}> = [
  { id: 'sca-103-2024', label: 'SCA-103 · Описание чашки' },
  { id: 'sca-104-2024', label: 'SCA-104 · Впечатление о качестве' },
  { id: 'sca-2004', label: 'Классический SCA' },
]

export function CuppingStart({ onSolo, onCreateRoom, requiresOrganizerCode = false, groupMethods = ['sca-104-2024'] }: {
  onSolo: (method: RoomMethod) => void
  /** Optional until an authenticated room transport is available. */
  onCreateRoom?: (setup: RoomRoster & {hostTastes?:boolean}, organizerCode?:string) => Promise<void>
  requiresOrganizerCode?:boolean
  groupMethods?:readonly RoomMethod[]
}) {
  const title = useId()
  const lotCount = useId()
  const [method, selectMethod] = useState<RoomMethod | null>(null)
  const [together, setTogether] = useState(false)
  const [creating, setCreating] = useState(false)
  const [lots, setLots] = useState(['', ''])
  const [target, setTarget] = useState('2')
  const [error, setError] = useState('')
  const [code, setCode] = useState('')
  const [hostTastes,setHostTastes] = useState(true)

  async function create() {
    if (!method || !onCreateRoom || creating) return
    const setup = normalizeRoomRoster({ method, lots, target: Number(target) })
    if (!setup) { setError('Введите разные названия лотов и число дегустаторов от 2 до 24.'); return }
    if (requiresOrganizerCode && !/^[a-f0-9]{64}$/.test(code.trim())) { setError('Введите одноразовый код ведущего.'); return }
    setCreating(true)
    setError('')
    try { await onCreateRoom({...setup,hostTastes},requiresOrganizerCode ? code.trim() : undefined); setCode('') }
    catch { setError('Не удалось создать комнату. Проверьте соединение и попробуйте снова. Введённые данные сохранены на экране.') }
    finally { setCreating(false) }
  }

  return <section className="bmux-lab-group cupping-start" aria-labelledby={title}>
    <h2 id={title}>Начать каппинг</h2>
    <fieldset disabled={creating}>
      <legend>Метод оценки</legend>
      {methods.map(option => <div key={option.id}>
        <label className="cupping-start-method"><input type="radio" name={title} value={option.id} checked={method === option.id}
          onChange={() => { selectMethod(option.id); setTogether(false); setError('') }} /> {option.label}</label>
      </div>)}
    </fieldset>
    {method && <div className="cupping-start-mode" role="group" aria-label="Как провести каппинг">
      <button type="button" className="chip" disabled={creating} onClick={() => { setError(''); setTogether(false); onSolo(method) }}>Самостоятельно</button>
      {onCreateRoom && groupMethods.includes(method) && <button type="button" className="chip" aria-expanded={together} disabled={creating}
        onClick={() => { setError(''); setTogether(value => !value) }}>Вместе</button>}
    </div>}
    {method && together && onCreateRoom && <form onSubmit={event => { event.preventDefault(); void create() }}>
      <fieldset disabled={creating}>
        <legend>Лоты и участники</legend>
        <label htmlFor={lotCount}>Число лотов</label>
        <select id={lotCount} name="lot-count" value={lots.length} onChange={event => {
          const count = Number(event.target.value)
          setLots(previous => Array.from({ length: count }, (_, i) => previous[i] ?? ''))
          setError('')
        }}>
          {Array.from({ length: 12 }, (_, i) => i + 1).map(count => <option key={count}>{count}</option>)}
        </select>
        {lots.map((lot, index) => <label key={index} style={{ display: 'block' }}>Лот {index + 1}
          <input required maxLength={80} name={'lot-' + (index + 1)} value={lot} onChange={event => {
            setLots(previous => previous.map((entry, i) => i === index ? event.target.value : entry))
            setError('')
          }} />
        </label>)}
        <label>Число дегустаторов <input required name="scorers" type="number" min={2} max={24} value={target}
          onChange={event => { setTarget(event.target.value); setError('') }} /></label>
        <p className="small">Это максимум. Начать можно, когда подключились хотя бы два дегустатора.</p>
        <label className="cupping-start-method"><input type="checkbox" name="host-tastes" checked={hostTastes}
          onChange={event => setHostTastes(event.target.checked)} /> Я тоже оцениваю кофе</label>
        <p className="small">{hostTastes
          ? 'Вы займёте одно место из указанного числа дегустаторов.'
          : 'Вы ведёте сессию, но не занимаете место дегустатора.'}</p>
        {requiresOrganizerCode && <label>Одноразовый код ведущего
          <input required name="organizer-code" type="password" autoComplete="off" maxLength={70} value={code}
            onChange={event => { setCode(event.target.value); setError('') }} />
        </label>}
        <button type="submit" className="btn">{creating ? 'Создаём комнату…' : 'Создать комнату'}</button>
      </fieldset>
      {error && <p role="alert">{error}</p>}
    </form>}
  </section>
}
