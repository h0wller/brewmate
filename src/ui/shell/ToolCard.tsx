import { useState, type ReactNode } from 'react'

/** Сворачиваемая карточка-инструмент на экране «Лаборатория». Оболочка — базовый стиль .card. */
export function ToolCard({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <details className="card lab-tool-card" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>{title}</summary>
      {open && children}
    </details>
  )
}
