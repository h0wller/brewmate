import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadRecipes, mutateStoredRecipe, readStoredRecipes } from './storage'
import { applyLocalData, mergeLocalBackup, readLocalSyncData } from './sync/applyLocal'
import { emptyData } from './sync/merge'
import type { Recipe } from './types'

const key = 'brewmate.recipes.v1'
const base: Recipe = {
  id: 'opaque-a', title: 'A', method: 'v60', doseG: 15, waterG: 250,
  tempC: 92, steps: [{ duration: 60, pourTo: 250 }],
  createdAt: 1, updatedAt: 10,
  grind: { setting: '24', grinder: { id: 'test-grinder' } }
}
const raw = (future: string) => ({
  ...base, grind: { ...base.grind, future, grinder: { id: 'test-grinder', future: [future] } }
})
function install(row = raw('old')) {
  const store = new Map([[key, JSON.stringify([row])]])
  const writes: string[] = []
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { writes.push(k); store.set(k, v) },
    removeItem: (k: string) => { writes.push(k); store.delete(k) }
  })
  return { store, writes }
}
afterEach(() => vi.unstubAllGlobals())
describe('characterize opaque recipe fields at current #142 kernel (PASS means observed, not fixed)', () => {
  it('same-revision opaque-only change is invisible to edit witness and lost on title edit', () => {
    const {store, writes} = install()
    const expected = loadRecipes()[0]
    store.set(key, JSON.stringify([raw('new')]))
    expect(readStoredRecipes()[0]).toEqual(raw('new'))
    expect(loadRecipes()[0]).toEqual(expected)
    const result = mutateStoredRecipe({kind:'edit', expected, recipe:{...expected,title:'Edited'}})
    expect(result).not.toHaveProperty('error')
    const saved = JSON.parse(store.get(key)!)[0]
    expect(saved.title).toBe('Edited')
    expect(saved.grind.setting).toBe('24')
    expect(saved.grind).not.toHaveProperty('future')
    expect(saved.grind.grinder).not.toHaveProperty('future')
    expect(writes).toEqual([key])
    console.log('QA137_EDIT', JSON.stringify({initial:raw('old'),current:raw('new'),saved}))
  })
  it('favorite control preserves both unknown fields from the current record', () => {
    const {store, writes} = install()
    const expected = loadRecipes()[0]
    store.set(key, JSON.stringify([raw('new')]))
    const result = mutateStoredRecipe({kind:'favorite', expected, favorite:true})
    expect(result).not.toHaveProperty('error')
    const saved = JSON.parse(store.get(key)!)[0]
    expect(saved.grind).toEqual(raw('new').grind)
    expect(saved.favorite).toBe(true)
    expect(writes).toEqual([key])
  })
  it('known-value change at same revision rejects edit without writes', () => {
    const {store,writes} = install()
    const expected = loadRecipes()[0]
    const changed = {...raw('new'),title:'Sibling'}
    store.set(key,JSON.stringify([changed]))
    const before=store.get(key)
    expect(mutateStoredRecipe({kind:'edit',expected,recipe:{...expected,title:'Edited'}})).toHaveProperty('error')
    expect(store.get(key)).toBe(before)
    expect(writes).toEqual([])
  })
  it('unrelated recipe-only merge/apply discards opaque fields of untouched local recipe', () => {
    const {store,writes}=install()
    const before=store.get(key)
    const projected=readLocalSyncData(emptyData()).recipes[0]
    expect(projected.grind).not.toHaveProperty('future')
    expect(store.get(key)).toBe(before)
    expect(writes).toEqual([])
    const incoming={...emptyData(),recipes:[{...base,id:'fresh-b',title:'B',createdAt:2,updatedAt:11}]}
    const merged=mergeLocalBackup(emptyData(),incoming)
    expect(store.get(key)).toBe(before)
    expect(writes).toEqual([])
    expect(applyLocalData(merged)).toEqual([])
    const rows=JSON.parse(store.get(key)!)
    expect(rows).toHaveLength(2)
    const saved=rows.find((r: Recipe)=>r.id===base.id)
    expect(saved.title).toBe(base.title)
    expect(saved.updatedAt).toBe(base.updatedAt)
    expect(saved.grind.setting).toBe('24')
    expect(saved.grind).not.toHaveProperty('future')
    expect(saved.grind.grinder).not.toHaveProperty('future')
    expect(rows.find((r: Recipe)=>r.id==='fresh-b')).toMatchObject({title:'B'})
    expect(writes.filter(x=>x===key)).toHaveLength(1)
    console.log('QA137_MERGE',JSON.stringify({before:JSON.parse(before!),after:rows}))
  })
})
