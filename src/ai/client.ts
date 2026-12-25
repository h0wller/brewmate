import { buildPackageLabelPrompt, buildPackagePrompt } from './prompt'
import { readPackageLabel, type PackageLabel } from './packageLabel'
import type { PromptOptions } from './prompt'
import { reportStorageError, safeRemove, safeWrite } from '../storageError'
export { buildPackagePrompt }

export interface AIConfig {
  provider: string
  baseUrl: string
  apiKey: string
  model: string
}

export const AI_PROVIDERS = [
  { id: 'qwen', label: 'Qwen · DashScope', baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', model: 'qwen-vl-max' },
  { id: 'gemini', label: 'Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-3.5-flash' },
  { id: 'groq', label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'meta-llama/llama-4-scout-17b-16e-instruct' },
  { id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'meta-llama/llama-3.2-11b-vision-instruct:free' },
  { id: 'custom', label: 'Свой (OpenAI-формат)', baseUrl: '', model: '' },
]

const KEY = 'brewmate.ai.v1'

export const loadAIConfig = (): AIConfig | null => {
  try { return JSON.parse(localStorage.getItem(KEY) ?? 'null') } catch { return null }
}
export const saveAIConfig = (c: AIConfig): boolean => safeWrite(localStorage, KEY, c)
export const clearAIConfig = (): boolean => {
  /* Accessing the localStorage getter itself can also throw in restricted contexts. */
  try {
    return safeRemove(localStorage, KEY)
  } catch (error) {
    reportStorageError(KEY, error, 'remove')
    return false
  }
}

export function fileToBase64(f: File): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader()
    r.onload = () => res(String(r.result)) // data:image/...;base64,...
    r.onerror = rej
    r.readAsDataURL(f)
  })
}

/* Прямой вызов vision-модели в OpenAI-формате — режим «свой ключ» (⚙️ → Расширенные настройки AI) */
export async function askVision(cfg: AIConfig, image: string, prompt: string): Promise<any> {
  let res: Response
  try {
    res = await fetch(cfg.baseUrl.replace(/\/$/, '') + '/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      signal: aiRequestSignal(),
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0.3,
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            { type: 'image_url', image_url: { url: image } },
          ],
        }],
      }),
    })
  } catch (error) {
    rethrowAITimeout(error)
    throw new AIError('network', 'Нет связи с AI-провайдером. Проверь интернет и попробуй ещё раз.')
  }
  if (!res.ok) throw new Error(`AI ${res.status}: ${(await readAIResponse(() => res.text())).slice(0, 200)}`)
  const data = await readAIResponse(() => res.json())
  const text: string = data.choices?.[0]?.message?.content ?? ''
  const m = text.match(/\{[\s\S]*\}/)
  if (!m) throw new Error('AI не вернул JSON: ' + text.slice(0, 200))
  return JSON.parse(m[0])
}

/* ---------- бесплатный AI через сервер BrewMate (/api/vision) ---------- */

export type AIErrorKind = 'limit_user' | 'limit_global' | 'busy' | 'unavailable' | 'network' | 'timeout' | 'bad'

export class AIError extends Error {
  kind: AIErrorKind
  constructor(kind: AIErrorKind, message: string) {
    super(message)
    this.kind = kind
  }
}

const OWN_KEY_HINT = 'Или добавь свой ключ: ⚙️ → Расширенные настройки AI.'
const fail = (e: AIError): never => { throw e }

/* One deadline for fetch and consumption of its response body. */
export const AI_REQUEST_TIMEOUT_MS = 30_000
export function rethrowAITimeout(error: unknown): void {
  if (error instanceof AIError && error.kind === 'timeout') throw error
  const name = (error as { name?: unknown } | null)?.name
  if (name === 'TimeoutError' || name === 'AbortError')
    throw new AIError('timeout', 'AI не ответил вовремя. Попробуй ещё раз.')
}

export function aiRequestSignal(cancel?: AbortSignal): AbortSignal {
  const deadline = typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(AI_REQUEST_TIMEOUT_MS)
    : (() => {
        // Older iOS/WebViews may have AbortController but not AbortSignal.timeout.
        const controller = new AbortController()
        setTimeout(() => controller.abort(), AI_REQUEST_TIMEOUT_MS)
        return controller.signal
      })()
  if (!cancel) return deadline
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([cancel, deadline])
  // Older WebViews may support timeout without the combined-signal helper.
  const controller = new AbortController()
  for (const source of [cancel, deadline]) {
    if (source.aborted) { controller.abort(source.reason); break }
    source.addEventListener('abort', () => controller.abort(source.reason), { once: true })
  }
  return controller.signal
}

export async function readAIResponse<T>(read: () => Promise<T>): Promise<T> {
  try { return await read() }
  catch (error) { rethrowAITimeout(error); throw error }
}

/* Ответ сервера → результат или понятная пользователю ошибка (чистая функция, проверяется тестами) */
export function parseProxyResponse(status: number, body: unknown): unknown {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  if (status === 200) {
    if (b.result && typeof b.result === 'object') return b.result
    return fail(new AIError('bad', 'AI вернул пустой ответ. Попробуй ещё раз.'))
  }
  if (status === 429 && b.error === 'limit') {
    const when = typeof b.resetAt === 'string' ? new Date(b.resetAt) : null
    const at = when && !isNaN(+when)
      ? ` Обновится в ${when.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}.`
      : ''
    return fail(b.scope === 'global'
      ? new AIError('limit_global', `Бесплатные AI-запросы на сегодня закончились у всех пользователей.${at} ${OWN_KEY_HINT}`)
      : new AIError('limit_user', `Ты использовал(а) все бесплатные AI-запросы на сегодня.${at} ${OWN_KEY_HINT}`))
  }
  if (status === 503 && b.error === 'busy') {
    return fail(new AIError('busy', 'AI сейчас перегружен. Попробуй через минуту.'))
  }
  if (status === 503 && b.error === 'not_configured') {
    return fail(new AIError('unavailable', `Бесплатный AI на сервере ещё не включён. ${OWN_KEY_HINT}`))
  }
  if (status === 404 || status === 405) {
    return fail(new AIError('unavailable', `Сервер AI недоступен (в режиме разработки запускай через «vercel dev»). ${OWN_KEY_HINT}`))
  }
  if (status === 413) return fail(new AIError('bad', 'Фото слишком большое. Попробуй сфотографировать ещё раз.'))
  if (status === 400) {
    return fail(new AIError('bad', `Не удалось отправить фото: ${typeof b.message === 'string' ? b.message : 'неверный запрос'}.`))
  }
  return fail(new AIError('busy', `AI временно недоступен (${status}). Попробуй позже.`))
}

/* Распознать пачку: со своим ключом — напрямую, иначе через бесплатный сервер BrewMate */
export async function recognizePackage(
  cfg: AIConfig | null, methodLabel: string, image: string, opts: PromptOptions = {},
): Promise<any> {
  if (cfg?.apiKey && cfg.baseUrl) return askVision(cfg, image, buildPackagePrompt(methodLabel, opts))
  return askVisionProxy({ task: 'package', methodLabel, image, ...opts })
}

export async function recognizePackageLabel(cfg: AIConfig | null, image: string): Promise<PackageLabel> {
  const result: unknown = cfg?.apiKey && cfg.baseUrl
    ? await askVision(cfg, image, buildPackageLabelPrompt())
    : await askVisionProxy({ task: 'package-label', image })
  const label = readPackageLabel(result && typeof result === 'object' && 'bean' in result ? result.bean : null)
  if (!label) throw new AIError('bad', 'Не удалось прочитать этикетку. Можно ввести данные вручную.')
  return label
}

async function askVisionProxy(payload: object): Promise<unknown> {
  let res: Response
  try {
    res = await fetch('/api/vision', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: aiRequestSignal(),
      body: JSON.stringify(payload),
    })
  } catch (error) {
    rethrowAITimeout(error)
    throw new AIError('network', 'Нет связи с сервером. Проверь интернет и попробуй ещё раз.')
  }
  let body: unknown = null
  try { body = await res.json() } catch (error) { rethrowAITimeout(error) /* иначе parseProxyResponse разберёт по статусу */ }
  return parseProxyResponse(res.status, body)
}

/* Текстовый чат с моделью (для компаньона). Работает только со своим ключом. */
export async function askChat(cfg: AIConfig, messages: { role: 'user' | 'assistant' | 'system'; content: string }[]): Promise<string> {
  let res: Response
  try {
    res = await fetch(cfg.baseUrl.replace(/\/$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
      signal: aiRequestSignal(),
      body: JSON.stringify({ model: cfg.model, temperature: 0.5, messages }),
    })
  } catch (error) {
    rethrowAITimeout(error)
    throw new AIError('network', 'Нет связи с AI-провайдером. Проверь интернет и попробуй ещё раз.')
  }
  if (!res.ok) throw new Error(`AI ${res.status}: ${(await readAIResponse(() => res.text())).slice(0, 200)}`)
  const data = await readAIResponse(() => res.json())
  return data.choices?.[0]?.message?.content ?? ''
}

/* Компаньон: серверный чат (бесплатный путь, с лимитами). */
export async function askCompanion(message: string, context?: string): Promise<string> {
  let res: Response
  try {
    res = await fetch('/api/vision', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: aiRequestSignal(),
      body: JSON.stringify({ task: 'chat', message, context }),
    })
  } catch (error) {
    rethrowAITimeout(error)
    throw new AIError('network', 'Нет связи с сервером. Проверь интернет и попробуй ещё раз.')
  }
  let body: unknown = null
  try { body = await res.json() } catch (error) { rethrowAITimeout(error) /* иначе parseProxyResponse разберёт по статусу */ }
  const result = parseProxyResponse(res.status, body) as { reply?: string } | null
  if (result && typeof result.reply === 'string') return result.reply
  throw new AIError('bad', 'Компаньон не ответил. Попробуй ещё раз.')
}

export async function pingAI(cfg: AIConfig, cancel?: AbortSignal): Promise<void> {
  let res: Response
  try {
    res = await fetch(cfg.baseUrl.replace(/\/$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
      signal: aiRequestSignal(cancel),
      body: JSON.stringify({ model: cfg.model, messages: [{ role: 'user', content: 'Ответь одним словом: кофе' }] }),
    })
  } catch (error) {
    rethrowAITimeout(error)
    throw new AIError('network', 'Нет связи с сервисом. Проверь интернет и Base URL.')
  }
  if (!res.ok) {
    const code = res.status
    if (code === 401 || code === 403) throw new AIError('bad', `Сервис отклонил ключ или доступ (код ${code}). Проверь API-ключ и модель.`)
    if (code === 404) throw new AIError('bad', 'Адрес не найден (код 404). Проверь Base URL.')
    if (code === 429) throw new AIError('bad', 'Сервис ограничил запросы (код 429). У провайдера действуют свои лимиты и возможная оплата; проверь тариф и квоту.')
    throw new AIError('bad', `Сервис ответил ошибкой ${code}. Проверь Base URL, модель и ключ.`)
  }
  let data: unknown
  try {
    data = await res.json()
  } catch (error) {
    rethrowAITimeout(error)
    throw new AIError('bad', 'Сервис вернул не JSON. Проверь Base URL.')
  }
  const body = (data && typeof data === 'object' ? data : {}) as { choices?: { message?: { content?: unknown } }[] }
  const reply = body.choices?.[0]?.message?.content
  if (typeof reply !== 'string' || !reply.trim()) {
    throw new AIError('bad', 'Сервис не вернул текст модели. Проверь модель и Base URL.')
  }
}
