import { formatRoute } from '../route'
import { WATER_TDS_BAND_LABEL } from '../water/tds'
import type { SameLotPlan } from './sameLotPlan'

export function SameLotRecipeCard({ selected, onRepeat, blocked }: {
  selected: SameLotPlan
  onRepeat: () => void
  blocked: boolean
}) {
  const { log, plan, evidence } = selected
  return <section className="card starter-recipe" aria-label="Рецепт из журнала для этой партии">
    <h2>Удачная чашка этой партии</h2>
    <p>{plan.doseG} г кофе · {plan.waterG} г воды · {plan.tempC} °C</p>
    <p className="small">
      {plan.beanRoastDate ? `Обжарка: ${plan.beanRoastDate}.` : 'Дата обжарки не записана.'}{' '}
      {plan.waterTdsBand ? `Выбрана та же категория воды: ${WATER_TDS_BAND_LABEL[plan.waterTdsBand]}. Состав воды не сверяли.` : 'Категория воды не записана.'}
    </p>
    <p className="small"><b>Почему этот план?</b> {evidence === 'repeat'
      ? 'В журнале ты выбрал «Повторить» для чашки из этой партии.'
      : `В журнале у чашки из этой партии отметка «Баланс» и оценка ${log.rating} из 5.`}</p>
    <button className="btn" type="button" disabled={blocked} onClick={onRepeat}>Заварить по плану из журнала</button>
    <a className="linkBtn" href={formatRoute({ name: 'entry', id: log.id })}>Открыть исходную чашку</a>
    <a className="linkBtn" href={formatRoute({ name: 'entry', id: log.id, intent: 'dose-trial' })}>Изменить один параметр</a>
  </section>
}
