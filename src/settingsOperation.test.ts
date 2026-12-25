import { describe, expect, it, vi } from 'vitest'
import { createSettingsOperationOwner } from './settingsOperation'
import { createDeferredReloadController } from './pwa/deferredReload'

describe('same-document settings operation', () => {
  it('admits only one operation across all kinds, reports actual result, ignores stale tokens', () => {
    const owner = createSettingsOperationOwner()
    const listener = vi.fn()
    const unsubscribe = owner.subscribe(listener)
    const first = owner.begin('import', 'pending')!
    expect(owner.isBusy()).toBe(true)
    expect(owner.begin('sync', 'duplicate')).toBeNull()
    first.message('partial result')
    first.allowMemoryCopy()
    first.finish()
    expect(owner.getSnapshot().result?.message).toBe('partial result')
    expect(owner.getSnapshot().messages.backup).toBe('partial result')
    const second = owner.begin('sync', 'new')!
    first.message('stale')
    first.finish()
    expect(owner.getSnapshot().active?.id).toBe(second.id)
    expect(owner.getSnapshot().messages.backup).toBe('partial result')
    second.message('failure')
    second.finish()
    owner.acknowledge(first.id)
    expect(owner.getSnapshot().result?.acknowledged).toBe(false)
    owner.acknowledge(second.id)
    expect(owner.getSnapshot().result?.acknowledged).toBe(true)
    expect(owner.getSnapshot().memoryCopyAvailable).toBe(true)
    expect(listener).toHaveBeenCalled()
    unsubscribe()
  })
  it('holds an overlapping reload through settlement until explicit current acknowledgment', () => {
    const owner = createSettingsOperationOwner()
    const reload = vi.fn()
    const controller = createDeferredReloadController(owner.blocksReload, reload)
    const first = owner.begin('sync', 'pending')!
    owner.onReloadRequested()
    controller.onNeedReload()
    expect(controller.isPending()).toBe(true)
    first.message('server finished but local application refused')
    first.finish()
    controller.onActivityChanged()
    expect(reload).not.toHaveBeenCalled()
    // An explicit retry may replace the visible result, never unlock its update.
    const retry = owner.begin('sync', 'retry')!
    owner.acknowledge(first.id)
    retry.message('retry failed')
    retry.finish()
    controller.onActivityChanged()
    expect(reload).not.toHaveBeenCalled()
    owner.acknowledge(retry.id)
    controller.onActivityChanged()
    expect(reload).toHaveBeenCalledTimes(1)
    expect(owner.blocksReload()).toBe(false)
  })
  it('does not hold a later update for an ordinary already-settled result', () => {
    const owner = createSettingsOperationOwner()
    const task = owner.begin('export', 'pending')!
    task.message('downloaded')
    task.finish()
    owner.onReloadRequested()
    const reload = vi.fn()
    const controller = createDeferredReloadController(owner.blocksReload, () => { owner.onReloadCommitted(); reload() })
    controller.onNeedReload()
    expect(reload).toHaveBeenCalledTimes(1)
    expect(owner.getSnapshot().result?.message).toBe('downloaded')
    const later = owner.begin('import', 'later')!
    later.message('later done')
    later.finish()
    expect(owner.blocksReload()).toBe(false)
  })
  it('protects operations started after a reload request deferred by another activity', () => {
    const owner = createSettingsOperationOwner()
    let otherBusy = true
    const reload = vi.fn()
    const controller = createDeferredReloadController(() => otherBusy || owner.blocksReload(), () => {
      owner.onReloadCommitted()
      reload()
    })
    owner.onReloadRequested()
    controller.onNeedReload()
    expect(controller.isPending()).toBe(true)
    const first = owner.begin('import', 'reading file')!
    first.message('imported')
    first.finish()
    controller.onActivityChanged()
    expect(reload).not.toHaveBeenCalled()
    owner.acknowledge(first.id)
    controller.onActivityChanged()
    expect(reload).not.toHaveBeenCalled()
    // A different operation after acknowledgment is still overlapping the
    // deferred request until all other activities are finished.
    const second = owner.begin('sync', 'syncing')!
    otherBusy = false
    controller.onActivityChanged()
    expect(reload).not.toHaveBeenCalled()
    second.message('sync refused')
    second.finish()
    controller.onActivityChanged()
    expect(reload).not.toHaveBeenCalled()
    owner.acknowledge(second.id)
    controller.onActivityChanged()
    expect(reload).toHaveBeenCalledTimes(1)
    expect(owner.blocksReload()).toBe(false)
  })
})
