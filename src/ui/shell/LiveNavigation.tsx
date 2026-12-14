import { useId } from 'react'
import { R2ReadOnlyTool } from '../../extraction/readonlyLab/R2ReadOnlyTool'
import type { Route, ShellSection } from '../../route'

const sections = [
  { id: 'today', label: 'Сегодня', route: { name: 'brew' }, icon: 'M6 14 12 8l6 6v7H6z M10 21v-5h4v5' },
  { id: 'journal', label: 'Журнал', route: { name: 'journal' }, icon: 'M6 3h12v18H6z M9 7h6 M9 11h6 M9 15h4' },
  { id: 'lab', label: 'Лаборатория', route: { name: 'lab' }, icon: 'M9 3h6 M10 3v7l-4 8a2 2 0 0 0 2 3h8a2 2 0 0 0 2-3l-4-8V3 M8 15h8' },
] as const

export function LiveNavigation({ section, onOpen, onBrew }: {
  section: ShellSection
  onOpen: (route: Route) => void
  onBrew: () => void
}) {
  return (
    <nav className="tabs bmux-live-tabs" aria-label="Основная навигация">
      {sections.map(item => (
        <button key={item.id} type="button" className={section === item.id ? 'on' : ''}
          aria-current={section === item.id ? 'page' : undefined} onClick={() => onOpen(item.route)}>
          <svg aria-hidden="true" focusable="false" width="22" height="22" viewBox="0 0 24 24"
            fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <path d={item.icon} />
          </svg>
          <span className="bmux-nav-label">{item.label}</span>
        </button>
      ))}
      <button type="button" className="bmux-live-brew" onClick={onBrew}>
        <svg aria-hidden="true" focusable="false" width="22" height="22" viewBox="0 0 24 24"
          fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5 8h12v6a5 5 0 0 1-5 5h-2a5 5 0 0 1-5-5z M17 9h2a2 2 0 0 1 0 4h-2 M4 22h15 M8 3v2 M12 3v2" />
        </svg>
        <span className="bmux-nav-label">Заварить</span>
      </button>
    </nav>
  )
}

const groups: { title: string; items: { label: string; detail: string; route: Route }[] }[] = [
  { title: 'Чашка', items: [
    { label: 'Каппинг', detail: 'Дегустации и оценки', route: { name: 'cupping' } },
  ] },
  { title: 'Зерно и помол', items: [
    { label: 'Зерно', detail: 'Профили и информация о кофе', route: { name: 'beans' } },
    { label: 'Моя кофемолка', detail: 'Модель и настройки', route: { name: 'grinder' } },
    { label: 'Анализ помола', detail: 'Замеры и помощь с настройкой', route: { name: 'grind' } },
  ] },
  { title: 'Служебные инструменты', items: [
    { label: 'Настройки', detail: 'Резервная копия и синхронизация', route: { name: 'settings' } },
    { label: 'AI-тест', detail: 'Проверка распознавания', route: { name: 'bench' } },
    { label: 'Настройки AI', detail: 'Параметры подключения', route: { name: 'ai' } },
  ] },
]

export function LabHome({ onOpen }: { onOpen: (route: Route) => void }) {
  const labId = useId()
  return (
    <div className="bmux-lab-home">
      <span className="bmux-kicker">BrewMate</span>
      <h1>Лаборатория</h1>
      {groups.map((group, index) => (
        <section key={group.title} className="bmux-lab-group" aria-labelledby={labId + index}>
          <h2 id={labId + index}>{group.title}</h2>
          {group.title === 'Чашка' && <R2ReadOnlyTool />}
          {group.items.map(item => (
            <button type="button" key={item.label} aria-label={item.label}
              className="bmux-lab-link" onClick={() => onOpen(item.route)}>
              <span><strong>{item.label}</strong><small>{item.detail}</small></span>
              <span aria-hidden="true">›</span>
            </button>
          ))}
        </section>
      ))}
    </div>
  )
}
