import { useEffect, useState } from 'react'
import { cachedCatalog, GEAR_SOURCE, refreshCatalog } from './deviceCatalog'

function Models() {
  const [catalog, setCatalog] = useState(() => cachedCatalog(() => localStorage))
  const [status, setStatus] = useState('')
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

  return <>
    <h3>Весы</h3>
    <p><strong>FUTULA / LFSmart</strong>: драйвер есть. Совместимость конкретной модели и браузера нужно подтвердить.</p>
    <p>Другие модели из CoffeeJSON. Подключение в BrewMate не подтверждено:</p>
    <ul>{catalog.scales.map(model => <li key={model.id}>{model.label}</li>)}</ul>
    <h3>Рефрактометры</h3>
    <p><strong>DiFluid R2</strong>: экспериментальный просмотр показаний в «Лаборатории».</p>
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
