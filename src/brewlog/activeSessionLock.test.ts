import { describe, expect, it, vi } from 'vitest'
import { activeBrewSessionLockName, holdBrewSessionLock } from './activeSessionLock'

function fakeLockManager() {
  const held = new Set<string>()
  const manager = {
    request: vi.fn(async (
      name: string,
      _options: { mode: 'exclusive'; ifAvailable: true },
      callback: (lock: { name: string; mode: 'exclusive' } | null) => Promise<void>,
    ) => {
      if (held.has(name)) return callback(null)
      held.add(name)
      try {
        await callback({ name, mode: 'exclusive' })
      } finally {
        held.delete(name)
      }
    }),
  }
  return { manager, held }
}

describe('active brew session lock', () => {
  it('uses a stable recipe-scoped lock name', () => {
    expect(activeBrewSessionLockName('ethiopia/washed')).toBe('brewmate:active-brew:ethiopia%2Fwashed')
  })

  it('lets only one tab own the same recipe session until it releases the lock', async () => {
    const { manager, held } = fakeLockManager()
    const firstStates: string[] = []
    const secondStates: string[] = []

    const releaseFirst = holdBrewSessionLock(
      manager as unknown as LockManager,
      'recipe-1',
      state => firstStates.push(state),
      () => firstStates.push('error'),
    )
    expect(firstStates).toEqual(['acquired'])
    expect(held.has(activeBrewSessionLockName('recipe-1'))).toBe(true)

    const releaseSecond = holdBrewSessionLock(
      manager as unknown as LockManager,
      'recipe-1',
      state => secondStates.push(state),
      () => secondStates.push('error'),
    )
    await Promise.resolve()
    expect(secondStates).toEqual(['busy'])

    releaseFirst()
    await Promise.resolve()
    await Promise.resolve()
    expect(held.has(activeBrewSessionLockName('recipe-1'))).toBe(false)

    const thirdStates: string[] = []
    const releaseThird = holdBrewSessionLock(
      manager as unknown as LockManager,
      'recipe-1',
      state => thirdStates.push(state),
      () => thirdStates.push('error'),
    )
    expect(thirdStates).toEqual(['acquired'])

    releaseSecond()
    releaseThird()
  })

  it('allows different recipes to be active in different tabs', async () => {
    const { manager, held } = fakeLockManager()
    const first: string[] = []
    const second: string[] = []
    const releaseFirst = holdBrewSessionLock(manager as unknown as LockManager, 'recipe-1', s => first.push(s), vi.fn())
    const releaseSecond = holdBrewSessionLock(manager as unknown as LockManager, 'recipe-2', s => second.push(s), vi.fn())

    expect(first).toEqual(['acquired'])
    expect(second).toEqual(['acquired'])
    expect(held.size).toBe(2)

    releaseFirst()
    releaseSecond()
    await Promise.resolve()
  })

  it('reports lock-manager failures without keeping the tab blocked forever', async () => {
    const error = new Error('lock manager unavailable')
    const manager = { request: vi.fn(async () => { throw error }) }
    const states: string[] = []
    const errors: unknown[] = []

    holdBrewSessionLock(
      manager as unknown as LockManager,
      'recipe-1',
      state => states.push(state),
      value => errors.push(value),
    )
    await Promise.resolve()
    await Promise.resolve()

    expect(states).toEqual([])
    expect(errors).toEqual([error])
  })
})
