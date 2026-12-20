import { afterEach, expect, it, vi } from 'vitest'
import { cachedCatalog, GEAR_SOURCE, parseRegistry, refreshCatalog } from './deviceCatalog'

const row = { id: 'scale-example', label: 'Scale Example', roles: ['scale'], supportsBrewMate: true }
const make = (v = '2026-12-15', gear: unknown[] = [row]) => ({ version: v, gear })
const get = (payload: unknown) => async () => new Response(JSON.stringify(payload))

afterEach(() => vi.unstubAllGlobals())

it('keeps only catalog metadata and rejects duplicate IDs', () => {
  expect(parseRegistry(make(), 1).models).toEqual([{ roles: ['scale'], id: 'scale-example', label: 'Scale Example' }])
  expect(() => parseRegistry(make(undefined, [row, row]), 1)).toThrow()
})

it('checks the public source without app data and throttles display refresh for one day', async () => {
  const request = vi.fn(get(make()))
  vi.stubGlobal('fetch', request)
  const write = vi.fn()
  const controller = new AbortController()
  const current = cachedCatalog(() => ({ getItem: () => null }))
  const updated = await refreshCatalog(current, () => ({ setItem: write }), controller.signal, 1000)
  expect(request).toHaveBeenCalledWith(GEAR_SOURCE, expect.objectContaining({ credentials: 'omit', referrerPolicy: 'no-referrer' }))
  expect(write).toHaveBeenCalledTimes(1)
  expect(await refreshCatalog(updated, () => ({ setItem: write }), controller.signal, 1001)).toBe(updated)
  expect(request).toHaveBeenCalledTimes(1)
})

it('refuses downgrades and unavailable or oversized data without replacing the snapshot', async () => {
  const current = cachedCatalog(() => ({ getItem: () => null }))
  const write = vi.fn()
  const signal = new AbortController().signal
  const responses = [
    new Response(JSON.stringify(make('2026-01-01'))),
    new Response('unavailable', { status: 503 }),
    new Response(' '.repeat(256 * 1024 + 1)),
  ]
  for (const response of responses) {
    vi.stubGlobal('fetch', async () => response)
    await expect(refreshCatalog(current, () => ({ setItem: write }), signal)).rejects.toThrow()
  }
  expect(write).not.toHaveBeenCalled()
  expect(current.models.length).toBeGreaterThan(0)
})

it('retains all registry roles without duplicating models or trusting compatibility claims', () => {
  const snapshot = parseRegistry(make(undefined, [
    row,
    { ...row, id: 'dual', label: 'Dual use', roles: ['grinder', 'brewer'], driver: 'external' },
    { ...row, id: 'new-role', label: 'New Role', roles: ['future-role'] },
  ]), 1)
  expect(snapshot.models).toEqual([
    { id: 'dual', label: 'Dual use', roles: ['brewer', 'grinder'] },
    { id: 'new-role', label: 'New Role', roles: ['future-role'] },
    { id: 'scale-example', label: 'Scale Example', roles: ['scale'] },
  ])
  expect(() => parseRegistry(make(undefined, [row, { ...row, roles: ['grinder'] }]), 1)).toThrow()
})
