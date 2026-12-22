import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { updateVarietalCatalog } from './import-coffeejson-varietals.mjs'

const dirs = []
const commit = 'a'.repeat(40)
const catalog = { varietals: [{ name: 'SL28', aliases: ['SL-28'] }, { name: 'Gesha', aliases: ['Geisha', 'gesha', 'geisha'] }] }
const body = JSON.stringify(catalog)
const fetchJson = async () => new Response(body)
const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), 'brewmate-varietals-'))
  dirs.push(dir)
  return join(dir, 'seed.json')
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

it('pins the source, removes aliases repeated within one entry and does not rewrite an identical seed', async () => {
  const seedPath = setup()
  const fetchImpl = vi.fn(fetchJson)
  const { snapshot, changed } = await updateVarietalCatalog({ commit, seedPath, fetchImpl })
  expect(changed).toBe(true)
  expect(fetchImpl.mock.calls[0][0]).toBe(`https://raw.githubusercontent.com/coffeejson-org/coffeejson/${commit}/registries/varietals.json`)
  expect(snapshot).toMatchObject({
    schemaVersion: 1, source: { commit, license: 'CC0-1.0' },
    varieties: [{ name: 'Gesha', aliases: ['Geisha'] }, { name: 'SL28', aliases: ['SL-28'] }],
  })
  expect(snapshot.source.sha256).toMatch(/^[0-9a-f]{64}$/)
  expect(JSON.parse(readFileSync(seedPath, 'utf8'))).toEqual(snapshot)
  const modified = statSync(seedPath).mtimeMs
  await expect(updateVarietalCatalog({ commit, seedPath, fetchImpl })).resolves.toMatchObject({ changed: false })
  expect(statSync(seedPath).mtimeMs).toBe(modified)
})

it('preserves the last good seed for bad data, conflicting names/aliases, changed pinned content and HTTP error', async () => {
  const seedPath = setup()
  await updateVarietalCatalog({ commit, seedPath, fetchImpl: fetchJson })
  const before = readFileSync(seedPath, 'utf8')
  const broken = [
    ['main', () => new Response(body), /полный SHA/],
    [commit, () => new Response('unavailable', { status: 503 }), /HTTP 503/],
    [commit, () => new Response('not json'), /JSON/],
    [commit, () => Response.json({ varietals: [] }), /список varietals/],
    [commit, () => Response.json({ varietals: [{ name: 'Gesha', aliases: 'Geisha' }] }), /синонимы/],
    [commit, () => Response.json({ varietals: [{ name: 'Gesha' }, { name: 'gesha' }] }), /повторяется название/],
    [commit, () => Response.json({ varietals: [{ name: 'Gesha', aliases: ['SL28'] }, { name: 'SL28' }] }), /неоднозначный синоним/],
    [commit, () => Response.json({ varietals: [{ name: 'Bourbon' }] }), /том же SHA/],
  ]
  for (const [pin, fetchImpl, message] of broken) {
    await expect(updateVarietalCatalog({ commit: pin, seedPath, fetchImpl })).rejects.toThrow(message)
    expect(readFileSync(seedPath, 'utf8')).toBe(before)
  }
  const next = await updateVarietalCatalog({
    commit: 'b'.repeat(40), seedPath, fetchImpl: async () => Response.json({ varietals: [{ name: 'Bourbon' }] }),
  })
  expect(next).toMatchObject({ changed: true, snapshot: { varieties: [{ name: 'Bourbon', aliases: [] }] } })
})
