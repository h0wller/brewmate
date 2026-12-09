import { useLayoutEffect, useRef } from 'react'
import type { MouseEvent, ReactNode } from 'react'
import { Button, CompanionMark } from '../foundation/primitives'
import './shell.css'

const items = [
  { id: 'today', label: 'Сегодня', icon: 'M6 14 12 8l6 6v7H6z M10 21v-5h4v5' },
  { id: 'journal', label: 'Журнал', icon: 'M6 3h12v18H6z M9 7h6 M9 11h6 M9 15h4' },
  { id: 'lab', label: 'Лаборатория', icon: 'M9 3h6 M10 3v7l-4 8a2 2 0 0 0 2 3h8a2 2 0 0 0 2-3l-4-8V3 M8 15h8' },
] as const

export type Section = (typeof items)[number]['id']

export function Shell({ section, onSection, onBrew, children }: {
  section: Section
  onSection: (next: Section) => void
  onBrew: (event: MouseEvent<HTMLButtonElement>) => void
  children: ReactNode
}) {
  const title = useRef<HTMLHeadingElement>(null)
  const pendingFocus = useRef(false)
  const focusHeading = () => title.current?.focus()

  useLayoutEffect(() => {
    if (!pendingFocus.current) return
    pendingFocus.current = false
    title.current?.focus()
  }, [section])

  return (
    <div data-bmux data-theme="system" data-density="comfortable" className="bmux-shell">
      <a className="bmux-skip" href="#bmux-shell-title" onClick={event => {
        event.preventDefault()
        focusHeading()
      }}>К содержанию</a>
      <header className="bmux-shell-header">
        <CompanionMark />
        <div><p className="bmux-shell-brand">BrewMate</p><p className="bmux-shell-caption">Локальный макет · тестовые данные</p></div>
      </header>
      <div className="bmux-shell-rail">
        <Button primary onClick={onBrew}>Заварить</Button>
        <nav aria-label="Основная навигация">
          {items.map(item => (
            <a key={item.id} href={'?section=' + item.id}
              aria-current={section === item.id ? 'page' : undefined}
              onClick={event => {
                if (event.button !== 0 || event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return
                event.preventDefault()
                if (section === item.id) focusHeading()
                else {
                  pendingFocus.current = true
                  onSection(item.id)
                }
              }}>
              <svg aria-hidden="true" focusable="false" width="24" height="24" viewBox="0 0 24 24"
                fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                <path d={item.icon} />
              </svg>
              <span>{item.label}</span>
            </a>
          ))}
        </nav>
      </div>
      <main className="bmux-shell-main" aria-labelledby="bmux-shell-title">
        <div className="bmux-shell-content">
          <h1 id="bmux-shell-title" ref={title} tabIndex={-1}>{items.find(item => item.id === section)?.label}</h1>
          {children}
        </div>
      </main>
    </div>
  )
}
