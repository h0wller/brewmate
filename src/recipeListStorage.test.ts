import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadRecipeListSnapshot, saveRecipeListChange } from './storage'
import { recipeSaveFailure } from './recipeListStorage'

const key = 'brewmate.recipes.v1'
const deletedKey = 'brewmate.deleted.v1'
const common = {
  method: 'v60', doseG: 15, waterG: 250, tempC: 92,
  steps: [{ duration: 30, pourTo: 250 }], createdAt: 1, updatedAt: 2,
}
const a = {
  ...common, id: 'a', title: 'A',
  grind: { setting: '22', future: { samples: [1, 2] }, grinder: { id: 'custom', future: { value: 'A' } } },
}
const b = {
  ...common, id: 'b', title: 'B',
  grind: { setting: '30', future: { value: 'B' }, grinder: { id: 'custom', future: { value: 'B' } } },
}

describe('App recipe-list persistence (#137)', () => {
  let memory: Map<string, string>
  beforeEach(() => {
    memory = new Map([[key, JSON.stringify([a, b])]])
    vi.stubGlobal('localStorage', {
      getItem: (name: string) => memory.get(name) ?? null,
      setItem: (name: string, value: string) => { memory.set(name, value) },
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('preserves both raw nested grind values when another recipe is favorited', () => {
    const expected = loadRecipeListSnapshot()
    expect(expected.recipes[0].grind).not.toHaveProperty('future')
    expect(expected.recipes[0].grind?.grinder).not.toHaveProperty('future')
    const favorite = { ...expected.recipes[1], favorite: true, updatedAt: 3 }
    const saved = saveRecipeListChange(expected, [expected.recipes[0], favorite], 'b')
    expect(saved).toBeDefined()
    const result = JSON.parse(memory.get(key)!)
    expect(result).toEqual([a, { ...b, favorite: true, updatedAt: 3 }])
    expect(saved?.raw).toBe(memory.get(key))
    expect(loadRecipeListSnapshot().recipes[1].favorite).toBe(true)
  })

  it('does not restore a recipe removed from the requested list on a later save', () => {
    const expected = loadRecipeListSnapshot()
    const saved = saveRecipeListChange(expected, [expected.recipes[1]])!
    expect(JSON.parse(memory.get(key)!)).toEqual([b])
    memory.set(deletedKey, JSON.stringify({ a: 3 }))
    expect(saveRecipeListChange(saved, [{ ...saved.recipes[0], favorite: true, updatedAt: 4 }], 'b')).toBeDefined()
    expect(JSON.parse(memory.get(key)!)).toEqual([{ ...b, favorite: true, updatedAt: 4 }])
  })

  it('refuses a stale snapshot even when only an unknown grind field changed', () => {
    const expected = loadRecipeListSnapshot()
    const newer = JSON.stringify([{ ...a, grind: { ...a.grind, future: { samples: [99] } } }, b])
    memory.set(key, newer)
    expect(saveRecipeListChange(expected, [expected.recipes[0], { ...expected.recipes[1], favorite: true }], 'b')).toBeUndefined()
    expect(memory.get(key)).toBe(newer)
  })

  it('refuses to restore a recipe deleted by another writer', () => {
    const expected = loadRecipeListSnapshot()
    const newer = JSON.stringify([b])
    memory.set(key, newer)
    expect(saveRecipeListChange(expected, [expected.recipes[0], { ...expected.recipes[1], favorite: true }], 'b')).toBeUndefined()
    expect(memory.get(key)).toBe(newer)
  })

  it('lets an unrelated favorite proceed without reviving an already-stored marked sibling', () => {
    memory.set(deletedKey, JSON.stringify({ a: 3 }))
    const expected = loadRecipeListSnapshot()
    const favorite = { ...expected.recipes[1], favorite: true, updatedAt: 4 }
    expect(saveRecipeListChange(expected, [expected.recipes[0], favorite], 'b')).toBeDefined()
    expect(JSON.parse(memory.get(key)!)).toEqual([a, { ...b, favorite: true, updatedAt: 4 }])
    expect(JSON.parse(memory.get(deletedKey)!)).toEqual({ a: 3 })
  })

  it('rejects a confirmed deletion marker even if the old recipe bytes remain', () => {
    const expected = loadRecipeListSnapshot()
    memory.set(deletedKey, JSON.stringify({ a: 2 }))
    expect(saveRecipeListChange(expected, [{ ...expected.recipes[0], favorite: true, updatedAt: 9 }, expected.recipes[1]], 'a')).toBeUndefined()
    expect(memory.get(key)).toBe(expected.raw)
  })

  it('keeps explicit grind editing semantics and does not copy opaque fields across IDs', () => {
    const expected = loadRecipeListSnapshot()
    const edited = { ...expected.recipes[0], grind: { setting: '55' }, updatedAt: 3 }
    const created = { ...edited, id: 'c', title: 'C' }
    expect(saveRecipeListChange(expected, [created, edited, expected.recipes[1]])).toBeDefined()
    expect(JSON.parse(memory.get(key)!)).toEqual([created, edited, b])
  })

  it('does not replace invalid storage with a list based on an empty fallback', () => {
    memory.set(key, '{bad')
    const expected = loadRecipeListSnapshot()
    expect(expected.recipes).toEqual([])
    expect(saveRecipeListChange(expected, [{ ...a, id: 'new' }])).toBeUndefined()
    expect(memory.get(key)).toBe('{bad')
  })

  it('rejects duplicate stored IDs instead of selecting the wrong raw grind', () => {
    const duplicate = JSON.stringify([a, { ...b, id: a.id }])
    memory.set(key, duplicate)
    const expected = loadRecipeListSnapshot()
    expect(saveRecipeListChange(expected, [expected.recipes[0]])).toBeUndefined()
    expect(memory.get(key)).toBe(duplicate)
  })

  it('allows the first write when the recipe key really was absent', () => {
    memory.delete(key)
    const expected = loadRecipeListSnapshot()
    expect(expected.raw).toBeNull()
    const created = { ...common, id: 'new', title: 'New' }
    expect(saveRecipeListChange(expected, [created])).toBeDefined()
    expect(JSON.parse(memory.get(key)!)).toEqual([created])
  })
})

describe('editor preserves fields it cannot display (#137)', () => {
  afterEach(() => vi.unstubAllGlobals())

  it.each(['A', 'Новое название'])('keeps both nested extensions on save of %s', title => {
    let raw = JSON.stringify([a, b])
    vi.stubGlobal('localStorage', {
      getItem: (name: string) => name === key ? raw : null,
      setItem: (name: string, value: string) => { if (name === key) raw = value },
    })
    const snapshot = loadRecipeListSnapshot()
    const edited = { ...snapshot.recipes[0], grind: { ...snapshot.recipes[0].grind }, title, updatedAt: 4 }
    const saved = saveRecipeListChange(snapshot, [edited, snapshot.recipes[1]])
    expect(saved).toBeDefined()
    expect(JSON.parse(raw)).toEqual([{ ...a, title, updatedAt: 4 }, b])
    expect(saved?.recipes[0].grind).not.toHaveProperty('future')
  })
})


describe('editor failure classification from original bytes', () => {
  const snap = (rows: unknown[]) => ({ raw: JSON.stringify(rows), recipes: [] })
  it('distinguishes unknown nested changes in the same record from another ID', () => {
    const old = snap([a,b])
    const newerA = {...a,grind:{...a.grind,future:{samples:[99]}}}
    expect(recipeSaveFailure(old,snap([newerA,b]),'a',{}).kind).toBe('conflict')
    expect(recipeSaveFailure(old,snap([a,{...b,title:'New B'}]),'a',{}).kind).toBe('other')
  })
  it('never classifies a deleted or malformed baseline as normal retry', () => {
    const old = snap([a,b])
    expect(recipeSaveFailure(old,old,'a',{a:2}).kind).toBe('deleted')
    expect(recipeSaveFailure(old,snap([b]),'a',{}).kind).toBe('deleted')
    const broken = {raw:'{}',recipes:[]}
    expect(recipeSaveFailure(broken,broken,'a',{}).kind).toBe('unreadable')
    expect(recipeSaveFailure(old,old,'a',{}).kind).toBe('storage')
    expect(recipeSaveFailure(old,old,'a',{},999).kind).toBe('conflict')
  })
})
