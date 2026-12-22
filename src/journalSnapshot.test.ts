import { afterEach, describe, expect, it } from 'vitest'
import { freshJournalSnapshot } from './journalSnapshot'
import { applyLocalData } from './sync/applyLocal'
import { emptyData } from './sync/merge'

/* Снимок для обмена и копии обязан читать storage, а не React-проекцию:
   другая вкладка могла сохранить чашку или рецепт после отрисовки экрана. */

class FakeStorage {
  map = new Map<string, string>()
  getItem(key: string) { return this.map.get(key) ?? null }
  setItem(key: string, value: string) { this.map.set(key, value) }
  removeItem(key: string) { this.map.delete(key) }
}

afterEach(() => {
  delete (globalThis as unknown as { localStorage?: Storage }).localStorage
})

const recipe = (id: string, title: string) => ({
  id, title, method: 'v60', doseG: 15, waterG: 250, tempC: 93, steps: [], createdAt: 1, updatedAt: 1,
})
const cup = (id: string, title: string) => ({
  id, title, method: 'v60', doseG: 15, waterG: 250, tempC: 93, steps: [],
  startedAt: 1, durationS: 120, createdAt: 1, updatedAt: 1,
})
const noBeans = () => undefined

function install() {
  const storage = new FakeStorage()
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true })
  expect(applyLocalData({
    ...emptyData(),
    recipes: [recipe('a', 'Первый')],
    logs: [cup('l1', 'Чашка 1')],
    deleted: { old: 5 },
  })).toEqual([])
  return storage
}

describe('freshJournalSnapshot', () => {
  it('reads every exchanged section from storage on each call', () => {
    const storage = install()
    const first = freshJournalSnapshot(noBeans)
    expect(first.recipes.map(r => r.id)).toEqual(['a'])
    expect(first.logs.map(l => l.id)).toEqual(['l1'])
    expect(first.deleted).toEqual({ old: 5 })

    // Другая вкладка сохранила рецепт и чашку: React-состояние этой вкладки их не знает.
    storage.setItem('brewmate.recipes.v1', JSON.stringify([recipe('a', 'Первый'), recipe('b', 'Из вкладки A')]))
    storage.setItem('brewmate.logs.v1', JSON.stringify([cup('l1', 'Чашка 1'), cup('l2', 'Из вкладки A')]))
    storage.setItem('brewmate.deleted.v1', JSON.stringify({ old: 5, newer: 9 }))

    const second = freshJournalSnapshot(noBeans)
    expect(second.recipes.map(r => r.id).sort()).toEqual(['a', 'b'])
    expect(second.logs.map(l => l.id).sort()).toEqual(['l1', 'l2'])
    expect(second.deleted).toEqual({ old: 5, newer: 9 })
  })

  it('refuses to continue when the journal or recipe list cannot be read safely', () => {
    const storage = install()
    storage.setItem('brewmate.logs.v1', '{"broken":true}')
    expect(() => freshJournalSnapshot(noBeans)).toThrow(/журнал/i)
    storage.setItem('brewmate.logs.v1', '[]')
    storage.setItem('brewmate.recipes.v1', 'not json')
    expect(() => freshJournalSnapshot(noBeans)).toThrow(/Не удалось прочитать рецепты/)
    expect(() => freshJournalSnapshot(() => { throw new Error('Сначала сохрани или отмени правку зерна.') }))
      .toThrow(/правку зерна/)
  })
})
