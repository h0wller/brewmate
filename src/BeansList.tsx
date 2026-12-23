import { useEffect, useId, useRef, useState } from 'react'
import { FirstBagEntry } from './FirstBagEntry'
import type { PackageLabel } from './ai/packageLabel'
import type { BeanProfile } from './types'
import { LEVEL_LABEL, localDay, recordedRoastDate } from './beans/engine'
import { beanProcessLabel } from './beans/processLabel'

type BeanOrder = 'default' | 'newest' | 'oldest'

export function BeansList({ beans, onOpen, onCreate, onDelete }: {
  beans: BeanProfile[]
  onOpen: (id: string) => void
  onCreate: (label: PackageLabel) => Promise<boolean>
  onDelete: (id: string) => void
}) {
  const [adding, setAdding] = useState(false)
  const addButton = useRef<HTMLButtonElement>(null)
  const returnFocus = useRef(false)
  useEffect(() => {
    if (!adding && returnFocus.current) {
      returnFocus.current = false
      addButton.current?.focus()
    }
  }, [adding])
  const [query, setQuery] = useState('')
  const [order, setOrder] = useState<BeanOrder>('default')
  const searchId = useId()
  const orderId = useId()
  const today = localDay(new Date())
  const term = query.trim().toLowerCase()
  const matches = term ? beans.filter(bean =>
    [bean.name, bean.origin, bean.process,
      typeof bean.process === 'string' ? beanProcessLabel(bean.process) : undefined].some(field =>
      typeof field === 'string' && field.toLowerCase().includes(term))) : beans
  const visibleBeans = matches.map(bean => ({ bean, roastDate: recordedRoastDate(bean.roastDate, today) }))
  if (order !== 'default') {
    visibleBeans.sort(({ roastDate: first }, { roastDate: second }) => {
      if (first === second) return 0
      if (first === null) return 1
      if (second === null) return -1
      return (first < second ? -1 : 1) * (order === 'oldest' ? 1 : -1)
    })
  }

  if (adding) return <div>
    <div className="header"><h1>Зерно 🫘</h1></div>
    <FirstBagEntry onConfirm={onCreate} onCancel={() => { returnFocus.current = true; setAdding(false) }} />
  </div>

  return (
    <div>
      <div className="header">
        <h1>Зерно 🫘</h1>
        <button ref={addButton} type="button" className="btn" style={{ width: 'auto', marginTop: 0, padding: '10px 18px' }}
          aria-label="Добавить зерно" onClick={() => setAdding(true)}>+</button>
      </div>

      {beans.length > 0 && (
        <>
          <div className="row">
            <label htmlFor={searchId}>Поиск зерна</label>
            <input id={searchId} type="search" value={query}
              placeholder="Название, регион или обработка"
              style={{ minWidth: 0, minHeight: 44 }}
              onChange={event => setQuery(event.target.value)} />
          </div>
          <div className="row">
            <label htmlFor={orderId}>Порядок зерна</label>
            <select id={orderId} value={order} style={{ minWidth: 0, minHeight: 44 }}
              onChange={event => {
                const value = event.currentTarget.value
                if (value === 'default' || value === 'newest' || value === 'oldest') setOrder(value)
              }}>
              <option value="default">Порядок библиотеки</option>
              <option value="newest">Сначала новые обжарки</option>
              <option value="oldest">Сначала ранние обжарки</option>
            </select>
          </div>
          <div role="status" className={term ? 'small' : undefined}>
            {term && (visibleBeans.length ? `Найдено: ${visibleBeans.length}` : 'Ничего не найдено')}
          </div>
        </>
      )}

      {visibleBeans.map(({ bean: b, roastDate }) => (
        <div className="card library-record" key={b.id}>
          <button type="button" className="library-record-primary grow" onClick={() => onOpen(b.id)}>
            <span className="library-record-title">{b.name || 'Без названия'}</span>
            <span className="meta">
              {[b.origin, b.process, b.roastLevel && LEVEL_LABEL[b.roastLevel]]
                .filter(Boolean).join(' · ') || 'нет данных'}
            </span>
            <span className="meta" style={{ fontVariantNumeric: 'tabular-nums' }}>
              {roastDate ? `Обжарка: ${roastDate.split('-').reverse().join('.')}`
                : b.roastDate ? 'Нет корректной даты обжарки' : 'Дата обжарки не указана'}
            </span>
          </button>
          <button type="button" className="library-record-action x" aria-label={`Удалить: ${b.name || 'Без названия'}`}
            onClick={() => onDelete(b.id)}>×</button>
        </div>
      ))}

      {beans.length === 0 && <div className="small">Добавь первое зерно 🫘</div>}
    </div>
  )
}