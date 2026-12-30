import { useRoute } from '../../useRoute'
import { GlossaryBrowser } from '../../beans/GlossaryBrowser'
import { previewLocale } from '../../i18n/firstBagMessages'
import { WaterProfiles } from '../../water/WaterProfiles'
import { Icon } from './Icon'
import { useId } from 'react'
import { EspressoLab } from '../../extraction/espresso/EspressoLab'
import { R2ReadOnlyTool } from '../../extraction/readonlyLab/R2ReadOnlyTool'
import { EquipmentCatalog } from '../../equipment/EquipmentCatalog'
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
    <nav className="tabs bmux-live-tabs" data-section={section} aria-label="Основная навигация">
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
      <button type="button" className="bmux-live-brew"
        aria-current={section === 'brew' ? 'page' : undefined} onClick={onBrew}>
        <svg aria-hidden="true" focusable="false" width="22" height="22" viewBox="0 0 24 24"
          fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5 8h12v6a5 5 0 0 1-5 5h-2a5 5 0 0 1-5-5z M17 9h2a2 2 0 0 1 0 4h-2 M4 22h15 M8 3v2 M12 3v2" />
        </svg>
        <span className="bmux-nav-label">Рецепты</span>
      </button>
    </nav>
  )
}

const groups = [
  { title: 'Каждый день', emphasis: 'primary', items: [
    { label: 'Зерно', detail: 'Мои пачки и профили кофе', icon: 'bean', route: { name: 'beans' } },
  ] },
  { title: 'Инструменты', emphasis: 'tools', items: [
    { label: 'Вода', detail: 'Профили и состав воды', icon: 'water', route: { name: 'lab', tool: 'water' } },
    { label: 'Моя кофемолка', detail: 'Модель и настройки', icon: 'grinder', route: { name: 'grinder' } },
    { label: 'Анализ помола', detail: 'Замеры и помощь с настройкой', icon: 'lens', route: { name: 'grind' } },
    { label: 'Справочник', detail: 'Разновидности, обработка, происхождение', icon: 'bean', route: { name: 'lab', tool: 'glossary' } },
    { label: 'Эспрессо', detail: 'Доза, выход, TDS и следующая проба', icon: 'cup', route: { name: 'lab', tool: 'espresso' } },
  ] },
  { title: 'Дегустации', emphasis: 'cupping', items: [
    { label: 'Каппинг', detail: 'Дегустации и оценки', icon: 'cup', route: { name: 'cupping' } },
  ] },
] as const

export function LabHome({ onOpen }: { onOpen: (route: Route) => void }) {
  const labId = useId()
  const route = useRoute()
  if (route.name === 'lab' && route.tool === 'water') return <WaterProfiles onBack={() => onOpen({ name: 'lab' })} />
  if (route.name === 'lab' && route.tool === 'espresso') return <EspressoLab onBack={() => onOpen({name:'lab'})} onOpenJournal={() => onOpen({name:'journal'})} />
  if (route.name === 'lab' && route.tool === 'glossary') return <GlossaryBrowser locale={previewLocale(window.location.search)} onBack={() => onOpen({ name: 'lab' })} />
  return (
    <div className="bmux-lab-home">
      <h1>Лаборатория</h1>
      {groups.map((group, index) => (
        <section key={group.title} className={'bmux-lab-group bmux-lab-' + group.emphasis} aria-labelledby={labId + index}>
          <h2 id={labId + index}>{group.title}</h2>
          <div className="bmux-lab-items">{group.items.map((item, itemIndex) => (
            <button type="button" key={item.label} aria-label={item.label} aria-describedby={`${labId}-${index}-${itemIndex}`}
              className="bmux-lab-link" onClick={() => onOpen(item.route)}>
              <Icon name={item.icon} size={24} />
              <span><strong>{item.label}</strong><small id={`${labId}-${index}-${itemIndex}`}>{item.detail}</small></span>
              <Icon name="arrow" size={18} />
            </button>
          ))}</div>
        </section>
      ))}
      <section className="bmux-lab-group bmux-lab-secondary" aria-labelledby={labId + '-extra'}>
        <h2 id={labId + '-extra'}>Дополнительно</h2>
        <button type="button" className="bmux-lab-link" aria-label="Настройки"
          aria-describedby={labId + '-settings'} onClick={() => onOpen({ name: 'settings' })}>
          <Icon name="settings" size={24} />
          <span><strong>Настройки</strong><small id={labId + '-settings'}>Резервная копия и синхронизация</small></span>
          <Icon name="arrow" size={18} />
        </button>
        <EquipmentCatalog />
        <p className="small bmux-lab-experiment">Эксперимент · показания R2 не сохраняются</p>
        <R2ReadOnlyTool />
      </section>
    </div>
  )
}
