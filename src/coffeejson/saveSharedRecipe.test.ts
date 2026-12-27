import { afterEach, expect, it, vi } from 'vitest'
import { saveSharedRecipe } from './saveSharedRecipe'
import type { Recipe } from '../types'

afterEach(() => vi.unstubAllGlobals())

it('does not open a different recipe on duplicate IDs or replace a modified copy', async () => {
  const items = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => items.set(key, value),
    removeItem: (key: string) => items.delete(key),
  })
  const request = async (name: string, _options: LockOptions, callback: LockGrantedCallback<unknown>) =>
    callback({ name, mode: 'exclusive' })
  vi.stubGlobal('navigator', { locks: { request } })
  const plan = { title: 'Киву', method: 'v60', doseG: 15, waterG: 250, tempC: 93, steps: [{ duration: 90, pourTo: 250 }] }
  const key = 'brewmate.recipes.v1'
  const save = () => saveSharedRecipe(plan, new AbortController().signal)
  const first = await save()
  const [copy] = JSON.parse(items.get(key)!) as Recipe[]
  expect(first).toEqual({ id: copy.id, repeated: false })
  expect(await save()).toEqual({ id: copy.id, repeated: true })
  const broken = JSON.stringify([{ ...copy, title: 'Другой' }, copy])
  items.set(key, broken)
  await expect(save()).rejects.toThrow()
  expect(items.get(key)).toBe(broken)
  const edited = { ...copy, grind: { setting: '5,8' } }
  items.set(key, JSON.stringify([edited]))
  const next = await save()
  expect(next.id).not.toBe(first.id)
  expect(JSON.parse(items.get(key)!)[1]).toEqual(edited)
})
