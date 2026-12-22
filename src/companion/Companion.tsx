import { Icon } from '../ui/shell/Icon'
import { useEffect, useRef, useState } from 'react'
import { loadAIConfig } from '../ai/client'

/* Плавающий «компаньон»: чат с AI по контексту. Работает со своим ключом;
   без ключа подсказывает, как его добавить. */
import type { BeanProfile, BrewLog, GrinderProfile, Recipe } from '../types'
import { loadSkillLevel } from './level'
import { buildCompanionMessages } from './chat'
import type { CompanionUiMessage } from './chat'
import { askCompanionBYOK, askCompanionFree } from './chatClient'
import { isValidBeanRecipeSelection } from './selection'
import type { BeanRecipeSelection } from './types'
import { recipeAdvice } from './scenarios/recipeFromBean'
import { extractionAdvice } from './scenarios/extractionAdvice'
import { explainTerm } from './scenarios/termExplain'
import { waterAdvice } from './scenarios/waterSettings'
import { grinderCalibrationAdvice } from './scenarios/grinderCalibration'

export function Companion({ context = '', bean, log, profile, recipe, recipeSelection, inlineLauncher = false }: {
  context?: string
  bean?: BeanProfile
  log?: BrewLog
  profile?: GrinderProfile
  recipe?: Recipe
  recipeSelection?: BeanRecipeSelection
  inlineLauncher?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [input, setInput] = useState('')
  const [msgs, setMsgs] = useState<CompanionUiMessage[]>([])
  const [busy, setBusy] = useState(false)
  const activeRequest = useRef<AbortController | null>(null)
  const [scenario, setScenario] = useState<'recipe' | 'extract' | 'term'>('term')

  // Returning focus to the recipe editor must not leave the focused control
  // hidden behind the fixed panel. Collapse only the panel, not its draft or
  // conversation, and let the browser keep the focus it has already placed.
  useEffect(() => {
    if (!open) return
    const onFocusIn = (event: FocusEvent) => {
      if (event.target instanceof Element && event.target.closest('.recipeEditor')) {
        setOpen(false)
      }
    }
    document.addEventListener('focusin', onFocusIn)
    return () => document.removeEventListener('focusin', onFocusIn)
  }, [open])


  // The panel persists across routes, but a pending remote answer belongs to
  // the context and provider at the moment it was sent.
  useEffect(() => {
    const cancelCurrent = () => {
      const current = activeRequest.current
      if (!current) return
      activeRequest.current = null
      current.abort()
      setBusy(false)
      setMsgs(m => [...m, { role: 'assistant', text: 'Запрос отменён: контекст или настройки изменились. Вопрос сохранён выше.', localOnly: true }])
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key === 'brewmate.ai.v1' || event.key === null) cancelCurrent()
    }
    window.addEventListener('hashchange', cancelCurrent)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener('hashchange', cancelCurrent)
      window.removeEventListener('storage', onStorage)
      const current = activeRequest.current
      activeRequest.current = null
      current?.abort()
    }
  }, [])

  // Scenario replies can contain local journal notes or calibration. Keep them on-device.
  const sayLocal = (text: string) => setMsgs(m => [...m, { role: 'assistant', text, localOnly: true }])
  const runScenario = (sc: 'recipe' | 'extract' | 'term') => {
    setScenario(sc)
    if (sc === 'recipe') {
      if (!bean) {
        sayLocal('Откройте карточку зерна, выберите метод, дозу и воду — соберу рецепт с учётом этих параметров.')
        return
      }
      const selection = recipeSelection?.beanId === bean.id ? recipeSelection : undefined
      if (!isValidBeanRecipeSelection(selection)) {
        sayLocal('В карточке зерна выберите метод и корректную дозу от 1 до 500 г — тогда рекомендация будет рассчитана под ваш выбор.')
        return
      }
      sayLocal(
        recipeAdvice(bean, selection.method, selection.dose, selection.water, loadSkillLevel(), selection.moccamasterMode, selection.waterPlan),
      )
    }
    else if (sc === 'extract') sayLocal(log ? extractionAdvice(log) : 'Откройте запись в журнале — разберу экстракцию.')
    else sayLocal(explainTerm('dose'))
  }

  const send = async () => {
    const q = input.trim()
    if (!q || activeRequest.current) return
    const request = new AbortController()
    activeRequest.current = request
    setBusy(true)
    setInput('')
    setMsgs(m => [...m, { role: 'user', text: q }])
    const cfg = loadAIConfig()
    const ownProvider = !!(cfg?.apiKey && cfg.baseUrl)
    try {
      const reply = ownProvider && cfg
        ? await askCompanionBYOK(cfg, buildCompanionMessages(context, msgs, q), request.signal)
        : await askCompanionFree(q, context, msgs, request.signal)
      if (activeRequest.current === request) setMsgs(m => [...m, { role: 'assistant', text: reply || '…' }])
    } catch (e) {
      if (activeRequest.current === request)
        setMsgs(m => [...m, { role: 'assistant', text: (ownProvider ? 'Ошибка: ' : 'Бесплатный компаньон недоступен: ') + (e as Error).message, localOnly: true }])
    } finally {
      if (activeRequest.current === request) {
        activeRequest.current = null
        setBusy(false)
      }
    }
  }

  return (
    <>
      <button className={inlineLauncher ? 'settings-row companion-inline' : 'companion-fab'}
        aria-label="Открыть компаньона" onClick={() => setOpen(o => !o)} aria-expanded={open}>
        {inlineLauncher ? <>Открыть компаньона <span aria-hidden="true">›</span></> : <Icon name="chat" size={24} />}
      </button>
      {open && (
        <div className="companion-panel">
          <div className="companion-head">
            <strong>Компаньон</strong>
            <button className="x" aria-label="Закрыть" onClick={() => setOpen(false)}>×</button>
          </div>
          <div className="companion-scenarios">
            {(['recipe','extract','term'] as const).map(sc => (
              <button key={sc} className={'chip' + (scenario === sc ? ' on' : '')}
                onClick={() => runScenario(sc)} aria-pressed={scenario === sc}>
                {sc === 'recipe' ? 'Рецепт по зерну' : sc === 'extract' ? 'Совет по экстракции' : 'Объяснить термин'}
              </button>
            ))}
          </div>
          <div className="companion-msgs" role="log" aria-label="Сообщения компаньона" aria-live="polite" aria-relevant="additions text">
            {context && <div className="companion-context">Я вижу: {context}</div>}
            {msgs.length === 0 && <div className="small">Спроси что-нибудь про кофе, рецепт или зерно.</div>}
            {msgs.map((m, i) => (
              <div key={i} className={'companion-msg ' + m.role}>{m.text}</div>
            ))}
            {busy && <div className="companion-msg assistant">…думаю</div>}
          </div>
          <div className="companion-actions">
            <button className="chip" onClick={() => sayLocal(waterAdvice('balanced') + '\n\n' + waterAdvice('soft') + '\n\n' + waterAdvice('hard'))}>Настройка воды</button>
            <button className="chip" onClick={() => sayLocal(grinderCalibrationAdvice(profile ?? { calibration: {} }, recipe))}>Калибровка кофемолки</button>
          </div>
          <div className="companion-input">
            <input value={input} onChange={e => setInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); void send() } }}
              placeholder="Вопрос…" aria-label="Вопрос компаньону" maxLength={500} />
            <button type="button" aria-label="Отправить сообщение компаньону" className="btn" style={{ width: 'auto', marginTop: 0, padding: '8px 12px' }} onClick={send} disabled={busy}>→</button>
          </div>
        </div>
      )}
    </>
  )
}