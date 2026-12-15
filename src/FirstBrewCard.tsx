import { Icon } from './ui/shell/Icon'
import { firstBrewPlan } from './firstBrew'

function clock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

/** Presentation only. The parent owns navigation, the draft and persistence. */
export function FirstBrewCard({ onStart, onCreate }: {
  onStart: () => void
  onCreate: () => void
}) {
  const plan = firstBrewPlan()
  const timeline = plan.steps.reduce<{ start: number; end: number; target: number }[]>((intervals, step) => {
    const start = intervals.at(-1)?.end ?? 0
    return [...intervals, { start, end: start + step.duration, target: step.pourTo }]
  }, [])
  const totalS = timeline.at(-1)?.end ?? 0
  return (
    <section aria-label="Начни с первой чашки">
      <div className="starter">
        <h2 className="starter-label">Заварить по готовому плану</h2>
        <p className="starter-title">Пуровер V60</p>
        <p className="starter-note">Стартовый рецепт. Перед завариванием можно изменить любой параметр.</p>
        <dl className="brew-facts">
          <div><dt><Icon name="bean" />Кофе</dt><dd>{plan.doseG} г</dd></div>
          <div><dt><Icon name="water" />Вода</dt><dd>{plan.waterG} г</dd></div>
          <div><dt><Icon name="heat" />Нагрев</dt><dd>{plan.tempC} °C</dd></div>
          <div><dt><Icon name="clock" />Время</dt><dd>{clock(totalS)}</dd></div>
        </dl>
        <div className="starter-actions">
          <button type="button" className="btn" onClick={onStart}>Начать с V60 <Icon name="arrow" /></button>
          <details>
            <summary>Посмотреть шаги V60 <Icon name="down" size={16} /></summary>
            <ol>
              {timeline.map(({ start, end, target }) => (
                <li key={start}>{clock(start)}–{clock(end)} · до {target} г</li>
              ))}
            </ol>
          </details>
        </div>
      </div>
      <div className="manual-plan">
        <span className="manual-icon"><Icon name="sliders" size={26} /></span>
        <div>
          <h3>Настроить всё вручную</h3>
          <p>Выбери способ заваривания, пропорции и шаги пролива.</p>
        </div>
        <button type="button" onClick={onCreate}><Icon name="plus" />Создать свой рецепт</button>
      </div>
    </section>
  )
}
