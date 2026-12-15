import { describe, expect, it } from 'vitest'
import type { BeanProfile, Recipe } from '../../types'
import { checkPreparedV60Open, selectPreparedV60 } from './PreparedV60Card'

const recipe: Recipe = { id: 'r', title: 'V60', method: 'v60', beanId: 'b', beanRoastDate: '2026-12-03', doseG: 15, waterG: 250, tempC: 93, steps: [{ duration: 45, pourTo: 45 }, { duration: 135, pourTo: 250 }], createdAt: 1 }
const bean: BeanProfile = { id: 'b', name: 'QA synthetic', createdAt: 1 }
const input = (r = recipe, b = bean) => ({ recipes: [r], beans: [b], recipesUnavailable: false, activeSessions: 'none' as const })

describe('prepared V60 reads the existing storage projection defensively', () => {
  it.each([
    ['missing title', { title: undefined }], ['numeric title', { title: 7 }],
    ['missing steps', { steps: undefined }], ['non-array steps', { steps: 'bad' }],
    ['null step', { steps: [null] }], ['missing pour target', { steps: [{ duration: 45 }] }],
    ['invalid pour target', { steps: [{ duration: 45, pourTo: 'bad' }] }],
    ['negative pour target', { steps: [{ duration: 45, pourTo: -1 }] }],
    ['opaque note', { steps: [{ duration: 45, pourTo: 45, note: { bad: 1 } }] }],
    ['opaque roast date', { beanRoastDate: { bad: 1 } }], ['opaque bean id', { beanId: { bad: 1 } }],
  ] as const)('%s disables shortcut without changing stored projection', (_name, patch) => {
    const r = { ...recipe, ...patch } as unknown as Recipe
    const before = JSON.stringify(r)
    expect(selectPreparedV60(input(r))).toBeNull()
    expect(JSON.stringify(r)).toBe(before)
  })
  it.each([undefined, 23, null, {}])('malformed linked bean name %j does not crash', name => {
    const b = { ...bean, name } as unknown as BeanProfile
    const before = JSON.stringify(b)
    expect(selectPreparedV60(input(recipe, b))?.beanName).toBe('Связанное зерно не найдено')
    expect(JSON.stringify(b)).toBe(before)
  })
  it('retains the valid recipe object, name and duration', () => {
    const result = selectPreparedV60(input())
    expect(result?.recipe).toBe(recipe)
    expect(result?.beanName).toBe(bean.name)
    expect(result?.totalSeconds).toBe(180)
  })
  it('does not infer an unlinked bean', () => {
    expect(selectPreparedV60(input({ ...recipe, beanId: undefined }))?.beanName).toBe('Зерно не привязано')
  })
  it('accepts a zero-pour hold', () => {
    expect(selectPreparedV60(input({ ...recipe, steps: [{ duration: 45, pourTo: 0 }, { duration: 135, pourTo: 250 }] }))).not.toBeNull()
  })
  it('blocks shortcut when draft state is not known to be absent', () => {
    for (const activeSessions of ['present', 'unknown'] as const) expect(selectPreparedV60({ ...input(), activeSessions })).toBeNull()
  })
  it('does not choose between multiple V60 plans', () => {
    expect(selectPreparedV60({ ...input(), recipes: [recipe, { ...recipe, id: 'r2' }] })).toBeNull()
  })
})


describe('prepared V60 click checks the displayed snapshot before navigating', () => {
  const snapshot = (recipes: Recipe[]) => ({ recipes, raw: JSON.stringify(recipes) })
  const expected = snapshot([recipe])
  const args = (override: Partial<Parameters<typeof checkPreparedV60Open>[0]> = {}) => ({
    recipeId: recipe.id, expectedRaw: expected.raw,
    readCurrentSnapshot: () => snapshot([recipe]), readDeleted: () => ({}),
    readPresence: () => 'none' as const, ...override,
  })
  it('allows the exact saved plan', () => expect(checkPreparedV60Open(args())).toBe('allowed'))
  it.each([{ doseG: 16 }, { steps: [{ duration: 180, pourTo: 240 }] }, { beanId: 'other' }])(
    'blocks a changed plan with the same ID: %j', patch => {
      expect(checkPreparedV60Open(args({ readCurrentSnapshot: () => snapshot([{ ...recipe, ...patch }]) }))).toBe('stale')
    },
  )
  it('blocks removed or ambiguous recipes', () => {
    for (const recipes of [[], [recipe, { ...recipe, id: 'r2' }]]) {
      expect(checkPreparedV60Open(args({ readCurrentSnapshot: () => snapshot(recipes) }))).toBe('stale')
    }
  })
  it('rejects missing and unreadable snapshots', () => {
    for (const expectedRaw of [undefined, null]) expect(checkPreparedV60Open(args({ expectedRaw }))).toBe('unavailable')
    expect(checkPreparedV60Open(args({ readCurrentSnapshot: () => ({ recipes: [recipe], raw: undefined }) }))).toBe('unavailable')
    expect(checkPreparedV60Open(args({ readCurrentSnapshot: () => { throw Error('storage') } }))).toBe('unavailable')
  })
  it('rejects a confirmed marker or marker read failure', () => {
    expect(checkPreparedV60Open(args({ readDeleted: () => ({ [recipe.id]: 4 }) }))).toBe('deleted')
    expect(checkPreparedV60Open(args({ readDeleted: () => { throw Error('markers') } }))).toBe('unavailable')
    expect(checkPreparedV60Open(args({ readDeleted: () => ({ other: 4 }) }))).toBe('allowed')
  })
  it('does not open a plan when session state changed or cannot be read', () => {
    expect(checkPreparedV60Open(args({ readPresence: () => 'present' }))).toBe('active')
    expect(checkPreparedV60Open(args({ readPresence: () => 'unknown' }))).toBe('unavailable')
    expect(checkPreparedV60Open(args({ readPresence: () => { throw Error('session') } }))).toBe('unavailable')
  })
  it('rejects invalid projections and mismatched click IDs even with identical raw', () => {
    for (const recipes of [[{ ...recipe, steps: undefined } as unknown as Recipe], [recipe, recipe], [{ ...recipe, method: 'espresso' }]]) {
      expect(checkPreparedV60Open(args({ readCurrentSnapshot: () => ({ recipes, raw: expected.raw }) }))).toBe('stale')
    }
    expect(checkPreparedV60Open(args({ recipeId: 'other' }))).toBe('stale')
  })
})
