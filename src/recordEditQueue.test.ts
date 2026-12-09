import { describe, expect, it } from 'vitest'
import type { CuppingSession } from './types'
import { createRecordEditQueue } from './recordEditQueue'
import { stableJson } from './sync/merge'

const session: CuppingSession = {
  id: 'cup', title: 'Cup', form: 'sca', createdAt: 100, updatedAt: 110,
  lots: [{ id: 'lot', name: 'Lot', assessmentVersion: 2, quality: { flavor: 7, aroma: null },
    cups: { sweetness: [null, null, null, null, null], uniformity: [null, null, null, null, null], clean: [null, null, null, null, null] },
    defects: [], defectsReviewed: false }],
}
const other = { ...session, id: 'other', title: 'Other' }
function setup() {
  let stored = [session, other]
  let commits = 0
  const locks: Array<() => void> = []
  const queue = createRecordEditQueue(stored, {
    label: 'каппинг',
    withLock: operation => new Promise((resolve, reject) => {
      locks.push(() => { try { resolve(operation()) } catch (error) { reject(error) } })
    }),
    commit: (expected, desired) => {
      commits++
      const current = stored.find(row => row.id === expected.id)
      if (stableJson(current) !== stableJson(expected)) return { error: 'conflict' }
      stored = stored.map(row => row.id === expected.id ? { ...desired, updatedAt: (expected.updatedAt ?? 0) + 1 } : row)
      return { records: stored }
    },
    onState: () => {},
  })
  const grant = async () => {
    const next = locks.shift()
    if (!next) throw new Error('No pending lock')
    next()
    await Promise.resolve()
    await Promise.resolve()
  }
  return { queue, grant, stored: () => stored, external: (rows: CuppingSession[]) => { stored = rows }, commits: () => commits }
}
describe('shared record edit queue with nested cupping data', () => {
  it('coalesces two sensory edits without filling null or overwriting the other session', async () => {
    const s = setup()
    const first = s.queue.edit(session, { ...session, lots: [{ ...session.lots[0], quality: { flavor: 7.25, aroma: null } }] })
    const visible = s.queue.state().records[0]
    const second = s.queue.edit(visible, { ...visible, lots: [{ ...visible.lots[0], notes: 'Sweet' }] })
    await s.grant()
    expect(await Promise.all([first, second])).toEqual([true, true])
    expect(s.stored()[0].lots[0]).toMatchObject({ quality: { flavor: 7.25, aroma: null }, notes: 'Sweet', defectsReviewed: false })
    expect(s.stored()[1]).toEqual(other)
    expect(s.commits()).toBe(1)
  })
  it('preserves a conflicting sensory draft and supports explicit discard without any write', async () => {
    const s = setup()
    const desired = { ...session, lots: [{ ...session.lots[0], notes: 'Draft' }] }
    const saving = s.queue.edit(session, desired)
    const newer = { ...session, updatedAt: 130, lots: [{ ...session.lots[0], notes: 'Sibling' }] }
    s.external([newer, other])
    await s.grant()
    expect(await saving).toBe(false)
    expect(s.queue.drafts()).toEqual([{ expected: session, desired }])
    const discard = s.queue.discard(desired, s.stored)
    await s.grant()
    expect(await discard).toBe(true)
    expect(s.queue.state()).toMatchObject({ records: [newer, other], pending: 0, saving: false })
    expect(s.commits()).toBe(1)
  })
})
