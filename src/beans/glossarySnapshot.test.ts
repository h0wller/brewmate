import { afterEach, expect, it, vi } from 'vitest'
import seed from '../../bean-glossary.json'
import { beanGlossary } from './glossary'
import { bundledGlossary, cachedGlossary, checkGlossary, parseGlossary, refreshGlossary } from './glossarySnapshot'

const fresh = { ...seed, revision: seed.revision + 1 }
const added = { ...seed.entries[0], id: 'variety:sample', title: { ru: 'Пример', en: 'Example' } }
function storage(initial: unknown = null) {
  let value = JSON.stringify(initial)
  const setItem = vi.fn((_key: string, raw: string) => { value = raw })
  vi.stubGlobal('localStorage', { getItem: () => value, setItem })
  return setItem
}

afterEach(() => vi.unstubAllGlobals())

it('shares one private background check and restores an entire bilingual snapshot', async () => {
  const write = storage()
  const request = vi.fn(async () => Response.json({ ...fresh, entries: [...seed.entries, added] }))
  vi.stubGlobal('navigator', { onLine: true })
  vi.stubGlobal('fetch', request)
  const first = checkGlossary()
  expect(checkGlossary()).toBe(first)
  await first
  expect(checkGlossary()).toBeUndefined()
  expect(request).toHaveBeenCalledTimes(1)
  expect(request).toHaveBeenCalledWith('/bean-glossary.json', expect.objectContaining({
    mode: 'same-origin', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
  }))
  expect(write).toHaveBeenCalledTimes(1)
  const saved = cachedGlossary()
  expect(saved.revision).toBe(fresh.revision)
  expect(beanGlossary({ variety: 'Sample' }, 'en', saved)[0].title).toBe('Example')
})

it('rejects duplicate or malformed IDs, unapproved links, extra fields and broken translations', () => {
  for (const patch of [
    { id: 'origin' }, { id: 'variety:BOURBON' }, { id: 'recipe:temp' }, { title: { ru: 'A' } },
    { text: { ru: ' ', en: 'A' } }, { text: { ru: 'я'.repeat(801), en: 'A' } },
    { source: 'javascript:alert(1)' }, { source: 'https://pubmed.ncbi.nlm.nih.gov.evil.test/123/' },
    { source: 'https://pubmed.ncbi.nlm.nih.gov@evil.test/123/' }, { source: 'https://pubmed.ncbi.nlm.nih.gov/123/?q=x' },
    { tempC: 95 }, { grind: {} }, { doseG: 15 },
  ]) {
    expect(() => parseGlossary({ ...fresh, entries: [...fresh.entries, { ...added, ...patch }] })).toThrow()
  }
})

it('preserves the last valid revision on a damaged, partial, incompatible, oversized or unavailable update', async () => {
  const write = storage(fresh)
  const next = { ...fresh, revision: fresh.revision + 1 }
  for (const response of [
    Response.json(seed), Response.json(fresh), Response.json({ ...next, formatVersion: 2 }),
    Response.json({ ...next, revision: 1.5 }), Response.json({ ...next, rules: [] }),
    Response.json({ ...next, entries: next.entries.slice(1) }),
    Response.json({ ...next, entries: [...next.entries, { ...added, source: 'http://example.org' }] }),
    new Response('{'), new Response(' '.repeat(128 * 1024) + JSON.stringify(next)),
    new Response(null, { status: 503 }), null,
  ]) {
    vi.stubGlobal('fetch', async () => {
      if (!response) throw new TypeError('offline')
      return response
    })
    expect((await refreshGlossary()).revision).toBe(fresh.revision)
  }
  expect(write).not.toHaveBeenCalled()
})

it('does not drop an entry from an earlier update or roll back a newer tab', async () => {
  const write = storage({ ...fresh, entries: [...fresh.entries, added] })
  vi.stubGlobal('fetch', async () => Response.json({ ...fresh, revision: fresh.revision + 1 }))
  expect((await refreshGlossary()).entries.has(added.id)).toBe(true)
  expect(write).not.toHaveBeenCalled()
  const newer = storage({ ...fresh, revision: fresh.revision + 2 })
  expect((await refreshGlossary()).revision).toBe(fresh.revision + 2)
  expect(newer).not.toHaveBeenCalled()
})

it('falls back to the bundle for broken storage, and retains saved data on quota failure', async () => {
  storage({ ...fresh, entries: [] })
  expect(cachedGlossary()).toBe(bundledGlossary)
  vi.stubGlobal('fetch', async () => { throw new TypeError('offline') })
  expect(await refreshGlossary()).toBe(bundledGlossary)
  storage(fresh).mockImplementation(() => { throw new Error('quota') })
  vi.stubGlobal('fetch', async () => Response.json({ ...fresh, revision: fresh.revision + 1 }))
  expect((await refreshGlossary()).revision).toBe(fresh.revision)
})
