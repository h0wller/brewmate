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
    <p><strong>FUTULA / LFSmart</strong>: драйвер есть, но физическая совместимость конкретной модели и браузера не подтверждена.</p>
    <p>На iPhone и iPad откройте BrewMate в Bluefy: в Safari и установленной веб-версии подключение весов недоступно. Без весов таймер работает как обычно.</p>
    <p>Модели из CoffeeJSON, для которых в BrewMate нет драйвера — подключить их сейчас нельзя:</p>
    <ul>{catalog.scales.map(model => <li key={model.id}><span>{model.label}</span> — драйвера нет</li>)}</ul>
    <p>Список моделей выше — реестр CoffeeJSON, а не список поддерживаемых устройств.</p>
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
