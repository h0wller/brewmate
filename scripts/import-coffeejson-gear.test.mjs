import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { parseRegistry } from '../src/equipment/deviceCatalog'
import { updateEquipmentCatalog } from './import-coffeejson-gear.mjs'

const dirs = []
const row = (id, label, extra = {}) => ({ id, label, roles: ['scale'], ...extra })
const registry = (version, gear) => ({ version, gear })
const seed = { sourceVersion: '2026-12-07', models: [row('acaia-lunar', 'Acaia Lunar')] }

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'brewmate-catalog-'))
  dirs.push(dir)
  const seedPath = join(dir, 'coffeejsonSeed.json')
  const reportPath = join(dir, 'report.md')
  writeFileSync(seedPath, JSON.stringify(seed, null, 2) + '\n')
  return { seedPath, reportPath }
}

const fetchJson = payload => async () => new Response(JSON.stringify(payload))

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

it('добавляет новую модель из источника без статуса драйвера или проверки', async () => {
  const { seedPath, reportPath } = setup()
  const payload = registry('2026-12-15', [
    row('acaia-lunar', 'Acaia Lunar'),
    row('new-scale', 'New Scale', { supportsBrewMate: true, driver: 'fake', verified: true }),
  ])
  const result = await updateEquipmentCatalog({
    source: 'https://example.test/gear.json', seedPath, reportPath, fetchImpl: fetchJson(payload),
  })
  expect(result.changed).toBe(true)
  const saved = JSON.parse(readFileSync(seedPath, 'utf8'))
  expect(saved).toEqual({
    sourceVersion: '2026-12-15',
    models: [
      row('acaia-lunar', 'Acaia Lunar'),
      row('new-scale', 'New Scale'),
    ],
  })
  expect(saved.models.every(model => Object.keys(model).sort().join(',') === 'id,label,roles')).toBe(true)
  expect(parseRegistry(payload, 1).models).toEqual(saved.models)
  const report = readFileSync(reportPath, 'utf8')
  expect(report).toContain('New Scale')
  expect(report).toContain('без статуса «есть драйвер» или «физически проверено»')
  expect(readFileSync(seedPath, 'utf8')).not.toMatch(/driver|verified|supportsBrewMate/i)
})

it('не создаёт отчёт и не меняет seed, если источник не изменился', async () => {
  const { seedPath, reportPath } = setup()
  const before = readFileSync(seedPath, 'utf8')
  const result = await updateEquipmentCatalog({
    source: 'https://example.test/gear.json', seedPath, reportPath,
    fetchImpl: fetchJson(registry('2026-12-07', [row('acaia-lunar', 'Acaia Lunar')])),
  })
  expect(result.changed).toBe(false)
  expect(result.report).toBeNull()
  expect(readFileSync(seedPath, 'utf8')).toBe(before)
  expect(existsSync(reportPath)).toBe(false)
})

it('не портит последний каталог при битом ответе, дублях и старой версии', async () => {
  const { seedPath, reportPath } = setup()
  const before = readFileSync(seedPath, 'utf8')
  const brokenResponses = [
    async () => new Response('not json', { status: 200 }),
    async () => new Response('unavailable', { status: 503 }),
    async () => new Response(JSON.stringify(registry('2026-12-15', [row('same', 'One'), row('same', 'Two')]))),
    async () => new Response(JSON.stringify(registry('2020-01-01', [row('acaia-lunar', 'Acaia Lunar')]))),
    async () => new Response(JSON.stringify({ version: '2026-12-15', gear: 'bad' })),
  ]
  for (const fetchImpl of brokenResponses) {
    await expect(updateEquipmentCatalog({
      source: 'https://example.test/gear.json', seedPath, reportPath, fetchImpl,
    })).rejects.toThrow()
    expect(readFileSync(seedPath, 'utf8')).toBe(before)
    expect(existsSync(reportPath)).toBe(false)
  }
})

it('reports category changes without requiring an upstream version bump', async () => {
  const { seedPath, reportPath } = setup()
  const changed = row('acaia-lunar', 'Acaia Lunar', { roles: ['brewer'] })
  const fetchImpl = fetchJson(registry(seed.sourceVersion, [changed]))
  const result = await updateEquipmentCatalog({ source: 'https://example.test/gear.json', seedPath, reportPath, fetchImpl })
  expect(result.snapshot.models).toEqual([changed])
  expect(result.report).toContain('scale) → Acaia Lunar (acaia-lunar; brewer)')
  const repeat = await updateEquipmentCatalog({ source: 'https://example.test/gear.json', seedPath, fetchImpl })
  expect(repeat.changed).toBe(false)
})
