import { describe, expect, it, vi } from 'vitest'
import { createDeferredReloadController } from './deferredReload'
import { getJournalCupActivity, setJournalCupActivity, subscribeJournalCupActivity } from './journalCupActivity'

describe('journal cup update protection', () => {
  it('keeps independent owners active and reports deletion ahead of notes', () => {
    const note = {}, another = {}, deletion = {}
    const changed = vi.fn()
    const unsubscribe = subscribeJournalCupActivity(changed)
    try {
      expect(getJournalCupActivity()).toBeNull()
      setJournalCupActivity(note, 'note')
      setJournalCupActivity(another, 'note')
      expect(getJournalCupActivity()).toBe('note')
      expect(changed).toHaveBeenCalledTimes(1)
      setJournalCupActivity(deletion, 'deletion')
      expect(getJournalCupActivity()).toBe('deletion')
      setJournalCupActivity(note, null)
      expect(getJournalCupActivity()).toBe('deletion')
      expect(changed).toHaveBeenCalledTimes(2)
      setJournalCupActivity(deletion, null)
      expect(getJournalCupActivity()).toBe('note')
      setJournalCupActivity(another, null)
      expect(getJournalCupActivity()).toBeNull()
      expect(changed).toHaveBeenCalledTimes(4)
    } finally {
      unsubscribe()
      for (const owner of [note, another, deletion]) setJournalCupActivity(owner, null)
    }
  })

  it('releases a pending update only after the last guard has cleared', () => {
    const owner = {}
    let measurement = true
    const reload = vi.fn()
    const update = createDeferredReloadController(() => getJournalCupActivity() !== null || measurement, reload)
    try {
      setJournalCupActivity(owner, 'note')
      update.onNeedReload()
      setJournalCupActivity(owner, null)
      update.onActivityChanged()
      expect(update.isPending()).toBe(true)
      expect(reload).not.toHaveBeenCalled()
      measurement = false
      update.onActivityChanged()
      update.onNeedReload()
      expect(update.isPending()).toBe(false)
      expect(reload).toHaveBeenCalledTimes(1)
    } finally { setJournalCupActivity(owner, null) }
  })
})
