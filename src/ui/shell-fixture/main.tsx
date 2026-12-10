import { useRef, useState } from 'react'
import type { MouseEvent, ReactNode } from 'react'
import { Button, Surface } from '../foundation/primitives'
import { Shell } from '../shell/Shell'
import type { Section } from '../shell/Shell'

const history = [
  { name: 'Воскресный V60', details: 'V60 · Фруктовый, мягкий' },
  { name: 'Утренний фильтр', details: 'Фильтр · Сладкий, плотный' },
]

export function ShellFixture() {
  const [section, setSection] = useState<Section>(() => {
    const initial = new URLSearchParams(location.search).get('section')
    return initial === 'journal' || initial === 'lab' ? initial : 'today'
  })
  const [plan, setPlan] = useState<'repeat' | 'other' | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const close = useRef<HTMLButtonElement>(null)

  function openBrew(event: MouseEvent<HTMLButtonElement>, next: typeof plan = null) {
    if (!dialog.current || dialog.current.open) return
    // Let the browser restore the invoking control on close, before a later Tab/Enter.
    event.currentTarget.focus({ preventScroll: true })
    setPlan(next)
    dialog.current.showModal()
    close.current?.focus()
  }

  const views: Record<Section, ReactNode> = {
    today: <>
      <section className="bmux-shell-hero" aria-labelledby="bmux-repeat-title">
        <p className="bmux-shell-kicker">Повторить удачную чашку</p>
        <h2 id="bmux-repeat-title">Воскресный V60</h2>
        <ul className="bmux-shell-metrics" aria-label="План рецепта"><li>15 г кофе</li><li>250 г воды</li><li>93 °C</li></ul>
        <Button onClick={event => openBrew(event, 'repeat')}>Повторить чашку</Button>
      </section>
      <div className="bmux-shell-grid">
        <Surface title="Текущий кофе"><strong>Эфиопия · Guji</strong><p className="bmux-muted">Мытый кофе · тестовый профиль</p></Surface>
        <Surface title="Следующая проба"><p>Если захочешь сравнить чашки, измени только один параметр, остальное оставь прежним.</p></Surface>
      </div>
    </>,
    journal: <Surface title="Недавние чашки">
      <ul className="bmux-shell-history">{history.map(entry => (
        <li key={entry.name}><strong>{entry.name}</strong><p className="bmux-muted">{entry.details}</p></li>
      ))}</ul>
    </Surface>,
    lab: <div className="bmux-shell-grid bmux-lab-grid">
      <Surface title="Чашка"><p>Дегустация и экстракция. Фактических измерений в макете нет.</p></Surface>
      <Surface title="Зерно и помол"><p>Образцы и своя кофемолка. Без оценок точности и пересчёта кликов.</p></Surface>
      <Surface title="Среда"><p>Вода и условия. Измеренные параметры не указаны.</p></Surface>
    </div>,
  }

  return (
    <Shell section={section} onSection={setSection} onBrew={openBrew}>
      {views[section]}
      <dialog ref={dialog} className="bmux-shell-dialog" aria-labelledby="bmux-brew-title">
        <div className="bmux-shell-dialog-body">
          <h2 id="bmux-brew-title">Выбрать способ заваривания</h2>
          <p>Откроется только тестовый план. Таймер не запускается.</p>
          <Button onClick={() => setPlan('repeat')}>Повторить последнюю чашку</Button>
          <Button onClick={() => setPlan('other')}>Выбрать другой рецепт</Button>
          {plan === 'repeat' && <p><strong>Воскресный V60</strong> · 15 г кофе, 250 г воды, 93 °C.</p>}
          {plan === 'other' && <p><strong>Утренний фильтр</strong> · 18 г кофе, 300 г воды, 94 °C.</p>}
          <p role="status">{plan === 'repeat'
            ? 'План открыт: Воскресный V60. Таймер не запущен.'
            : plan === 'other' ? 'План открыт: Утренний фильтр. Таймер не запущен.' : ''}</p>
          <form method="dialog"><button className="bmux-button" ref={close}>Закрыть</button></form>
        </div>
      </dialog>
    </Shell>
  )
}
