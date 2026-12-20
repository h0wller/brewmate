import { useEffect, useId, useRef, useState } from 'react'
import { cachedCatalog, GEAR_SOURCE, refreshCatalog } from './deviceCatalog'

import './equipmentCatalog.css'

const categories = [
  ['scale', 'Весы'],
  ['grinder', 'Кофемолки'],
  ['brewer', 'Устройства для заваривания'],
  ['kettle', 'Чайники'],
  ['basket', 'Корзины для эспрессо'],
] as const

function Models() {
  const [catalog, setCatalog] = useState(() => cachedCatalog(() => localStorage))
  const [status, setStatus] = useState('')
  const [query, setQuery] = useState('')
  const searchId = useId()
  const searchRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const current = cachedCatalog(() => localStorage)
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 5_000)
    let active = true
    refreshCatalog(current, () => localStorage, controller.signal).then(result => {
      if (active) setCatalog(result)
    }).catch(() => {
      if (active) setStatus('Источник недоступен или не прошёл проверку. Показан последний доступный список.')
    }).finally(() => clearTimeout(timeout))
    return () => { active = false; clearTimeout(timeout); controller.abort() }
  }, [])

  const groups = categories.map(([role, title]) => ({
    title, models: catalog.models.filter(model => model.roles.includes(role)),
  }))
  const other = catalog.models.filter(model => model.roles.every(role => !categories.some(([known]) => known === role)))
  const allGroups = [...groups, { title: 'Другое оборудование', models: other }]
  const term = query.trim().toLowerCase()
  const matches = allGroups
    .map(group => ({ title: group.title, models: group.models.filter(model => model.label.toLowerCase().includes(term)) }))
    .filter(group => group.models.length > 0)
  const matchedIds = new Set<string>()
  for (const group of matches) for (const model of group.models) matchedIds.add(model.id)
  const matchCount = matchedIds.size
  return <>
    <h3>Реестр CoffeeJSON: {catalog.models.length} моделей</h3>
    <p>Это справочник, а не список поддерживаемых устройств. Запись здесь не означает, что есть драйвер или что подключение проверено.</p>
    <div className="row">
      <label htmlFor={searchId}>Поиск по моделям</label>
      <input ref={searchRef} id={searchId} type="search" value={query}
        placeholder="Например, Acaia Lunar"
        style={{ minWidth: 0, minHeight: 44 }}
        onChange={event => setQuery(event.target.value)} />
    </div>
    {query && <button type="button" className="btn secondary"
      onClick={() => { setQuery(''); searchRef.current?.focus() }}>Очистить поиск</button>}
    {term && <p className="small" role="status">
      {matchCount > 0 ? `Найдено моделей: ${matchCount}` : 'Ничего не найдено. Проверьте название модели или очистите поиск.'}
    </p>}
    {term ? matches.map(({ title, models }) => (
      <section className="equipment-category" key={title} aria-label={`${title} (${models.length})`}>
        <h4>{title} ({models.length})</h4>
        <ul>{models.map(model => <li key={model.id}>{model.label}</li>)}</ul>
      </section>
    )) : allGroups.filter(group => group.models.length > 0).map(({ title, models }) => (
      <details className="equipment-category" key={title}>
        <summary>{title} ({models.length})</summary>
        <ul>{models.map(model => <li key={model.id}>{model.label}</li>)}</ul>
      </details>
    ))}
    <h3>Подключение весов</h3>
    <p><strong>FUTULA / LFSmart</strong>: драйвер есть, но физическая совместимость конкретной модели и браузера не подтверждена.</p>
    <p>На iPhone и iPad откройте BrewMate в Bluefy: в Safari и установленной веб-версии подключение весов недоступно. Без весов таймер работает как обычно.</p>
    <h3>Рефрактометры</h3>
    <p><strong>DiFluid R2</strong>: экспериментальный драйвер есть. В «Лаборатории» можно смотреть живые показания, а в карточке чашки — прикрепить подтверждённый замер.</p>
    <p>Физически проверено владельцем ранее, не на текущей сборке: один замер DFT-R102/V230 на iPhone через Bluefy (получение, показ, сохранение). Другие модели, прошивки и браузеры, а также перезагрузка, расчёт EY, среднее и восстановление не подтверждены. На iPhone для живых показаний откройте BrewMate в Bluefy; TDS также можно ввести вручную.</p>
    <p>Реестр моделей: <a href={GEAR_SOURCE}>CoffeeJSON</a>, версия {catalog.sourceVersion}.
      При открытии онлайн BrewMate проверяет обновление списка не чаще раза в сутки после успешной проверки.</p>
    <p className="small" role="status">{status}</p>
  </>
}

export function EquipmentCatalog() {
  const [open, setOpen] = useState(false)
  return <details className="card" style={{ display: 'block' }} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary style={{ minHeight: 44, alignContent: 'center' }}>Каталог оборудования</summary>
    {open && <Models />}
  </details>
}
