import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { askChat, askCompanion, askVision, pingAI, recognizePackageLabel } from '../src/ai/client'
import { askCompanionBYOK, askCompanionFree } from '../src/companion/chatClient'

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })
const messages = [{ role: 'user' as const, content: 'Test' }]
const fakeImage = 'data:image/jpeg;base64,AA=='

describe('AI deadlines on real local HTTP responses', () => {
  for (const mode of ['headers', 'body'] as const) {
    for (const endpoint of ['ping', 'vision', 'vision-free', 'chat-free', 'chat-byok', 'legacy-chat', 'legacy-companion'] as const) {
      it(`${endpoint}: aborts stalled ${mode} and reports timeout`, async () => {
        let requestCount = 0
        let sentHeaders = false
        let suppliedSignal = false
        const server = createServer((_req, res) => {
          requestCount++
          if (mode === 'body') {
            res.writeHead(200, { 'content-type': 'application/json' })
            res.write('{"unfinished":')
            sentHeaders = true
          }
          // Intentionally do not send headers (mode=headers) or finish the body.
        })
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
        const baseUrl = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
        const cfg = {provider:'custom',baseUrl,apiKey:'synthetic',model:'test'}
        const nativeFetch = globalThis.fetch
        const nativeTimeout = AbortSignal.timeout.bind(AbortSignal)
        const timeout = vi.spyOn(AbortSignal,'timeout').mockImplementation(ms => nativeTimeout(Math.min(ms,400)))
        // Unlike a Response.json mock, this is a real fetch and live stalled body.
        vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
          suppliedSignal = !!init?.signal
          return nativeFetch(input.startsWith('/') ? baseUrl + input : input, { ...init, signal: init?.signal ?? nativeTimeout(500) })
        })
        const run = {
          ping: () => pingAI(cfg), vision: () => askVision(cfg,fakeImage,'test'),
          'vision-free': () => recognizePackageLabel(null,fakeImage),
          'chat-free': () => askCompanionFree('test','',[]),
          'chat-byok': () => askCompanionBYOK(cfg,messages),
          'legacy-chat': () => askChat(cfg,messages), 'legacy-companion': () => askCompanion('test'),
        }[endpoint]
        try {
          await expect(run()).rejects.toMatchObject({kind:'timeout'})
          expect(requestCount).toBe(1)
          expect(suppliedSignal).toBe(true)
          expect(timeout).toHaveBeenCalledWith(30_000)
          expect(sentHeaders).toBe(mode === 'body')
        } finally {
          server.closeAllConnections()
          await new Promise<void>(resolve => server.close(() => resolve()))
        }
      })
    }
  }
})

it('all AI transports classify refused requests without revealing raw provider errors', async () => {
  const cfg = {provider:'custom',baseUrl:'https://example.invalid/v1',apiKey:'synthetic',model:'test'}
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('RAW_ERROR_SENTINEL synthetic') }))
  for (const run of [() => pingAI(cfg), () => askVision(cfg,fakeImage,'test'), () => recognizePackageLabel(null,fakeImage),
    () => askCompanionFree('test','',[]), () => askCompanionBYOK(cfg,messages), () => askChat(cfg,messages), () => askCompanion('test')]) {
    const error = await run().then(() => null, error => error)
    expect(error).toMatchObject({kind:'network'})
    expect(error.message).not.toContain('RAW_ERROR_SENTINEL')
  }
})
