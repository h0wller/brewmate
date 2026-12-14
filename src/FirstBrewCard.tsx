import { useId } from 'react'
import { firstBrewPlan } from './firstBrew'

function clock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

/** Presentation only. The parent owns navigation, the draft and persistence. */
export function FirstBrewCard({ onStart, onCreate }: {
  onStart: () => void
  onCreate: () => void
}) {
  const headingId = useId()
  const plan = firstBrewPlan()
  const timeline = plan.steps.reduce<{ start: number; end: number; target: number }[]>((intervals, step) => {
    const start = intervals.at(-1)?.end ?? 0
    return [...intervals, { start, end: start + step.duration, target: step.pourTo }]
  }, [])
  const totalS = timeline.at(-1)?.end ?? 0
  return (
    <section className="card" aria-labelledby={headingId} style={{ display: 'block', cursor: 'default' }}>
      <h2 id={headingId} style={{ fontSize: 20, margin: '0 0 8px' }}>Начни с первой чашки</h2>
      <p style={{ margin: '0 0 16px' }}>Как хочешь начать? Оба варианта работают без интернета.</p>
      <h3 style={{ fontSize: 17, margin: '0 0 6px' }}>Заварить по готовому плану</h3>
      <p style={{ margin: '0 0 6px', fontVariantNumeric: 'tabular-nums' }}>
        V60 · {plan.doseG} г кофе · {plan.waterG} г воды · {plan.tempC} °C
      </p>
      <p className="meta">Редактируемый пример на {totalS / 60} мин, не индивидуальная рекомендация.</p>
      <details>
        <summary style={{ minHeight: 44, paddingBlock: 10, cursor: 'pointer' }}>Посмотреть шаги V60</summary>
        <ol style={{ margin: '0 0 8px', paddingInlineStart: 24, fontVariantNumeric: 'tabular-nums' }}>
          {timeline.map(({ start, end, target }) => (
            <li key={start}>{clock(start)}–{clock(end)} · до {target} г</li>
          ))}
        </ol>
      </details>
      <button type="button" className="btn" onClick={onStart}>Начать с V60</button>
      <h3 style={{ fontSize: 17, margin: '16px 0 6px' }}>Настроить всё вручную</h3>
      <p className="meta">Откроется пустой рецепт: выбери способ и параметры сам.</p>
      <button type="button" className="btn secondary" onClick={onCreate}>Создать свой рецепт</button>
    </section>
  )
}
