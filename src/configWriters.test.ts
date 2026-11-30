import { afterEach, describe, expect, it } from 'vitest'
import { saveSyncConfig } from './sync/sync'
import { saveAIConfig } from './ai/client'
import { saveSkillLevel } from './companion/level'
import type { SyncConfig } from './sync/sync'
import type { AIConfig } from './ai/client'
import { subscribeStorageError } from './storageError'

const store: Record<string, string> = {}

function fakeStorage(failOn?: string) {
  return {
    setItem(k: string, v: string) {
      if (k === failOn) throw new Error('QuotaExceededError')
      store[k] = v
    },
  } as unknown as Storage
}

afterEach(() => {
  for (const k of Object.keys(store)) delete store[k]
  delete (globalThis as unknown as { localStorage?: Storage }).localStorage
})

describe('конфигурационные writers возвращают результат записи', () => {
  const sync: SyncConfig = { url: 'https://x', anonKey: 'k', code: 'BM-1-2-3' }
  const ai: AIConfig = { provider: 'openai', baseUrl: 'https://api', apiKey: 'sk', model: 'gpt' }

  it('успех: все три записывают значение и не уведомляют подписчика', () => {
    ;(globalThis as unknown as { localStorage: Storage }).localStorage = fakeStorage()
    const events: Array<{ key: string; message: string }> = []
    const unsubscribe = subscribeStorageError(event => events.push(event))

    try {
      expect(saveSyncConfig(sync)).toBe(true)
      expect(saveAIConfig(ai)).toBe(true)
      expect(saveSkillLevel('pro')).toBe(true)

      expect(store['brewmate.sync.v1']).toBe(JSON.stringify(sync))
      expect(store['brewmate.ai.v1']).toBe(JSON.stringify(ai))
      expect(store['brewmate.skillLevel.v1']).toBe('pro')
      expect(events).toEqual([])
    } finally {
      unsubscribe()
    }
  })

  it('сбой saveSyncConfig: false, ключ не записан, подписчик уведомлён', () => {
    ;(globalThis as unknown as { localStorage: Storage }).localStorage = fakeStorage('brewmate.sync.v1')
    const events: Array<{ key: string; message: string }> = []
    const unsubscribe = subscribeStorageError(event => events.push(event))

    try {
      expect(saveSyncConfig(sync)).toBe(false)
      expect(store).not.toHaveProperty('brewmate.sync.v1')
      expect(events).toEqual([{ key: 'brewmate.sync.v1', message: 'QuotaExceededError' }])
    } finally {
      unsubscribe()
    }
  })

  it('сбой saveAIConfig: false, ключ не записан, подписчик уведомлён', () => {
    ;(globalThis as unknown as { localStorage: Storage }).localStorage = fakeStorage('brewmate.ai.v1')
    const events: Array<{ key: string; message: string }> = []
    const unsubscribe = subscribeStorageError(event => events.push(event))

    try {
      expect(saveAIConfig(ai)).toBe(false)
      expect(store).not.toHaveProperty('brewmate.ai.v1')
      expect(events).toEqual([{ key: 'brewmate.ai.v1', message: 'QuotaExceededError' }])
    } finally {
      unsubscribe()
    }
  })

  it('сбой saveSkillLevel: false, ключ не записан, подписчик уведомлён', () => {
    ;(globalThis as unknown as { localStorage: Storage }).localStorage = fakeStorage('brewmate.skillLevel.v1')
    const events: Array<{ key: string; message: string }> = []
    const unsubscribe = subscribeStorageError(event => events.push(event))

    try {
      expect(saveSkillLevel('pro')).toBe(false)
      expect(store).not.toHaveProperty('brewmate.skillLevel.v1')
      expect(events).toEqual([{ key: 'brewmate.skillLevel.v1', message: 'QuotaExceededError' }])
    } finally {
      unsubscribe()
    }
  })
})

