import { lazy, Suspense, useRef, useState } from 'react'
import type { Recipe } from '../types'
import './shareRecipe.css'

const Sheet = lazy(() => import('./RecipeSheet'))

export function ShareRecipe({ recipe }: { recipe: Recipe }) {
  const sequence = useRef(0)
  const [selected, setSelected] = useState<{ recipe: Recipe; opening: number }>()
  return <>
    <button className="recipe-share-trigger" type="button" aria-haspopup="dialog" onClick={() => setSelected({ recipe, opening: ++sequence.current })}>
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 15V2m-5 5 5-5 5 5M6 10H4v11h16V10h-2" />
      </svg>
      Поделиться
    </button>
    {selected && <Suspense fallback={<span role="status">Открываю…</span>}>
      {/* An old native close event must not clear a newer opening. */}
      <Sheet key={selected.opening} recipe={selected.recipe} close={() => setSelected(current => current === selected ? undefined : current)} />
    </Suspense>}
  </>
}
