import { useEffect, useState } from 'react'
import { brewTime, decodeSharePreview, type SharePreview } from './sharePreview'
import { ReceivedRecipe } from './ReceivedRecipe'
import './sharePreview.css'

export function SharePreviewPage() {
  const [hash, setHash] = useState(location.hash)
  useEffect(() => {
    const update = () => setHash(location.hash)
    window.addEventListener('hashchange', update)
    return () => window.removeEventListener('hashchange', update)
  }, [])
  return hash ? <ReceivedRecipe key={hash} hash={hash} /> : <LegacyPreview />
}

function LegacyPreview() {
  const [preview, setPreview] = useState<SharePreview>()
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    void decodeSharePreview(window.location.search).then(
      result => { if (current) setPreview(result) },
      reason => { if (current) setError(reason instanceof Error && !/^[A-Za-z]/.test(reason.message)
        ? reason.message : 'Не удалось прочитать данные CoffeeJSON в ссылке.') },
    )
    return () => { current = false }
  }, [])

  const download = () => {
    if (!preview) return
    const url = URL.createObjectURL(new Blob([preview.original], { type: 'application/vnd.coffeejson+json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'BrewMate-рецепт.coffeejson.json'
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return <main className="share-preview">
    <a className="back" href="/">← BrewMate</a>
    {error ? <>
      <h1>Ссылка на кофе</h1>
      <p role="alert">{error}</p>
    </> : !preview ? <p role="status">Открываю рецепт…</p> : <>
      <header>
        <p className="small">Рецепт по ссылке CoffeeJSON</p>
        <h1>{preview.bean?.name ?? preview.recipe?.title ?? 'Зерно по ссылке'}</h1>
        {preview.bean && <p className="small">
          {[preview.bean.roaster, preview.bean.origin, ...preview.bean.processes, ...preview.bean.varietals, preview.bean.altitude].filter(Boolean).join(' · ')}
        </p>}
      </header>
      {preview.recipe && <section aria-labelledby="share-plan-title">
        <h2 id="share-plan-title">{preview.bean ? preview.recipe.title : 'План заваривания'}</h2>
        {preview.recipe.method && <p>{preview.recipe.method}</p>}
        <dl className="share-facts">
          {[[ 'Кофе', preview.recipe.coffee ], [ 'Вода', preview.recipe.water ], [ 'Температура', preview.recipe.temp ], [ 'Помол', preview.recipe.grind ],
            [ 'Ориентир окончания', preview.recipe.finish === undefined ? '' : brewTime(preview.recipe.finish) ]]
            .filter(([, value]) => value).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
        </dl>
        {preview.recipe.steps.length > 0 && <ol className="share-steps" aria-label="Шаги из ссылки">
          {preview.recipe.steps.map((step, index) => <li key={index}>
            {step.at === undefined ? 'Время не указано' : brewTime(step.at)}
            {step.water ? ' · до ' + step.water : ''} {step.note || step.action ? ' · ' + (step.note || step.action) : ''}
          </li>)}
        </ol>}
        {preview.recipe.totalSteps > preview.recipe.steps.length && <p className="small">Остальные шаги входят в скачиваемый файл.</p>}
        {preview.recipe.source && <p><a href={preview.recipe.source} target="_blank" rel="noopener noreferrer">Источник, указанный в ссылке</a></p>}
      </section>}
      {preview.recipeCount > 1 && <p className="small">Показан один из {preview.recipeCount} рецептов. Скачать можно весь исходный файл.</p>}
      {!preview.recipe && <p>В ссылке только данные зерна, без рецепта.</p>}
      <p className="small">Это просмотр: журнал и рецепты BrewMate не меняются.</p>
      <button className="btn" type="button" onClick={download}>Скачать CoffeeJSON</button>
    </>}
  </main>
}
