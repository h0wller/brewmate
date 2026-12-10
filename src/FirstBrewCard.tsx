import { useId } from 'react'
import { firstBrewPlan } from './firstBrew'

/** Presentation only. The parent owns navigation, the draft and persistence. */
export function FirstBrewCard({ onStart, onCreate }: {
  onStart: () => void
  onCreate: () => void
}) {
  const headingId = useId()
  const plan = firstBrewPlan()
  const totalS = plan.steps.reduce((sum, step) => sum + step.duration, 0)
  return (
    <section className="card" aria-labelledby={headingId} style={{ display: 'block', cursor: 'default' }}>
      <h2 id={headingId} style={{ fontSize: 20, margin: '0 0 8px' }}>Начни с первой чашки</h2>
      <p style={{ margin: '0 0 16px' }}>Завари кофе, оцени вкус и выбери следующий эксперимент.</p>
      <h3 style={{ fontSize: 17, margin: '0 0 6px' }}>Стартовый V60</h3>
      <p style={{ margin: '0 0 6px', fontVariantNumeric: 'tabular-nums' }}>
        {plan.doseG} г кофе · {plan.waterG} г воды · {plan.tempC}°C
      </p>
      <p className="meta">Редактируемый пример: {totalS / 60} мин, {plan.steps.length} этапа. Не индивидуальная рекомендация.</p>
      <button type="button" className="btn" onClick={onStart}>Начать с V60</button>
      <button type="button" className="btn secondary" onClick={onCreate}>Создать свой рецепт</button>
    </section>
  )
}
