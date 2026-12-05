import { describe, expect, it, vi } from 'vitest'
import { activeBrewSessionLockName, holdBrewSessionLock } from './activeSessionLock'

function fakeLockEnvironment() {
  const held = new Set<string>()
  const createManager = () => ({
    request: vi.fn(async (
      name: string,
      options: { mode: 'exclusive'; ifAvailable: true },
      callback: (lock: { name: string; mode: 'exclusive' } | null) => Promise<void>,
    ) => {
      if (options.mode !== 'exclusive' || options.ifAvailable !== true) {
        throw new Error('unexpected lock options')
      }
      if (held.has(name)) {
        await Promise.resolve()
        return callback(null)
      }
      // Web Locks grants the lock before invoking the callback.
      held.add(name)
      try {
        await Promise.resolve()
        await callback({ name, mode: 'exclusive' })
      } finally {
        held.delete(name)
      }
    }),
  })
  return { createManager, held }
}

const flush = () => new Promise<void>(resolve => setTimeout(resolve, 0))

describe('active brew session lock', () => {
  it('uses a stable recipe-scoped lock name', () => {
    expect(activeBrewSessionLockName('ethiopia/washed')).toBe('brewmate:active-brew:ethiopia%2Fwashed')
  })

  it('lets only one tab own the same recipe session until it releases the lock', async () => {
    const { createManager, held } = fakeLockEnvironment()
    const tabA = createManager()
    const tabB = createManager()
    const firstStates: string[] = []
    const secondStates: string[] = []

    const releaseFirst = holdBrewSessionLock(
      tabA as unknown as LockManager,
      'recipe-1',
      state => firstStates.push(state),
      () => firstStates.push('error'),
    )
    await flush()
    expect(firstStates).toEqual(['acquired'])
    expect(held.has(activeBrewSessionLockName('recipe-1'))).toBe(true)

    const releaseSecond = holdBrewSessionLock(
      tabB as unknown as LockManager,
      'recipe-1',
      state => secondStates.push(state),
      () => secondStates.push('error'),
    )
    await flush()
    expect(secondStates).toEqual(['busy'])

    releaseFirst()
    await flush()
    expect(held.has(activeBrewSessionLockName('recipe-1'))).toBe(false)

    const thirdStates: string[] = []
    const releaseThird = holdBrewSessionLock(
      tabB as unknown as LockManager,
      'recipe-1',
      state => thirdStates.push(state),
      () => thirdStates.push('error'),
    )
    await flush()
    expect(thirdStates).toEqual(['acquired'])

    releaseSecond()
    releaseThird()
  })

  it('allows different recipes to be active in different tabs', async () => {
    const { createManager, held } = fakeLockEnvironment()
    const manager = createManager()
    const first: string[] = []
    const second: string[] = []
    const releaseFirst = holdBrewSessionLock(manager as unknown as LockManager, 'recipe-1', s => first.push(s), vi.fn())
    const releaseSecond = holdBrewSessionLock(manager as unknown as LockManager, 'recipe-2', s => second.push(s), vi.fn())
    await flush()

    expect(first).toEqual(['acquired'])
    expect(second).toEqual(['acquired'])
    expect(held.size).toBe(2)

    releaseFirst()
    releaseSecond()
    await flush()
  })

  it('serializes same-tab requests instead of reporting a false busy', async () => {
    const { createManager } = fakeLockEnvironment()
    const manager = createManager()
    const first: string[] = []
    const second: string[] = []
    const releaseFirst = holdBrewSessionLock(manager as unknown as LockManager, 'recipe-1', s => first.push(s), vi.fn())
    await flush()
    expect(first).toEqual(['acquired'])

    const releaseSecond = holdBrewSessionLock(manager as unknown as LockManager, 'recipe-1', s => second.push(s), vi.fn())
    await flush()
    expect(second).toEqual([])

    releaseFirst()
    await flush()
    expect(second).toEqual(['acquired'])
    releaseSecond()
  })

  it('lets a remounted effect acquire after its cancelled request (StrictMode)', async () => {
    const { createManager } = fakeLockEnvironment()
    const manager = createManager()
    const first: string[] = []
    const second: string[] = []

    // StrictMode: setup, cleanup and setup again before the queued request runs.
    const releaseFirst = holdBrewSessionLock(manager as unknown as LockManager, 'recipe-1', s => first.push(s), vi.fn())
    releaseFirst()
    const releaseSecond = holdBrewSessionLock(manager as unknown as LockManager, 'recipe-1', s => second.push(s), vi.fn())
    await flush()

    expect(first).toEqual([])
    expect(second).toEqual(['acquired'])
    releaseSecond()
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
    await flush()

    expect(states).toEqual([])
    expect(errors).toEqual([error])
  })
})
