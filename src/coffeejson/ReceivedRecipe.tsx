import { useEffect, useRef, useState } from 'react'
import { useRegisterSW } from 'virtual:pwa-register/react'
import { METHODS, type MethodKey } from '../beans/engine'
import { formatRoute } from '../route'
import { supportsSharedSetup } from '../planOrigin'
import { brewTime, decodeSharePreview } from './sharePreview'
import { readSharedRecipe, type SharedRecipe } from './recipeShare'
import { saveSharedRecipe } from './saveSharedRecipe'

function Saved({ id, repeated, setup }: { id: string; repeated: boolean; setup: boolean }) {
  const [ready, setReady] = useState(false)
  useRegisterSW()
  useEffect(() => {
    let current = true
    if ('serviceWorker' in navigator) {
      void navigator.serviceWorker.ready.then(() => { if (current) setReady(true) }).catch(() => undefined)
    }
    return () => { current = false }
  }, [])
  return <>
    <p role="status">{repeated ? 'Уже в вашей библиотеке. Вторую копию не создавали.' : 'Копия сохранена в рецептах.'}</p>
    {ready && <p className="small">Можно открыть без интернета.</p>}
    {setup && <a className="btn" href={'/' + formatRoute({ name: 'edit', id })}>Зерно и кофемолка</a>}
    <a className={setup ? 'btn secondary' : 'btn'} href={'/' + formatRoute({ name: 'timer', id })}>Открыть рецепт</a>
  </>
}

export function ReceivedRecipe({ hash }: { hash: string }) {
  const [plan, setPlan] = useState<SharedRecipe>()
  const [invalid, setInvalid] = useState(() => new URLSearchParams(location.search).has('d'))
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [saved, setSaved] = useState<Awaited<ReturnType<typeof saveSharedRecipe>>>()
  const pending = useRef<AbortController | null>(null)

  useEffect(() => {
    let current = true
    if (invalid) return
    void decodeSharePreview(hash.slice(1)).then(({ original }) => readSharedRecipe(original)).then(
      result => { if (current) setPlan(result) },
      () => { if (current) setInvalid(true) },
    )
    return () => { current = false; pending.current?.abort() }
  }, [hash, invalid])

  async function save() {
    if (!plan || pending.current || hash !== location.hash) return
    pending.current = new AbortController()
    setBusy(true)
    setFailed(false)
    try { setSaved(await saveSharedRecipe(plan, pending.current.signal)) }
    catch { setFailed(true) }
    finally { setBusy(false); pending.current = null }
  }

  return <main className="share-preview received" data-study-cycle="">
    <a className="back" href="/">← BrewMate</a>
    {invalid ? <p role="alert">Ссылка повреждена или не поддерживается. Попросите отправить рецепт ещё раз.</p>
      : !plan ? <p role="status">Открываю рецепт…</p> : <>
        <header>
          <p className="small">{METHODS[plan.method as MethodKey].label} · Рецепт по ссылке</p>
          <h1>{plan.title}</h1>
        </header>
        <dl className="share-facts">
          <div><dt>Кофе</dt><dd>{plan.doseG} г</dd></div>
          <div><dt>Вода</dt><dd>{plan.waterG} г</dd></div>
          <div><dt>Нагрев</dt><dd>{plan.tempC} °C</dd></div>
          <div><dt>Время</dt><dd>{brewTime(plan.steps.reduce((total, step) => total + step.duration, 0))}</dd></div>
        </dl>
        {saved ? <Saved {...saved} setup={supportsSharedSetup(plan.method)} /> : <>
          <button type="button" className="btn" onClick={save} disabled={busy}>{busy ? 'Сохраняю…' : 'Сохранить себе'}</button>
          {failed && <p role="alert">Не удалось сохранить. Проверьте доступ к хранилищу и повторите попытку.</p>}
        </>}
        {!saved && <p className="small">Помол выберите на своей кофемолке. В ссылке его нет.</p>}
        <section>
          <h2>Шаги и длительность</h2>
          <ol aria-label="Шаги заваривания">
            {plan.steps.map((step, i) => <li key={i}>
              <strong>{brewTime(step.duration)}</strong>
              <span>{plan.method === 'moccamaster' && step.note ? step.note : step.pourTo === (plan.steps[i - 1]?.pourTo ?? 0) ? 'Без долива' : `До ${step.pourTo} г`}
                {plan.method === 'moccamaster' && step.note && step.pourTo > (plan.steps[i - 1]?.pourTo ?? 0) && <small>{Number((step.pourTo - (plan.steps[i - 1]?.pourTo ?? 0)).toFixed(2))} г</small>}
                {plan.method === 'hario-switch' && <small>{step.valve === 'closed' ? 'Клапан закрыт'
                  : step.valve === 'open' ? 'Клапан открыт' : 'Положение клапана не указано'}</small>}
              </span>
            </li>)}
          </ol>
        </section>
      </>}
  </main>
}
