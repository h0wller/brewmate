import { StrictMode, useState } from 'react'
import type { ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import '../../src/index.css'

type Props = { onStart: () => void; onCreate: () => void }
// Before implementation use the actual existing empty-state copy as baseline.
// The fixture only observes callback outcomes; it does not emulate the editor.
const modules = import.meta.glob<{ FirstBrewCard: ComponentType<Props> }>('/src/FirstBrewCard.tsx', { eager: true })
const Card = modules['/src/FirstBrewCard.tsx']?.FirstBrewCard
function Fixture() {
  const [actions, setActions] = useState<string[]>([])
  return <main>
    <h1>BrewMate</h1>
    {Card ? <Card onStart={() => setActions(a => [...a, 'starter'])} onCreate={() => setActions(a => [...a, 'custom'])} /> : <div className="small">Пока пусто — создай первый рецепт ☕️</div>}
    <output data-testid="actions">{JSON.stringify(actions)}</output>
  </main>
}
createRoot(document.getElementById('root')!).render(<StrictMode><Fixture /></StrictMode>)
