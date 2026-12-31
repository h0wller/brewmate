import { memo, useEffect, useRef, useState } from 'react'
import qr from '../cupping/vendor/qrcode.js'
import { publicTitle, recipeLink, type SharedRecipe } from './recipeShare'

const Code = memo(function Code({ url }: { url: string }) {
  if (url.length > 1000) return <p>Для QR рецепт слишком длинный. Отправьте ссылку.</p>
  const code = qr(0, 'M')
  code.addData(url, 'Byte')
  code.make()
  const size = code.getModuleCount()
  const squares: string[] = []
  for (let row = 0; row < size; row++) for (let col = 0; col < size; col++)
    if (code.isDark(row, col)) squares.push(`M${col + 4} ${row + 4}h1v1h-1z`)
  // Whole CSS pixels per module avoid uneven edges on low-density screens.
  const width = (size + 8) * Math.floor(284 / (size + 8))
  return <svg className="recipe-code" width={width} viewBox={`0 0 ${size + 8} ${size + 8}`} role="img"
    aria-label="QR-код рецепта" shapeRendering="crispEdges">
    <path d={squares.join('')} fill="black" />
  </svg>
})

export default function RecipeSheet({ recipe, close }: { recipe: SharedRecipe; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [manual, setManual] = useState(false)
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    let current = true
    void recipeLink(recipe, location.origin).then(
      value => { if (current) setUrl(value) },
      reason => { if (current) setError(reason instanceof Error ? reason.message : 'Не удалось создать ссылку.') },
    )
    return () => { current = false }
  }, [recipe])

  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      setStatus('Ссылка скопирована')
    } catch {
      setManual(true)
      setStatus('Выделите ссылку и скопируйте вручную.')
    }
  }
  async function send() {
    setStatus('')
    try { await navigator.share({ url }) }
    catch (e) {
      if (!(e instanceof Error && e.name === 'AbortError')) setStatus('Не удалось отправить. Скопируйте ссылку.')
    }
  }

  // Native close restores focus immediately, but the close event is queued.
  // Clear the owning selection in this action as well so Enter can reopen.
  function dismiss() {
    dialog.current?.close()
    close()
  }

  return <dialog ref={dialog} onClose={close} onCancel={event => { event.preventDefault(); dismiss() }} className="recipe-sheet" aria-labelledby="share-title">
    <div className="header">
      <h2 id="share-title">Поделиться</h2>
      <button type="button" className="recipe-sheet-close" onClick={dismiss} aria-label="Закрыть">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true" focusable="false">
          <path d="M6 6 18 18 M18 6 6 18" />
        </svg>
      </button>
    </div>
    <p className="recipe-sheet-name">{publicTitle(recipe.title)}</p>
    {error ? <p role="alert">{error}</p> : !url ? <p role="status">Готовлю ссылку…</p> : <>
      <Code url={url} />
      <p className="small">В ссылке только название, способ, доза, вода, температура и шаги. Без заметок и помола.</p>
      <button type="button" className="btn" onClick={copy}>Скопировать ссылку</button>
      {typeof navigator.share === 'function' && (!navigator.canShare || navigator.canShare({ url })) &&
        <button type="button" className="btn secondary" onClick={send}>Отправить…</button>}
      {status && <p role="status">{status}</p>}
      {manual && <input readOnly aria-label="Ссылка на рецепт" value={url} onFocus={e => e.currentTarget.select()} />}
    </>}
  </dialog>
}
