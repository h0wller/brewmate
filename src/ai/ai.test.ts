import { afterEach, describe, expect, it, vi } from 'vitest'
import { AIError, AI_PROVIDERS, buildPackagePrompt, parseProxyResponse, pingAI } from './client'
import type { AIConfig } from './client'
import { fitStepsToWater } from './fit'
import { fitSize } from './image'

const kindOf = (status: number, body: unknown) => {
  try { parseProxyResponse(status, body) } catch (e) { return e instanceof AIError ? e.kind : 'не AIError' }
  return 'нет ошибки'
}
const messageOf = (status: number, body: unknown) => {
  try { parseProxyResponse(status, body) } catch (e) { return (e as Error).message }
  return ''
}

describe('parseProxyResponse', () => {
  it('200 с result возвращает результат', () => {
    expect(parseProxyResponse(200, { result: { bean: { name: 'x' } } })).toEqual({ bean: { name: 'x' } })
  })
  it('200 без result — ошибка, а не молчаливое «пусто»', () => {
    expect(kindOf(200, {})).toBe('bad')
    expect(kindOf(200, { result: 'строка' })).toBe('bad')
  })
  it('лимит на человека и общий лимит различаются и подсказывают про свой ключ', () => {
    const resetAt = '2026-10-25T00:00:00.000Z'
    expect(kindOf(429, { error: 'limit', scope: 'user', resetAt })).toBe('limit_user')
    expect(kindOf(429, { error: 'limit', scope: 'global', resetAt })).toBe('limit_global')
    expect(messageOf(429, { error: 'limit', scope: 'user', resetAt })).toContain('свой ключ')
  })
  it('503: перегрузка и «не настроено» — разные ошибки', () => {
    expect(kindOf(503, { error: 'busy' })).toBe('busy')
    expect(kindOf(503, { error: 'not_configured' })).toBe('unavailable')
  })
  it('404/405 (нет серверной функции, например в vite dev) — понятное сообщение', () => {
    expect(kindOf(404, null)).toBe('unavailable')
    expect(messageOf(405, null)).toContain('vercel dev')
  })
  it('прочее: 413, 400 с пояснением, 500', () => {
    expect(kindOf(413, {})).toBe('bad')
    expect(messageOf(400, { message: 'нужна картинка' })).toContain('нужна картинка')
    expect(kindOf(500, null)).toBe('busy')
  })
})

describe('AI_PROVIDERS и проверка подключения', () => {
  const cfg: AIConfig = {
    provider: 'custom', baseUrl: 'https://api.example.test/v1/', apiKey: 'sk-test-secret', model: 'test-model',
  }

  afterEach(() => vi.unstubAllGlobals())

  it('подписи провайдеров не обещают бесплатный тариф', () => {
    for (const p of AI_PROVIDERS) expect(p.label.toLowerCase()).not.toMatch(/free|бесплат/)
  })

  it('pingAI шлёт тестовый текстовый запрос и не возвращает сырой ответ или ключ', async () => {
    let sentUrl = ''
    let sentInit: RequestInit | undefined
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      sentUrl = url
      sentInit = init
      return new Response(JSON.stringify({
        choices: [{ message: { content: 'RAW_SERVICE_SENTINEL' } }], echo: 'sk-test-secret',
      }), { status: 200 })
    }))

    await expect(pingAI(cfg)).resolves.toBeUndefined()
    expect(sentUrl).toBe('https://api.example.test/v1/chat/completions')
    expect(sentInit?.headers).toMatchObject({ Authorization: 'Bearer sk-test-secret' })
    expect(String(sentInit?.body)).toContain('Ответь одним словом: кофе')
  })

  it('ошибки 401/403/404/429/500 понятны и не содержат сырой ответ или ключ', async () => {
    for (const status of [401, 403, 404, 429, 500]) {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(
        `RAW_ERROR_SENTINEL sk-test-secret ${status}`, { status },
      )))
      const error = await pingAI(cfg).then(() => new AIError('bad', 'ожидалась ошибка'), e => e as AIError)
      expect(error).toBeInstanceOf(AIError)
      expect(error.message).toContain(String(status))
      expect(error.message).not.toContain('RAW_ERROR_SENTINEL')
      expect(error.message).not.toContain('sk-test-secret')
    }
  })

  it('сетевая ошибка и не-JSON не раскрывают сырой ответ', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('network RAW_SENTINEL') }))
    let error = await pingAI(cfg).then(() => new AIError('bad', 'ожидалась ошибка'), e => e as AIError)
    expect(error).toBeInstanceOf(AIError)
    expect(error.message).not.toContain('RAW_SENTINEL')

    vi.stubGlobal('fetch', vi.fn(async () => new Response('RAW_HTML_SENTINEL', { status: 200 })))
    error = await pingAI(cfg).then(() => new AIError('bad', 'ожидалась ошибка'), e => e as AIError)
    expect(error).toBeInstanceOf(AIError)
    expect(error.message).not.toContain('RAW_HTML_SENTINEL')
  })
})

describe('fitSize', () => {
  it('уменьшает по длинной стороне с сохранением пропорций', () => {
    expect(fitSize(4000, 3000)).toEqual({ w: 1024, h: 768 })
    expect(fitSize(3000, 4000)).toEqual({ w: 768, h: 1024 })
  })
  it('маленькие картинки не увеличивает', () => {
    expect(fitSize(500, 300)).toEqual({ w: 500, h: 300 })
  })
  it('не даёт нулевой стороны', () => {
    expect(fitSize(10000, 1)).toEqual({ w: 1024, h: 1 })
  })
})

describe('fitStepsToWater', () => {
  const steps = [
    { duration: 45, pourTo: 45, note: 'блюм' },
    { duration: 30, pourTo: 150, note: '' },
    { duration: 30, pourTo: 240, note: '' },
  ]
  it('доза 60 г вместо 15: шаги подтягиваются под всю воду, порядок сохраняется', () => {
    const out = fitStepsToWater(steps, 960)
    expect(out.map(s => s.pourTo)).toEqual([180, 600, 960])
    expect(out.map(s => s.duration)).toEqual([45, 30, 30])
  })
  it('если уже совпало или вода некорректна — без изменений', () => {
    expect(fitStepsToWater(steps, 240)).toBe(steps)
    expect(fitStepsToWater(steps, 0)).toBe(steps)
    expect(fitStepsToWater([], 240)).toEqual([])
  })
})

describe('промпт: доза и вода', () => {
  it('подставляет дозу, воду, устройство и данные карточки зерна', () => {
    const p = buildPackagePrompt('V60', { doseG: 60, water: 'hard' })
    expect(p.includes('доза 60 г')).toBe(true)
    expect(p).toContain('высокий TDS')
    const devicePrompt = buildPackagePrompt('Moccamaster', { doseG: 30, bean: { process: 'honey', roastLevel: 'light', roastDate: '2026-10-01' } })
    expect(devicePrompt).toContain('Moccamaster')
    expect(devicePrompt).toContain('машинный цикл')
    expect(devicePrompt).toContain('приложение рассчитывает')
    expect(devicePrompt).not.toContain('"tempC": 88-96')
    expect(devicePrompt).toContain('обработка: honey')
    expect(devicePrompt).toContain('обжарка: light')
    expect(devicePrompt).toContain('2026-10-01')
    expect(buildPackagePrompt('V60').includes('доза 15 г')).toBe(true)
  })
})
