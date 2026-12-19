import type { RoasterPlan } from './roasterPlan'

export function RoasterRecipeCard({ selected, onOpen, blocked }: {
  selected: RoasterPlan
  onOpen: () => void
  blocked: boolean
}) {
  const { recipe, source } = selected
  return <section className="card starter-recipe" aria-label="Рецепт обжарщика для этой партии">
    <h2>Рецепт обжарщика</h2>
    <p>{recipe.title}</p>
    <p>{recipe.doseG} г кофе · {recipe.waterG} г воды · {recipe.tempC} °C</p>
    <p className="small">Ты привязал источник к этой партии. Откроется сохранённый план без пересчёта.</p>
    <button type="button" className="btn" disabled={blocked} onClick={onOpen}>Заварить по рецепту обжарщика</button>
    <a className="linkBtn" href={source.url} target="_blank" rel="noopener noreferrer">Открыть источник · {new URL(source.url).hostname}</a>
  </section>
}
