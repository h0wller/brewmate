import type { ReactNode } from 'react'
import type { RoasterPlan } from './roasterPlan'
import type { Locale } from '../i18n/firstBagMessages'
import { englishPlanFacts } from '../i18n/starterMessages'

export function RoasterRecipeCard({ selected, onOpen, blocked, beforeBrew, brewDescribedBy, locale = 'ru' }: {
  selected: RoasterPlan
  onOpen: () => void
  blocked: boolean
  beforeBrew?: ReactNode
  brewDescribedBy?: string
  locale?: Locale
}) {
  const { recipe, source } = selected
  const english = locale === 'en'
  return <section className="card starter-recipe" lang={locale} aria-label={english ? 'Roaster recipe for this lot' : 'Рецепт обжарщика для этой партии'}>
    <h2>{english ? 'Roaster recipe' : 'Рецепт обжарщика'}</h2>
    <p>{recipe.title}</p>
    <p>{english ? englishPlanFacts(recipe.doseG, recipe.waterG, recipe.tempC) : `${recipe.doseG} г кофе · ${recipe.waterG} г воды · ${recipe.tempC} °C`}</p>
    {beforeBrew}
    <button type="button" className="btn" disabled={blocked} aria-describedby={brewDescribedBy} onClick={onOpen}>{english ? 'Brew the roaster recipe' : 'Заварить по рецепту обжарщика'}</button>
    <details className="compact-explainer"><summary>{english ? 'Why this plan?' : 'Почему такой план'}</summary>
    <p className="small"><b>{english ? 'Where this recipe comes from?' : 'Откуда рецепт?'}</b>{' '}
      {english ? 'You supplied this link. BrewMate has not verified the recipe.' : 'Источник указан вами. BrewMate не проверял рецепт.'}
    </p>
    <p className="small"><b>{english ? 'Why this recipe?' : 'Почему этот план?'}</b>{' '}{english ? 'You linked a roaster recipe to this lot.' : 'Ты привязал рецепт обжарщика к этой партии.'}</p>
    </details>
    <a className="linkBtn" href={source.url} target="_blank" rel="noopener noreferrer">{english ? 'View source' : 'Открыть источник'} · {new URL(source.url).hostname}</a>
  </section>
}
