import { useEffect, useId, useRef, useState } from 'react'
import { AI_PROVIDERS, AIError, clearAIConfig, pingAI, saveAIConfig } from './ai/client'
import type { AIConfig } from './ai/client'
import './aiSettings.css'

type Mode = 'brewmate' | 'own'

function baseUrlError(raw: string): string {
  const value = raw.trim()
  if (!value) return 'Укажи Base URL, например https://api.example.com/v1.'
  try {
    const url = new URL(value)
    if ((url.protocol === 'https:' || url.protocol === 'http:') && url.hostname) return ''
  } catch { /* некорректный адрес */ }
  return 'Укажи корректный Base URL: https://… или http://…'
}

export function AISettings({ initial, onDone, onCancel }: {
  initial: AIConfig | null
  onDone: () => void
  onCancel: () => void
}) {
  const id = useId()
  const [mode, setMode] = useState<Mode>(initial?.apiKey?.trim() ? 'own' : 'brewmate')
  const [c, setC] = useState<AIConfig>(() => initial ?? {
    provider: AI_PROVIDERS[0].id,
    baseUrl: AI_PROVIDERS[0].baseUrl,
    apiKey: '',
    model: AI_PROVIDERS[0].model,
  })
  const [msg, setMsg] = useState('')
  const [urlError, setUrlError] = useState('')
  const [busy, setBusy] = useState(false)
  const activeCheck = useRef<AbortController | null>(null)
  const invalidateCheck = () => {
    const previous = activeCheck.current
    activeCheck.current = null
    if (previous) { previous.abort(); setBusy(false) }
  }
  useEffect(() => () => {
    const previous = activeCheck.current
    activeCheck.current = null
    previous?.abort()
  }, [])

  const pickProvider = (provider: string) => {
    if (provider === c.provider) return
    const p = AI_PROVIDERS.find(x => x.id === provider)
    if (!p) return
    invalidateCheck()
    setC({ ...c, provider, baseUrl: p.baseUrl || c.baseUrl, model: p.model || c.model, apiKey: '' })
    setUrlError('')
    setMsg(c.apiKey ? 'Провайдер изменён — введи API-ключ заново.' : '')
  }

  const changeBaseUrl = (baseUrl: string) => {
    if (baseUrl === c.baseUrl) return
    invalidateCheck()
    setC({ ...c, baseUrl, apiKey: '' })
    setUrlError('')
    setMsg(c.apiKey ? 'Адрес изменён — введи API-ключ заново.' : '')
  }

  const checkBaseUrl = () => {
    const error = baseUrlError(c.baseUrl)
    setUrlError(error)
    return !error
  }

  const changeField = (patch: Partial<AIConfig>) => {
    invalidateCheck()
    setC({ ...c, ...patch })
    if (msg) setMsg('')
  }

  const canSubmit = Boolean(c.apiKey.trim() && c.baseUrl.trim() && c.model.trim())

  const test = async () => {
    if (!canSubmit || activeCheck.current) return
    if (!checkBaseUrl()) { setMsg(''); return }
    const check = new AbortController()
    activeCheck.current = check
    setBusy(true)
    setMsg('')
    try {
      await pingAI({ ...c, apiKey: c.apiKey.trim(), baseUrl: c.baseUrl.trim(), model: c.model.trim() }, check.signal)
      if (activeCheck.current === check)
        setMsg('✅ Подключение работает: тестовый текстовый запрос выполнен.')
    } catch (e) {
      if (activeCheck.current === check)
        setMsg('❌ ' + (e instanceof AIError ? e.message : 'Не удалось проверить подключение. Проверь Base URL, модель и ключ.'))
    } finally {
      if (activeCheck.current === check) {
        activeCheck.current = null
        setBusy(false)
      }
    }
  }

  const save = () => {
    if (!canSubmit || busy) return
    if (!checkBaseUrl()) { setMsg(''); return }
    const next: AIConfig = { ...c, apiKey: c.apiKey.trim(), baseUrl: c.baseUrl.trim(), model: c.model.trim() }
    if (!saveAIConfig(next)) {
      setMsg('Не удалось сохранить настройки AI на устройстве. Проверь доступ к хранилищу.')
      return
    }
    onDone()
  }

  const removeKey = () => {
    if (!clearAIConfig()) {
      setMsg('Не удалось удалить настройки AI с устройства. Проверь доступ к хранилищу и повтори попытку.')
      return
    }
    onDone()
  }

  const removeButton = initial && (
    <button type="button" className="btn secondary" disabled={busy} onClick={removeKey}>
      Убрать свой ключ (вернуться к BrewMate)
    </button>
  )

  return (
    <div className="card ai-settings">
      <fieldset className="ai-group">
        <legend>Режим AI</legend>
        <label className="ai-choice">
          <input type="radio" name={id + '-mode'} value="brewmate" checked={mode === 'brewmate'}
            aria-describedby={id + '-brewmate-note'}
            onChange={() => { invalidateCheck(); setMode('brewmate'); setUrlError(''); setMsg('') }} />
          <span>BrewMate, без своего ключа</span>
        </label>
        <p id={id + '-brewmate-note'} className="small">
          Фото пачки отправляется на сервер BrewMate только после нажатия «Распознать». Действует дневной лимит запросов.
        </p>
        <label className="ai-choice">
          <input type="radio" name={id + '-mode'} value="own" checked={mode === 'own'}
            aria-describedby={id + '-own-note'}
            onChange={() => { invalidateCheck(); setMode('own'); setUrlError(''); setMsg('') }} />
          <span>Свой провайдер</span>
        </label>
        <p id={id + '-own-note'} className="small">
          Запросы идут напрямую в выбранный сервис по его адресу. Фото пачки уйдёт туда же. У провайдера могут быть свои лимиты и оплата — свой ключ их не отменяет.
        </p>
      </fieldset>

      {mode === 'brewmate' ? (
        <div className="ai-panel">
          <p className="small">
            Ключ не нужен: BrewMate распознаёт пачку через свой сервер. Локальное чтение этикетки на устройстве («Прочитать на устройстве») ничего не отправляет.
          </p>
          {removeButton}
        </div>
      ) : (
        <div className="ai-panel">
          <fieldset className="ai-group">
            <legend>Провайдер</legend>
            {AI_PROVIDERS.map(p => (
              <label key={p.id} className="ai-choice">
                <input type="radio" name={id + '-provider'} value={p.id} checked={c.provider === p.id}
                  onChange={() => pickProvider(p.id)} />
                <span>{p.label}</span>
              </label>
            ))}
          </fieldset>

          <label className="ai-field" htmlFor={id + '-key'}>API-ключ</label>
          <input id={id + '-key'} type="password" autoComplete="off" spellCheck={false} value={c.apiKey}
            onChange={e => changeField({ apiKey: e.target.value })} placeholder="sk-…" />
          <p className="small">
            Ключ хранится только на этом устройстве и привязан к текущему адресу. После смены провайдера или Base URL введи его заново.
          </p>

          <label className="ai-field" htmlFor={id + '-url'}>Base URL</label>
          <input id={id + '-url'} type="url" inputMode="url" autoCapitalize="none" spellCheck={false} value={c.baseUrl}
            aria-invalid={urlError ? true : undefined} aria-describedby={urlError ? id + '-url-error' : undefined}
            onChange={e => changeBaseUrl(e.target.value)} />
          {urlError && <p id={id + '-url-error'} className="ai-field-error" role="alert">{urlError}</p>}

          <label className="ai-field" htmlFor={id + '-model'}>Модель</label>
          <input id={id + '-model'} autoCapitalize="none" spellCheck={false} value={c.model}
            onChange={e => changeField({ model: e.target.value })} />

          <p className="small">
            Фото пачки уйдёт напрямую выбранному сервису только после нажатия «Распознать». Локальное чтение этикетки на устройстве («Прочитать на устройстве») ничего не отправляет.
          </p>
          <p className="small">
            «Проверить подключение» отправляет тестовый текстовый запрос к модели — это не проверка распознавания фото.
          </p>

          <button type="button" className="btn" disabled={!canSubmit || busy} onClick={save}>Сохранить</button>
          <button type="button" className="btn secondary" disabled={!canSubmit || busy} onClick={() => void test()}>
            {busy ? 'Проверяю…' : 'Проверить подключение'}
          </button>
          {removeButton}
        </div>
      )}

      <p className="small ai-status" role="status" aria-live="polite">{msg}</p>
      <button type="button" className="btn secondary" disabled={busy} onClick={onCancel}>Отмена</button>
    </div>
  )
}
