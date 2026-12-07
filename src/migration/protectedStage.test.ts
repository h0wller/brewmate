import fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'
import { DATA_KEYS, EXTRACTION_RECORDS_KEY } from '../storage'
import {
  PROTECTED_STAGE_KEY, StageLockError, stageLock, stageProtectedCapture,
  type LegacyCapture, type ProtectedStageStore, type StageLock,
} from './protectedStage'

const count = DATA_KEYS.length

function capture(values: readonly (string | null)[]): LegacyCapture {
  return { status: 'captured', entries: DATA_KEYS.map((key, i) => ({ key, raw: values[i] ?? null })) }
}

function memoryStore(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial))
  const state = { quota: false, failRead: false, failWrite: false }
  const store: ProtectedStageStore = {
    getItem(key) {
      if (state.failRead) throw new Error('storage unavailable')
      return values.get(key) ?? null
    },
    setItem(key, value) {
      if (state.quota) {
        const error = new Error('quota')
        error.name = 'QuotaExceededError'
        throw error
      }
      if (state.failWrite) throw new Error('storage unavailable')
      values.set(key, value)
    },
  }
  return { values, state, store }
}

const immediate: StageLock = async operation => operation()

/** Serializes like a Web Lock would, so parallel attempts can be exercised. */
function mutex(): StageLock {
  let tail: Promise<unknown> = Promise.resolve()
  return <T>(operation: () => T): Promise<T> => {
    const run = tail.then(operation)
    tail = run.then(() => undefined, () => undefined)
    return run
  }
}

function storedEntries(store: ProtectedStageStore) {
  const raw = store.getItem(PROTECTED_STAGE_KEY)
  if (raw === null) throw new Error('expected a staged copy')
  return (JSON.parse(raw) as { entries: { key: string; raw: string | null }[] }).entries
}

describe('protected migration stage', () => {
  it('copies the allowlisted capture verbatim, keeping missing vs literal null and unknown metadata, without touching the source', async () => {
    const source = new Map([
      ['brewmate.logs.v1', ' [ { "id": "cup", "provenance": { "version": 999, "opaque": [1,2] } } ] '],
      [EXTRACTION_RECORDS_KEY, '{"version":1,"records":[],"staged":[{"record":{"id":"m"},"anchor":null}]}'],
      ['brewmate.grinder.v1', 'null'],
      ['brewmate.ai.v1', 'synthetic secret'],
    ])
    const values = DATA_KEYS.map(key => source.get(key) ?? null)
    const input = capture(values)
    const snapshot = JSON.stringify(input)
    const { store } = memoryStore()

    expect(await stageProtectedCapture(input, store, immediate, { now: () => 7 })).toEqual({ status: 'staged' })
    expect(JSON.stringify(input)).toBe(snapshot)
    expect(storedEntries(store)).toEqual(DATA_KEYS.map((key, i) => ({ key, raw: values[i] })))
    expect(values).toContain('null')
    expect(values).toContain(null)
  })

  it('verifies an identical repeat without rewriting the stored copy', async () => {
    const { store, values } = memoryStore()
    const input = capture(DATA_KEYS.map((_, i) => i === 0 ? '[]' : null))

    expect(await stageProtectedCapture(input, store, immediate, { now: () => 1 })).toEqual({ status: 'staged' })
    const first = values.get(PROTECTED_STAGE_KEY)
    expect(await stageProtectedCapture(input, store, immediate, { now: () => 2 })).toEqual({ status: 'verified_repeat' })
    expect(values.get(PROTECTED_STAGE_KEY)).toBe(first)
  })

  it('never overwrites a divergent stage, including two parallel attempts', async () => {
    const { store, values } = memoryStore()
    const a = capture(DATA_KEYS.map(() => null))
    const b = capture(DATA_KEYS.map((_, i) => i === 0 ? '[]' : null))
    const lock = mutex()

    const results = await Promise.all([
      stageProtectedCapture(a, store, lock, { now: () => 1 }),
      stageProtectedCapture(b, store, lock, { now: () => 2 }),
    ])
    expect(results).toEqual([{ status: 'staged' }, { status: 'divergent' }])
    const after = values.get(PROTECTED_STAGE_KEY)
    expect(await stageProtectedCapture(b, store, lock, { now: () => 3 })).toEqual({ status: 'divergent' })
    expect(values.get(PROTECTED_STAGE_KEY)).toBe(after)
  })
})

describe('protected stage failure and restart boundaries', () => {
  it('refuses to overwrite a damaged stage and keeps the bytes for recovery', async () => {
    const broken = '{not json'
    const { store, values } = memoryStore({ [PROTECTED_STAGE_KEY]: broken })
    expect(await stageProtectedCapture(capture(DATA_KEYS.map(() => null)), store, immediate)).toEqual({ status: 'corrupt' })
    expect(values.get(PROTECTED_STAGE_KEY)).toBe(broken)

    const { store: valid, values: validValues } = memoryStore()
    const input = capture(DATA_KEYS.map((_, i) => i === 0 ? '"kept"' : null))
    await stageProtectedCapture(input, valid, immediate, { now: () => 1 })
    const tampered = JSON.parse(validValues.get(PROTECTED_STAGE_KEY) as string)
    tampered.entries[0].raw = '"tampered"'
    validValues.set(PROTECTED_STAGE_KEY, JSON.stringify(tampered))
    const before = validValues.get(PROTECTED_STAGE_KEY)
    expect(await stageProtectedCapture(input, valid, immediate, { now: () => 2 })).toEqual({ status: 'corrupt' })
    expect(validValues.get(PROTECTED_STAGE_KEY)).toBe(before)
  })

  it('reports quota and read failures without leaving a partial stage', async () => {
    const { store, state, values } = memoryStore()
    state.quota = true
    expect(await stageProtectedCapture(capture(DATA_KEYS.map(() => null)), store, immediate)).toEqual({ status: 'quota' })
    expect(values.has(PROTECTED_STAGE_KEY)).toBe(false)

    state.quota = false
    state.failRead = true
    expect(await stageProtectedCapture(capture(DATA_KEYS.map(() => null)), store, immediate)).toEqual({ status: 'read_failed' })
    expect(values.has(PROTECTED_STAGE_KEY)).toBe(false)
  })

  it('reads entry.raw exactly once, so a hostile getter cannot differ between check and copy', async () => {
    const base = capture(DATA_KEYS.map(() => null))
    let reads = 0
    const entries = base.entries.map((entry, i) => i === 0
      ? Object.defineProperty({ key: entry.key }, 'raw', {
          enumerable: true,
          get() {
            reads += 1
            if (reads > 1) throw new Error('raw read twice')
            return '[]'
          },
        })
      : entry) as unknown as LegacyCapture['entries']
    const { store } = memoryStore()

    expect(await stageProtectedCapture({ status: 'captured', entries }, store, immediate)).toEqual({ status: 'staged' })
    expect(reads).toBe(1)
    expect(storedEntries(store)[0]).toEqual({ key: DATA_KEYS[0], raw: '[]' })
  })

  it('reports read_failed when the read-back itself throws after a successful setItem', async () => {
    let reads = 0
    const store: ProtectedStageStore = {
      getItem() {
        reads += 1
        if (reads === 1) return null
        throw new Error('storage unavailable')
      },
      setItem() { /* accepted */ },
    }
    expect(await stageProtectedCapture(capture(DATA_KEYS.map(() => null)), store, immediate)).toEqual({ status: 'read_failed' })
    expect(reads).toBe(2)
  })

  it('reports busy when the lock request never settles before the timeout', async () => {
    vi.useFakeTimers()
    try {
      const request = (_name: string, options: LockOptions, _callback: (lock: Lock | null) => unknown) =>
        new Promise<never>((_resolve, reject) => {
          options.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
        })
      const locked = stageLock({ request } as unknown as Pick<LockManager, 'request'>, 5)(() => 'unreachable')
      const assertion = expect(locked).rejects.toMatchObject({ reason: 'busy' })
      await vi.advanceTimersByTimeAsync(5)
      await assertion
    } finally {
      vi.useRealTimers()
    }
  })

  it('fails closed when the value read back after setItem differs', async () => {
    let writes = 0
    const store: ProtectedStageStore = {
      getItem: () => (writes ? 'forged' : null),
      setItem: () => { writes += 1 },
    }
    expect(await stageProtectedCapture(capture(DATA_KEYS.map(() => null)), store, immediate)).toEqual({ status: 'write_failed' })
  })

  it('classifies a non-quota setItem error as write_failed', async () => {
    const { store, state, values } = memoryStore()
    state.failWrite = true
    expect(await stageProtectedCapture(capture(DATA_KEYS.map(() => null)), store, immediate)).toEqual({ status: 'write_failed' })
    expect(values.has(PROTECTED_STAGE_KEY)).toBe(false)
  })

  it('touches only the reserved protected key', async () => {
    const { store } = memoryStore()
    const touched: string[] = []
    const spy: ProtectedStageStore = {
      getItem(key) { touched.push(key); return store.getItem(key) },
      setItem(key, value) { touched.push(key); store.setItem(key, value) },
    }
    expect(await stageProtectedCapture(capture(DATA_KEYS.map(() => null)), spy, immediate)).toEqual({ status: 'staged' })
    expect(touched.length).toBeGreaterThan(0)
    expect(touched.every(key => key === PROTECTED_STAGE_KEY)).toBe(true)
  })

  it('refuses when the lock is unavailable or busy, writing nothing', async () => {
    const denied: StageLock = async () => { throw new StageLockError('busy') }
    const { store, values } = memoryStore()
    expect(await stageProtectedCapture(capture(DATA_KEYS.map(() => null)), store, denied)).toEqual({ status: 'refused', reason: 'busy' })
    expect(values.has(PROTECTED_STAGE_KEY)).toBe(false)

    const aborted: StageLock = async () => { throw new StageLockError('aborted') }
    expect(await stageProtectedCapture(capture(DATA_KEYS.map(() => null)), store, aborted)).toEqual({ status: 'refused', reason: 'aborted' })
    expect(values.has(PROTECTED_STAGE_KEY)).toBe(false)
  })

  it('rejects a foreign or malformed capture before writing, without echoing values', async () => {
    const { store, values } = memoryStore()
    const base = capture(DATA_KEYS.map(() => null))
    const extra = { status: 'captured', entries: [...base.entries, { key: 'brewmate.sync.v1', raw: 'secret' }] } as unknown as LegacyCapture
    const reordered = { status: 'captured', entries: [...base.entries].reverse() } as LegacyCapture
    const blocked = { status: 'blocked', reason: 'active_session' } as unknown as LegacyCapture
    const wrongRaw = { status: 'captured', entries: base.entries.map((entry, i) => i === 0 ? { ...entry, raw: 5 } : entry) } as unknown as LegacyCapture

    for (const input of [extra, reordered, blocked, wrongRaw]) {
      expect(await stageProtectedCapture(input, store, immediate)).toEqual({ status: 'invalid_capture' })
    }
    expect(values.has(PROTECTED_STAGE_KEY)).toBe(false)
  })

  it('classifies a completed stage after a restart instead of rewriting it', async () => {
    const { store, values } = memoryStore()
    const input = capture(DATA_KEYS.map((_, i) => i === 0 ? '[]' : null))
    await stageProtectedCapture(input, store, immediate, { now: () => 1 })
    const bytes = values.get(PROTECTED_STAGE_KEY)
    const restarted: ProtectedStageStore = { getItem: store.getItem, setItem: store.setItem }

    expect(await stageProtectedCapture(input, restarted, immediate, { now: () => 2 })).toEqual({ status: 'verified_repeat' })
    expect(values.get(PROTECTED_STAGE_KEY)).toBe(bytes)
    expect(await stageProtectedCapture(capture(DATA_KEYS.map(() => 'other')), restarted, immediate, { now: () => 3 })).toEqual({ status: 'divergent' })
    values.set(PROTECTED_STAGE_KEY, (bytes as string).slice(0, -2))
    expect(await stageProtectedCapture(input, restarted, immediate, { now: () => 4 })).toEqual({ status: 'corrupt' })
  })

  it('maps lock availability through the shared bounded pattern', async () => {
    await expect(stageLock(undefined)(() => 1)).rejects.toMatchObject({ reason: 'unsupported' })
    const busy = { request: async (_name: string, _options: unknown, callback: (lock: null) => unknown) => callback(null) }
    await expect(stageLock(busy as unknown as Pick<LockManager, 'request'>)(() => 1)).rejects.toMatchObject({ reason: 'busy' })
    const grant = { request: async (_name: string, _options: unknown, callback: (lock: object) => unknown) => callback({ name: 'stage' }) }
    await expect(stageLock(grant as unknown as Pick<LockManager, 'request'>)(() => 42)).resolves.toBe(42)
  })
})

describe('protected stage properties', () => {
  const rawValue = fc.option(fc.string({ maxLength: 40 }), { nil: null })
  const valuesArb = fc.array(rawValue, { minLength: count, maxLength: count })

  it('preserves arbitrary raw values and never rewrites an existing stage', async () => {
    await fc.assert(fc.asyncProperty(valuesArb, valuesArb, async (first, second) => {
      const { store, values } = memoryStore()
      expect(await stageProtectedCapture(capture(first), store, immediate, { now: () => 1 })).toEqual({ status: 'staged' })
      const bytes = values.get(PROTECTED_STAGE_KEY)
      expect(storedEntries(store)).toEqual(DATA_KEYS.map((key, i) => ({ key, raw: first[i] })))

      const next = await stageProtectedCapture(capture(second), store, immediate, { now: () => 2 })
      const same = first.every((value, i) => value === second[i])
      expect(next).toEqual({ status: same ? 'verified_repeat' : 'divergent' })
      expect(values.get(PROTECTED_STAGE_KEY)).toBe(bytes)
    }), { numRuns: 100 })
  })
})
