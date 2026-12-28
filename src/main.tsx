import { lazy, StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './recipe32Study.css'
if (import.meta.env.VITE_BM_RECIPE_STUDY === '1') document.documentElement.dataset.recipeStudy = 'recipe32'
import App from './App'
import { ErrorBoundary } from './ErrorBoundary'
import { captureHostOAuthReturn } from './cupping/hostOAuthReturn'

captureHostOAuthReturn()

const SharePage = lazy(() => import('./coffeejson/SharePreviewPage').then(module => ({ default: module.SharePreviewPage })))
const preview = /^\/r\/?$/.test(window.location.pathname)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      {preview ? <Suspense fallback={<main><p role="status">Открываю рецепт…</p></main>}><SharePage /></Suspense> : <App />}
    </ErrorBoundary>
  </StrictMode>
)
