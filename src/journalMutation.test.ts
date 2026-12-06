import { afterEach, describe, expect, it, vi } from 'vitest'
import { assertJournalMutationHeld, JOURNAL_MUTATION_LOCK, withJournalMutation, withJournalRead } from './journalMutation'

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

describe('browser journal mutation gate', () => {
  it('refuses writes without the manager, but permits read-only recovery', async () => {
    vi.stubGlobal('navigator', {})
    const operation = vi.fn(() => 'raw recovery')
    await expect(withJournalMutation(operation)).rejects.toThrow(/Браузер/)
    expect(operation).not.toHaveBeenCalled()
    await expect(withJournalRead(operation)).resolves.toBe('raw recovery')
  })
  it('uses the single exclusive name and permits browser persistence only inside the callback', async () => {
    vi.stubGlobal('window', {})
    const request = vi.fn(async (name: string, _options: LockOptions, callback: LockGrantedCallback<unknown>) =>
      callback({ name, mode: 'exclusive' }))
    vi.stubGlobal('navigator', { locks: { request } })
    expect(() => assertJournalMutationHeld()).toThrow(/блокировка/)
    await expect(withJournalMutation(() => { assertJournalMutationHeld(); return 42 })).resolves.toBe(42)
    expect(request).toHaveBeenCalledWith(JOURNAL_MUTATION_LOCK, expect.objectContaining({ mode: 'exclusive' }), expect.any(Function))
    expect(() => assertJournalMutationHeld()).toThrow(/блокировка/)
    await expect(withJournalMutation(() => { throw new Error('write failed') })).rejects.toThrow('write failed')
    expect(() => assertJournalMutationHeld()).toThrow(/блокировка/)
  })
  it('cancels a queued external intent and permits a later request', async () => {
    const request = vi.fn()
      .mockImplementationOnce((_name: string, options: LockOptions) =>
        new Promise((_resolve, reject) => options.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })))
      .mockImplementationOnce(async (name: string, _options: LockOptions, callback: LockGrantedCallback<unknown>) =>
        callback({ name, mode: 'exclusive' }))
    vi.stubGlobal('navigator', { locks: { request } })
    const controller = new AbortController()
    const operation = vi.fn()
    const pending = expect(withJournalMutation(operation, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    controller.abort()
    await pending
    expect(operation).not.toHaveBeenCalled()
    await expect(withJournalMutation(() => 42)).resolves.toBe(42)
  })
  it('does not reclassify a synchronous committed operation as cancelled', async () => {
    const controller = new AbortController()
    vi.stubGlobal('navigator', { locks: { request: async (name: string, _options: LockOptions, callback: LockGrantedCallback<unknown>) =>
      callback({ name, mode: 'exclusive' }) } })
    await expect(withJournalMutation(() => { controller.abort(); return 'committed' }, controller.signal)).resolves.toBe('committed')
  })
  it('aborts a blocked request rather than executing an unlocked write', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('navigator', { locks: { request: (_name: string, options: LockOptions) =>
      new Promise((_resolve, reject) => options.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })) } })
    const operation = vi.fn()
    const failure = expect(withJournalMutation(operation)).rejects.toThrow(/занят другой вкладкой/)
    await vi.advanceTimersByTimeAsync(10000)
    await failure
    expect(operation).not.toHaveBeenCalled()
  })
})
