import { methodSteps } from '../beans/engine'
import { describe, expect, it } from 'vitest'
import { decodeSharePreview } from './sharePreview'
import { publicDocument, readSharedRecipe, recipeLink } from './recipeShare'

const plan = {
  title: 'Киву', method: 'hario-switch', doseG: 15.75, waterG: 250, tempC: 93.5,
  steps: [{ duration: 80, pourTo: 250, valve: 'closed' }, { duration: 50, pourTo: 250, valve: 'open' }],
} as const
const source = {
  ...plan, id: 'private-id', beanId: 'private', createdAt: 123, grind: { setting: 'private' },
  waterPlan: { name: 'private' }, token: 'private', rating: 99, room: 'private',
  steps: plan.steps.map(step => ({ ...step, note: 'private', key: 'private' })),
}
describe('one public recipe', () => {
  it('round trips the allowlist only, including valve-only steps, without modifying the source', async () => {
    const before = structuredClone(source)
    const url = new URL(await recipeLink(source, 'https://example.org'))
    expect(url.pathname + url.search).toBe('/r')
    const { original } = await decodeSharePreview(url.hash.slice(1))
    expect(original).not.toMatch(/private|rating|instruction|grind|token|key|room/)
    expect(readSharedRecipe(original)).toEqual(plan)
    expect(source).toEqual(before)
  })
  it('rejects ambiguous or private documents', () => {
    const doc = publicDocument(source)
    const recipe = doc.recipes[0]
    for (const extra of [{ grind: {} }, { water: { value: 250, unit: 'oz' } }, { finish_s: 30 },
      { steps: [{ ...recipe.steps[0], instruction: 'private' }, recipe.steps[1]] }]) {
      expect(() => readSharedRecipe(JSON.stringify({ ...doc, recipes: [{ ...recipe, ...extra }] }))).toThrow()
    }
    expect(() => readSharedRecipe(JSON.stringify({ ...doc, recipes: [recipe, recipe] }))).toThrow()
  })
  it('never invents unknown parameters or serializes a non-string title', () => {
    for (const change of [{ title: { note: 'private' } }, { method: 'other' }, { doseG: NaN }, { tempC: 0 },
      { steps: [] }, { steps: [{ duration: 5, pourTo: 251 }] }, { steps: [{ duration: -1, pourTo: 250 }] }]) {
      expect(() => publicDocument(Object.assign({}, source, change))).toThrow()
    }
    const unknown = { ...source, steps: [{ duration: 120, pourTo: 250 }] }
    expect(readSharedRecipe(JSON.stringify(publicDocument(unknown))).steps).toEqual(unknown.steps)
  })
})

it('removes generated personal scores even if a historical title has been reused', () => {
  const title = 'Киву · проверенный ориентир · 5/5 · повтор'
  expect(publicDocument({ ...source, title }).recipes[0].title).toBe('Киву · повтор')
})

describe('Moccamaster public machine actions', () => {
  for (const [mode, doseG, waterG] of [['standard', 75, 1250], ['manual-prewet', 60, 1000]] as const) {
    it('preserves canonical machine actions without arbitrary notes or grinder: ' + mode, () => {
      const steps = methodSteps('moccamaster', doseG, waterG, { bloom: 35, moccamasterMode: mode })
      const source = { title: 'Moccamaster', method: 'moccamaster', doseG, waterG, tempC: 94, steps,
        note: 'private personal note', grind: { setting: 'private' }, beanId: 'private' }
      const original = JSON.stringify(publicDocument(source))
      expect(original).not.toMatch(/private|instruction|Промой|Запусти/)
      expect(readSharedRecipe(original).steps).toEqual(steps)
      expect(readSharedRecipe(original)).not.toHaveProperty('grind')
      const custom = { ...source, steps: steps.map((step,i) => i===1 ? { ...step, note: 'private instruction' } : step) }
      const customDoc = JSON.stringify(publicDocument(custom))
      expect(customDoc).not.toContain('private')
      expect(readSharedRecipe(customDoc).steps).toEqual(steps.map(({ duration, pourTo }) => ({ duration, pourTo })))
    })
  }
})

it('rejects mismatched machine modes, noncanonical extensions and false shape-only claims; preserves legacy links', () => {
  const base = { title: 'Moccamaster', method: 'moccamaster', doseG: 75, waterG: 1250, tempC: 94,
    steps: methodSteps('moccamaster', 75, 1250, { bloom: 35, moccamasterMode: 'standard' }).map((step,i) => ({ ...step, duration: step.duration+i })) }
  const doc = publicDocument(base)
  const r = doc.recipes[0]
  expect(readSharedRecipe(JSON.stringify(doc)).steps).toEqual(base.steps)
  const ext = (value: object) => ({ 'org.brewmate': value })
  for (const extra of [
    { ext: ext({ moccamaster_mode: 'manual-prewet' }) },
    { ext: ext({ moccamaster_mode: 'unknown' }) },
    { ext: ext({ moccamaster_mode: 'standard', switch_valves: [] }) },
    { ext: ext({ moccamaster_mode: 'standard', private: 'note' }) },
    { steps: r.steps.map((s,i) => i===1 ? { ...s, to_water: { value: 500, unit: 'gram' } } : s) },
    { method: 'pour_over', brewer: { id: 'hario-v60' } },
  ]) expect(() => readSharedRecipe(JSON.stringify({ ...doc, recipes: [{ ...r, ...extra }] }))).toThrow()
  const legacy = { ...base, steps: base.steps.map(({duration,pourTo}) => ({duration,pourTo})) }
  const old = JSON.stringify(publicDocument(legacy))
  const malformed = { ...base, steps: base.steps.map((step,i) => i === 1 ? {...step,note: 42 as unknown as string} : step) }
  expect(JSON.stringify(publicDocument(malformed))).toBe(old)
  expect(old).not.toContain('moccamaster_mode')
  expect(readSharedRecipe(old)).toEqual(legacy)
  expect(JSON.stringify(publicDocument(readSharedRecipe(old)))).toBe(old)
  const prewet = { ...base, steps: methodSteps('moccamaster', 75, 1250, {bloom:35,moccamasterMode:'manual-prewet'})
    .map((step,i) => i===1 ? {...step,pourTo:200,duration:40}:step) }
  expect(readSharedRecipe(JSON.stringify(publicDocument(prewet))).steps).toEqual(prewet.steps)
})
