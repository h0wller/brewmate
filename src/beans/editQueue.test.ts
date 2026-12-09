import { describe, expect, it } from 'vitest'
import type { BeanProfile } from '../types'
import type { BeanMutationResult } from '../storage'
import { createBeanEditQueue } from './editQueue'

const bean: BeanProfile = { id: 'one', name: 'Original', createdAt: 100, updatedAt: 110 }
const other: BeanProfile = { id: 'two', name: 'Other', createdAt: 200, updatedAt: 210 }

function setup() {
  let stored = [bean, other]
  let failure: string | null = null
  const locks: Array<() => void> = []
  const commits: Array<{ expected: BeanProfile; desired: BeanProfile }> = []
  const queue = createBeanEditQueue(stored, {
    withLock: operation => new Promise((resolve, reject) => {
      locks.push(() => { try { resolve(operation()) } catch (err) { reject(err) } })
    }),
    commit: (expected, desired): BeanMutationResult => {
      commits.push({ expected, desired })
      if (failure) return { error: failure }
      const current = stored.find(b => b.id === expected.id)
      if (JSON.stringify(current) !== JSON.stringify(expected)) return { error: 'conflict' }
      stored = stored.map(b => b.id === expected.id ? { ...desired, updatedAt: (expected.updatedAt ?? 0) + 1 } : b)
      return { beans: stored }
    },
    onState: () => {},
  })
  const grant = async () => {
    const lock = locks.shift()
    if (!lock) throw new Error('No queued lock')
    lock()
    await Promise.resolve()
    await Promise.resolve()
  }
  return { queue, commits, grant, locks, stored: () => stored,
    fail: (message: string | null) => { failure = message },
    external: (rows: BeanProfile[]) => { stored = rows },
  }
}

describe('Bean edit intent queue', () => {
  it('coalesces rapid input without losing fields or replacing the initial witness', async () => {
    const s = setup()
    const first = s.queue.edit(bean, { ...bean, name: 'A' })
    const visible = s.queue.state().beans[0]
    const second = s.queue.edit(visible, { ...visible, origin: 'Region' })
    expect(s.queue.state()).toMatchObject({ pending: 1, saving: true })
    expect(s.locks).toHaveLength(1)
    await s.grant()
    expect(await Promise.all([first, second])).toEqual([true, true])
    expect(s.commits).toEqual([{ expected: bean, desired: { ...bean, name: 'A', origin: 'Region' } }])
    expect(s.stored()).toEqual([{ ...bean, name: 'A', origin: 'Region', updatedAt: 111 }, other])
    expect(s.queue.state()).toMatchObject({ pending: 0, saving: false })
  })
  it('refuses a stale async whole-object result rather than rebase it', async () => {
    const s = setup()
    const first = s.queue.edit(bean, { ...bean, name: 'Manual' })
    expect(await s.queue.edit(bean, { ...bean, origin: 'Old AI result' })).toBe(false)
    await s.grant()
    expect(await first).toBe(true)
    expect(s.stored()[0]).toMatchObject({ name: 'Manual' })
    expect(s.stored()[0].origin).toBeUndefined()
  })
  it('retains the draft after failed persistence and retries the same intent', async () => {
    const s = setup()
    s.fail('quota')
    const first = s.queue.edit(bean, { ...bean, name: 'Draft' })
    await s.grant()
    expect(await first).toBe(false)
    expect(s.queue.state()).toMatchObject({ pending: 1, saving: false, error: 'quota' })
    expect(s.queue.state().beans[0].name).toBe('Draft')
    expect(s.queue.replace([other])).toBe(false)
    expect(s.stored()[0]).toEqual(bean)
    s.fail(null)
    const retry = s.queue.retry()
    await s.grant()
    await retry
    expect(s.commits[0]).toEqual(s.commits[1])
    expect(s.stored()[0].name).toBe('Draft')
    expect(s.queue.state().pending).toBe(0)
  })
  it('keeps later independent record edits instead of dropping them', async () => {
    const s = setup()
    const first = s.queue.edit(bean, { ...bean, name: 'First' })
    const second = s.queue.edit(other, { ...other, name: 'Second' })
    await s.grant()
    expect(s.queue.state().beans[1].name).toBe('Second')
    await s.grant()
    expect(await Promise.all([first, second])).toEqual([true, true])
    expect(s.stored().map(b => b.name)).toEqual(['First', 'Second'])
  })
  it('does not silently rebase a retry over a newer sibling commit', async () => {
    const s = setup()
    const first = s.queue.edit(bean, { ...bean, name: 'Draft' })
    s.external([{ ...bean, name: 'Sibling', updatedAt: 130 }, other])
    await s.grant()
    expect(await first).toBe(false)
    expect(s.queue.state().beans[0].name).toBe('Draft')
    const retry = s.queue.retry()
    await s.grant()
    await retry
    expect(s.stored()[0].name).toBe('Sibling')
    expect(s.queue.state()).toMatchObject({ pending: 1, error: 'conflict' })
  })
})

describe('explicit draft conflict resolution', () => {
  it('discards only selected draft and refreshes confirmed rows without committing', async () => {
    const s = setup()
    s.fail('conflict')
    const first = s.queue.edit(bean, { ...bean, name: 'Draft one' })
    const second = s.queue.edit(other, { ...other, name: 'Draft two' })
    await s.grant()
    expect(await Promise.all([first, second])).toEqual([false, false])
    const newer = { ...bean, name: 'Sibling', updatedAt: 130 }
    s.external([newer, other])
    const draft = s.queue.drafts()[0].desired
    const resolution = s.queue.discard(draft, s.stored)
    await s.grant()
    expect(await resolution).toBe(true)
    expect(s.queue.state().beans).toEqual([newer, { ...other, name: 'Draft two' }])
    expect(s.queue.state().pending).toBe(1)
    expect(s.commits).toHaveLength(1)
    expect(s.queue.drafts()).toEqual([{ expected: other, desired: { ...other, name: 'Draft two' } }])
  })
  it('retains draft if the strict read fails', async () => {
    const s = setup()
    s.fail('quota')
    const first = s.queue.edit(bean, { ...bean, name: 'Draft' })
    await s.grant()
    expect(await first).toBe(false)
    const draft = s.queue.drafts()[0].desired
    const resolution = s.queue.discard(draft, () => { throw new Error('read failed') })
    await s.grant()
    expect(await resolution).toBe(false)
    expect(s.queue.state()).toMatchObject({ pending: 1, error: 'read failed' })
    expect(s.queue.drafts()[0].desired).toEqual(draft)
  })
  it('does not discard edits made after explicit discard was requested', async () => {
    const s = setup()
    s.fail('conflict')
    const first = s.queue.edit(bean, { ...bean, name: 'Draft' })
    await s.grant()
    expect(await first).toBe(false)
    const draft = s.queue.drafts()[0].desired
    const resolution = s.queue.discard(draft, s.stored)
    expect(await s.queue.edit(draft, { ...draft, notes: 'New note' })).toBe(false)
    await s.grant()
    expect(await resolution).toBe(false)
    expect(s.queue.drafts()[0].desired).toEqual({ ...draft, notes: 'New note' })
    expect(s.queue.state().pending).toBe(1)
    expect(s.commits).toHaveLength(1)
  })
})
