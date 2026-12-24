import { useId, useState } from 'react'
import { uid } from '../storage'
import { downloadText } from '../download'
import { concentrateSalts, saltAxis, type ConcentrateSalt } from './concentrates'
import {
  BOTTLES_KEY, bottleUnit, describeBottle, loadBottles, saltLabels, saveBottles,
  type ConcentrateAxis, type ConcentrateBottle,
} from './bottles'
import { parseAmount } from './profiles'

const axisLabel: Record<ConcentrateAxis, string> = { gh: 'GH', alkalinity: 'щёлочность' }

function amount(form: HTMLFormElement, name: string, label: string) {
  try { return parseAmount(String(new FormData(form).get(name) ?? '')) }
  catch { throw new Error(`${label}: введи число от нуля или оставь поле пустым.`) }
}

export function ConcentrateBottles({ onChanged }: { onChanged?: () => void }) {
  const title = useId()
  const [bottles, setBottles] = useState<ConcentrateBottle[] | null>(() => {
    try { return loadBottles() } catch { return null }
  })
  type Draft = { id: string; name: string; axis: ConcentrateAxis; salt?: ConcentrateSalt; massG?: number; finalMl?: number; finalG?: number; concentration?: number; concentrationMgKg?: number; basis?: 'mass'; source?: string; preparedOn?: string }
  const [draft, setDraft] = useState<Draft | null>(null)
  const [name, setName] = useState('')
  const [axis, setAxis] = useState<ConcentrateAxis>('gh')
  const [fromSalt, setFromSalt] = useState(true)
  const [basis, setBasis] = useState<'volume' | 'mass'>('volume')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  function open(bottle: Draft | null) {
    setDraft(bottle)
    setName(bottle?.name ?? '')
    setAxis(bottle?.axis ?? 'gh')
    setFromSalt(!bottle?.id || 'salt' in bottle)
    setBasis(bottle && bottle.id ? bottleUnit(bottle as ConcentrateBottle) : 'volume')
    setError('')
    setNotice('')
  }

  function commit(next: ConcentrateBottle[], message: string) {
    if (!bottles) return
    try {
      saveBottles(bottles, next)
      setBottles(next)
      onChanged?.()
      open(null)
      setNotice(message)
    } catch (e) {
      setError(e instanceof Error && !(e instanceof DOMException || e instanceof SyntaxError)
        ? e.message : 'Не удалось сохранить концентрат. Проверь доступ к хранилищу и свободное место.')
    }
  }

  function downloadRawBottles() {
    try {
      const raw = localStorage.getItem(BOTTLES_KEY)
      if (raw === null) throw new Error()
      downloadText('brewmate-concentrates-recovery.txt', raw, 'text/plain;charset=utf-8')
      setNotice('Создан файл восстановления без изменений. Это не полная резервная копия и не файл для обычного импорта.')
    } catch { setNotice('Не удалось прочитать исходные концентраты. Данные не изменены.') }
  }

  if (!bottles) return <div>
    <p role="alert">Не удалось прочитать концентраты. Данные не изменены.</p>
    <button type="button" className="btn secondary" onClick={downloadRawBottles}>Скачать исходные данные концентратов</button>
    <p role="status">{notice}</p>
  </div>

  const mass = basis === 'mass'
  const concUnit = mass ? 'мг/кг' : 'мг/л'

  return <details>
    <summary id={title}>Мои концентраты</summary>
    {draft ? <form className="water-mixer" aria-labelledby={title} onSubmit={event => {
      event.preventDefault()
      if (!name.trim()) { setError('Укажи название концентрата.'); return }
      const form = event.currentTarget
      try {
        const source = String(new FormData(form).get('source') ?? '').trim() || undefined
        const preparedOn = String(new FormData(form).get('prepared-on') ?? '').trim() || undefined
        const base = { id: draft.id || uid(), name: name.trim(), axis, source, preparedOn }
        let bottle: ConcentrateBottle
        if (fromSalt) {
          // An axis without a matching salt form has no recipe to record.
          const salt = String(new FormData(form).get('salt') ?? '') as ConcentrateSalt
          if (!concentrateSalts.includes(salt) || saltAxis(salt) !== axis) {
            setError('Выбери точную форму соли для этой оси по этикетке.')
            return
          }
          const massG = amount(form, 'mass', 'Масса соли')
          if (!massG) throw new Error('Масса соли должна быть больше нуля.')
          if (mass) {
            const finalG = amount(form, 'final-mass', 'Масса готового раствора')
            if (!finalG) throw new Error('Масса готового раствора должна быть больше нуля.')
            if (massG >= finalG) throw new Error('Масса соли должна быть меньше массы готового раствора.')
            bottle = { ...base, basis: 'mass', salt, massG, finalG }
          } else {
            const finalMl = amount(form, 'final-volume', 'Объём готового концентрата')
            if (!finalMl) throw new Error('Объём готового концентрата должен быть больше нуля.')
            bottle = { ...base, salt, massG, finalMl }
          }
        } else if (mass) {
          const concentrationMgKg = amount(form, 'concentration-mass', 'Концентрация')
          if (!concentrationMgKg) throw new Error('Концентрация должна быть больше нуля.')
          bottle = { ...base, basis: 'mass', concentrationMgKg }
        } else {
          const concentration = amount(form, 'concentration', 'Концентрация')
          if (!concentration) throw new Error('Концентрация должна быть больше нуля.')
          bottle = { ...base, concentration }
        }
        commit(draft.id ? bottles.map(b => b.id === draft.id ? bottle : b) : [bottle, ...bottles], 'Концентрат сохранён')
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Проверь введённые числа.')
      }
    }}>
      <label>Название концентрата
        <input required value={name} onChange={event => setName(event.target.value)} />
      </label>
      <label>Что добавляет концентрат
        <select name="axis" value={axis} onChange={event => { setAxis(event.currentTarget.value as ConcentrateAxis) }}>
          <option value="gh">Жёсткость (GH)</option>
          <option value="alkalinity">Щёлочность</option>
        </select>
      </label>
      <label>Считать по
        <select value={basis} disabled={!!draft.id} onChange={event => setBasis(event.currentTarget.value as 'volume' | 'mass')}>
          <option value="volume">Объёму: мл и мг/л</option>
          <option value="mass">Массе: г и мг/кг</option>
        </select>
      </label>
      <label>Как записан концентрат
        <select value={fromSalt ? 'salt' : 'known'} onChange={event => setFromSalt(event.currentTarget.value === 'salt')}>
          <option value="salt">По соли: масса и конечный {mass ? 'вес раствора' : 'объём'}</option>
          <option value="known">Известная концентрация</option>
        </select>
      </label>
      {fromSalt ? <>
        <label>Точная форма соли<select name="salt" defaultValue={draft.salt ?? ''} required>
          <option value="" disabled>Выбери по этикетке</option>
          {concentrateSalts.filter(salt => saltAxis(salt) === axis)
            .map(salt => <option key={salt} value={salt}>{saltLabels[salt]}</option>)}
        </select></label>
        <label>Масса соли, г<input name="mass" inputMode="decimal" required
          defaultValue={draft.massG ?? ''} /></label>
        {mass ? <>
          <label>Масса готового раствора, г<input name="final-mass" inputMode="decimal" required
            defaultValue={draft.finalG ?? ''} /></label>
          <p>Конечная масса: сначала раствори соль, затем долей до этой массы. Граммы не приравнены к миллилитрам.</p>
        </> : <>
          <label>Объём готового концентрата, мл<input name="final-volume" inputMode="decimal" required
            defaultValue={draft.finalMl ?? ''} /></label>
          <p>Конечный объём: сначала раствори соль, затем долей до этого объёма.</p>
        </>}
        <p>Расчёт номинальный: не учитывает примеси или минералы основы. Если форма не указана, соль не пищевая или виден осадок — не используй этот расчёт.</p>
      </> : <label>Концентрация по оси {axisLabel[axis]}, {concUnit} CaCO₃
        <input key={basis} name={mass ? 'concentration-mass' : 'concentration'} inputMode="decimal" required
          defaultValue={(mass ? draft.concentrationMgKg : draft.concentration) ?? ''} />
      </label>}
      <label>Дата приготовления (необязательно)
        <input name="prepared-on" placeholder="Например, 2026-12-20" defaultValue={draft.preparedOn ?? ''} />
      </label>
      <label>Источник данных (необязательно)
        <input name="source" placeholder="Например, этикетка или свой расчёт по соли" defaultValue={draft.source ?? ''} />
      </label>
      {error && <p role="alert">{error}</p>}
      <button className="btn" type="submit">Сохранить концентрат</button>
      <button className="btn secondary" type="button" onClick={() => open(null)}>Отмена</button>
      {draft.id && <button className="btn danger" type="button" onClick={() => {
        if (window.confirm('Удалить концентрат «' + draft.name + '»?')) {
          commit(bottles.filter(b => b.id !== draft.id), 'Концентрат удалён')
        }
      }}>Удалить концентрат</button>}
    </form> : <>
      <p>Один раз запиши, из чего и как приготовлен каждый концентрат. Потом выбирай его в «Подобрать дозы» или в калькуляторе смеси ниже — концентрация подставится сама. Концентраты хранятся на этом устройстве и входят в резервную копию.</p>
      <button className="btn" onClick={() => open({ id: '', name: '', axis: 'gh' })}>Добавить концентрат</button>
      <p role="status">{notice}</p>
      {bottles.map(bottle => <div className="card library-record" key={bottle.id}>
        <button type="button" className="library-record-primary grow" onClick={() => open(bottle)}>
          <span className="library-record-title">{bottle.name}</span>
          <span className="meta">{describeBottle(bottle)}</span>
        </button>
      </div>)}
    </>}
  </details>
}
