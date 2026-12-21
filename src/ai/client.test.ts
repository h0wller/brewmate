import { afterEach, describe, expect, it, vi } from 'vitest'
import { AIError, askVision, recognizePackageLabel } from './client'

const image = 'data:image/jpeg;base64,AA=='
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const kindOf = async (run: () => Promise<unknown>) => {
  try { await run() } catch (error) { return error instanceof AIError ? error.kind : 'не AIError' }
  return 'нет ошибки'
}

describe('бесплатный сервер распознавания этикетки', () => {
  afterEach(() => vi.unstubAllGlobals())

  const kindFromFetch = async (fetchImpl: () => Promise<Response>) => {
    vi.stubGlobal('fetch', vi.fn(fetchImpl))
    return kindOf(() => recognizePackageLabel(null, image))
  }

  it('200 без result — ошибка, а не молчаливый успех', async () => {
    expect(await kindFromFetch(async () => reply(200, {}))).toBe('bad')
  })
  it('различает общий и личный лимит, по умолчанию считает личным', async () => {
    expect(await kindFromFetch(async () => reply(429, { error: 'limit', scope: 'global' }))).toBe('limit_global')
    expect(await kindFromFetch(async () => reply(429, { error: 'limit', scope: 'user' }))).toBe('limit_user')
    expect(await kindFromFetch(async () => reply(429, { error: 'limit' }))).toBe('limit_user')
  })
  it('перегрузка сервера не выглядит как лимит', async () => {
    expect(await kindFromFetch(async () => reply(503, { error: 'busy' }))).toBe('busy')
  })
  it('тайм-аут отличается от обычного сетевого сбоя', async () => {
    expect(await kindFromFetch(async () => { throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }) }))
      .toBe('timeout')
    expect(await kindFromFetch(async () => { throw new TypeError('Failed to fetch') })).toBe('network')
  })
  it('ограничивает запрос по времени через AbortSignal', async () => {
    let sentUrl = ''
    let sentInit: RequestInit | undefined
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      sentUrl = url
      sentInit = init
      return reply(200, { result: { bean: { name: 'X' } } })
    }))
    await recognizePackageLabel(null, image)
    expect(sentUrl).toBe('/api/vision')
    expect(sentInit?.signal).toBeInstanceOf(AbortSignal)
    expect(sentInit?.signal?.aborted).toBe(false)
  })
})

describe('распознавание со своим ключом', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('тайм-аут сетевого вызова возвращается как timeout', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw Object.assign(new Error('timed out'), { name: 'TimeoutError' })
    }))
    const cfg = { provider: 'custom', baseUrl: 'https://api.example.test/v1', apiKey: 'sk-test', model: 'm' }
    expect(await kindOf(() => askVision(cfg, image, 'prompt'))).toBe('timeout')
  })
})
