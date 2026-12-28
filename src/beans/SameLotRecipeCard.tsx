import type { ReactNode } from 'react'
import { formatRoute } from '../route'
import { WATER_TDS_BAND_LABEL } from '../water/tds'
import type { SameLotPlan } from './sameLotPlan'
import type { Locale } from '../i18n/firstBagMessages'
import { englishPlanFacts, englishTdsBands } from '../i18n/starterMessages'
import { describeWater, waterSnapshot } from '../water/profiles'

export function SameLotRecipeCard({ selected, onRepeat, blocked, beforeBrew, brewDescribedBy, locale = 'ru' }: {
  selected: SameLotPlan
  onRepeat: () => void
  blocked: boolean
  beforeBrew?: ReactNode
  brewDescribedBy?: string
  locale?: Locale
}) {
  const { log, plan, evidence } = selected
  const english = locale === 'en'
  return <section className="card starter-recipe" lang={locale} aria-label={english ? 'Journal recipe for this lot' : 'Рецепт из журнала для этой партии'}>
    <h2>{english ? 'A successful brew from this lot' : 'Удачная чашка этой партии'}</h2>
    <p>{english ? englishPlanFacts(plan.doseG, plan.waterG, plan.tempC) : `${plan.doseG} г кофе · ${plan.waterG} г воды · ${plan.tempC} °C`}</p>
    <p className="small">{english ? 'Journal · ' : 'Журнал · '}{evidence === 'repeat' ? (english ? 'Repeat' : 'Повторить') : (english ? 'Balanced' : 'Баланс')}</p>
    {waterSnapshot(log.waterSnapshot) && <p className="small">{english ? 'Recorded water: ' : 'Записанная вода: '}{waterSnapshot(log.waterSnapshot)?.name}</p>}
    {beforeBrew}
    <button className="btn" type="button" disabled={blocked} aria-describedby={brewDescribedBy} onClick={onRepeat}>{english ? 'Brew the journal recipe' : 'Заварить по плану из журнала'}</button>
    <details className="compact-explainer"><summary>{english ? 'Why this plan?' : 'Почему такой план'}</summary>
    <p className="small"><b>{english ? 'Where this recipe comes from?' : 'Откуда рецепт?'}</b>{' '}
      {english ? 'Your journal: a saved plan from this lot.' : 'Из твоей истории: сохранённый план чашки из журнала.'}
    </p>
    <p className="small">
      {plan.beanRoastDate ? `${english ? 'Roast date' : 'Обжарка'}: ${plan.beanRoastDate}.` : (english ? 'Roast date not recorded.' : 'Дата обжарки не записана.')}{' '}
      {waterSnapshot(log.waterSnapshot) ? (english ? 'Recorded water: ' : 'Записанная вода: ') + describeWater(log.waterSnapshot)
        : plan.waterTdsBand
        ? english ? `Same water category: ${englishTdsBands[plan.waterTdsBand]}. Mineral content was not verified.`
          : `Выбрана та же категория воды: ${WATER_TDS_BAND_LABEL[plan.waterTdsBand]}. Состав воды не сверяли.`
        : (english ? 'Water category not recorded.' : 'Категория воды не записана.')}
    </p>
    <p className="small"><b>{english ? 'Why this recipe?' : 'Почему этот план?'}</b>{' '}{evidence === 'repeat'
      ? english ? 'You marked a brew from this lot as worth repeating.' : 'В журнале ты выбрал «Повторить» для чашки из этой партии.'
      : english ? `A brew from this lot was marked balanced and rated ${log.rating} out of 5.` : `В журнале у чашки из этой партии отметка «Баланс» и оценка ${log.rating} из 5.`}</p>
    </details>
    <a className="linkBtn" href={formatRoute({ name: 'entry', id: log.id })}>{english ? 'Open the original brew' : 'Открыть исходную чашку'}</a>
    <a className="linkBtn" href={formatRoute({ name: 'entry', id: log.id, intent: 'dose-trial' })}>{english ? 'Change one variable' : 'Изменить один параметр'}</a>
  </section>
}
