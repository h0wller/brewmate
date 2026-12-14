import { useId, useState } from 'react'
import type { BeanProfile } from './types'
import { LEVEL_LABEL } from './beans/engine'
import { beanProcessLabel } from './beans/processLabel'
import { clickableProps } from './a11y'

function localDay(now: Date): string {
  return [String(now.getFullYear()).padStart(4, '0'), String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0')].join('-')
}

function recordedRoastDate(value: BeanProfile['roastDate'], today: string): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000') || value > today) return null
  const parsed = new Date(value + 'T00:00:00Z')
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : null
}

type BeanOrder = 'default' | 'newest' | 'oldest'

export function BeansList({ beans, onOpen, onCreate, onDelete }: {
  beans: BeanProfile[]
  onOpen: (id: string) => void
  onCreate: () => void
  onDelete: (id: string) => void
}) {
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

  return (
    <div>
      <div className="header">
        <h1>Зерно 🫘</h1>
        <button className="btn" style={{ width: 'auto', marginTop: 0, padding: '10px 18px' }}
          aria-label="Добавить зерно" onClick={onCreate}>+</button>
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
        <div className="card" key={b.id} {...clickableProps(() => onOpen(b.id))}>
          <div className="grow">
            <div>{b.name || 'Без названия'}</div>
            <div className="meta">
              {[b.origin, b.process, b.roastLevel && LEVEL_LABEL[b.roastLevel]]
                .filter(Boolean).join(' · ') || 'нет данных'}
            </div>
            <div className="meta" style={{ fontVariantNumeric: 'tabular-nums' }}>
              {roastDate ? `Обжарка: ${roastDate.split('-').reverse().join('.')}`
                : b.roastDate ? 'Нет корректной даты обжарки' : 'Дата обжарки не указана'}
            </div>
          </div>
          <button className="x" aria-label={`Удалить: ${b.name || 'Без названия'}`}
            onClick={e => { e.stopPropagation(); onDelete(b.id) }}>×</button>
        </div>
      ))}

      {beans.length === 0 && <div className="small">Добавь первое зерно 🫘</div>}
    </div>
  )
}