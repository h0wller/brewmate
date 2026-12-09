import type { BeanProfile } from '../src/types'
import { createBeanEditQueue } from '../src/beans/editQueue'
import { readStoredBeans, readStoredDeleted, mutateStoredBean, deleteStoredBean } from '../src/storage'
import { withJournalMutation, JOURNAL_MUTATION_LOCK } from '../src/journalMutation'
const KEY = 'brewmate.beans.v1'
const MARKER = 'brewmate.deleted.v1'
let queue: ReturnType<typeof createBeanEditQueue>
let release: (() => void) | undefined
const qa = {
  seed(rows: BeanProfile[]) { localStorage.setItem(KEY, JSON.stringify(rows)); localStorage.setItem(MARKER, '{}') },
  start() { queue = createBeanEditQueue(readStoredBeans(), {
    withLock: withJournalMutation,
    commit: (expected, bean) => mutateStoredBean({ kind: 'edit', expected, bean }),
    onState: () => {},
  }) },
  state: () => queue.state(),
  read: () => readStoredBeans(),
  markers: () => readStoredDeleted(),
  raw: () => [localStorage.getItem(KEY), localStorage.getItem(MARKER)],
  edit: (expected: BeanProfile, desired: BeanProfile) => queue.edit(expected, desired),
  retry: () => queue.retry(),
  replace: (rows: BeanProfile[]) => queue.replace(rows),
  unheld: (expected: BeanProfile) => [
    mutateStoredBean({ kind: 'edit', expected, bean: { ...expected, name: 'unheld' } }),
    deleteStoredBean(expected, 120),
  ],
  remove: (expected: BeanProfile) => withJournalMutation(() => deleteStoredBean(expected, Date.now())),
  lockName: JOURNAL_MUTATION_LOCK,
  query: () => navigator.locks.query(),
  hold() { void navigator.locks.request(JOURNAL_MUTATION_LOCK, () => new Promise<void>(resolve => { release = resolve })) },
  release() { release?.(); release = undefined },
}
Object.assign(window, { qa })
