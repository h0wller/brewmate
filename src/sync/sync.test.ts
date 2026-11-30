import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData } from './merge'
import { syncAll } from './sync'

afterEach(() => vi.unstubAllGlobals())

describe('syncAll request authorization header', () => {
  it('sends x-sync-code on both pull and upsert', async () => {
    const requests: { url: string; method: string; headers: Headers; body: string }[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        url: String(input),
        method: init?.method ?? 'GET',
        headers: new Headers(init?.headers),
        body: String(init?.body ?? ''),
      })
      if (init?.method === 'GET') {
        return new Response(JSON.stringify({ data: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(null, { status: 201 })
    }))

    const cfg = {
      url: 'https://brewmate-test.supabase.co',
      anonKey: 'public-test-key',
      code: 'BM-ABCD-EFGH-JKLM',
    }

    await syncAll(cfg, emptyData())

    expect(requests).toHaveLength(2)
    expect(requests[0].method).toBe('GET')
    expect(requests[1].method).toBe('POST')
    for (const request of requests) {
      expect(request.headers.get('x-sync-code')).toBe(cfg.code)
    }
    expect(requests[0].url).toContain('id=eq.BM-ABCD-EFGH-JKLM')
    expect(requests[1].body).toContain('"id":"BM-ABCD-EFGH-JKLM"')
  })
})
