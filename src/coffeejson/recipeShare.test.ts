import { describe, expect, it } from 'vitest'
import { decodeSharePreview } from './sharePreview'
import { publicDocument, readSharedRecipe, recipeLink } from './recipeShare'

const plan = {
  title: 'Киву', method: 'hario-switch', doseG: 15.75, waterG: 250, tempC: 93.5,
  steps: [{ duration: 80, pourTo: 250, valve: 'closed' }, { duration: 50, pourTo: 250, valve: 'open' }],
} as const
const source = {
  ...plan, id: 'private-id', beanId: 'private', createdAt: 123, grind: { setting: 'private' },
  waterPlan: { name: 'private' }, processLabelText:'private-process-text', token: 'private', rating: 99, room: 'private',
  steps: plan.steps.map(step => ({ ...step, note: 'private', key: 'private' })),
}
describe('one public recipe', () => {
  it('round trips the allowlist only, including valve-only steps, without modifying the source', async () => {
    const before = structuredClone(source)
    const url = new URL(await recipeLink(source, 'https://example.org'))
    expect(url.pathname + url.search).toBe('/r')
    const { original } = await decodeSharePreview(url.hash.slice(1))
    expect(original).not.toMatch(/private|rating|instruction|grind|token|key|room|processLabelText/)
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
