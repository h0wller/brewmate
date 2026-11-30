import { describe, expect, it, vi } from 'vitest'
import { createDeferredReloadController } from './deferredReload'

describe('createDeferredReloadController', () => {
  it('reloads immediately when no brew timer is active', () => {
    const reload = vi.fn()
    const controller = createDeferredReloadController(() => false, reload)

    controller.onNeedReload()

    expect(reload).toHaveBeenCalledTimes(1)
    expect(controller.isPending()).toBe(false)
  })

  it('defers reload until an active brew timer has ended', () => {
    const reload = vi.fn()
    let timerActive = true
    const controller = createDeferredReloadController(() => timerActive, reload)

    controller.onNeedReload()
    expect(controller.isPending()).toBe(true)
    expect(reload).not.toHaveBeenCalled()

    timerActive = false
    controller.onTimerActivityChanged()

    expect(controller.isPending()).toBe(false)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('does not reload while one of several timer instances remains active', () => {
    const reload = vi.fn()
    let activeTimers = 2
    const controller = createDeferredReloadController(() => activeTimers > 0, reload)

    controller.onNeedReload()
    activeTimers -= 1
    controller.onTimerActivityChanged()
    expect(reload).not.toHaveBeenCalled()

    activeTimers -= 1
    controller.onTimerActivityChanged()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('notifies subscribers when the deferred reload becomes pending and then clears', () => {
    const reload = vi.fn()
    let timerActive = true
    const controller = createDeferredReloadController(() => timerActive, reload)
    const listener = vi.fn()
    const unsubscribe = controller.subscribe(listener)

    controller.onNeedReload()
    expect(listener).toHaveBeenCalledTimes(1)

    timerActive = false
    controller.onTimerActivityChanged()
    expect(listener).toHaveBeenCalledTimes(2)
    unsubscribe()
  })

  it('reloads at most once if the controlling event is reported more than once', () => {
    const reload = vi.fn()
    let timerActive = true
    const controller = createDeferredReloadController(() => timerActive, reload)

    controller.onNeedReload()
    controller.onNeedReload()
    timerActive = false
    controller.onTimerActivityChanged()
    controller.onNeedReload()
    controller.onTimerActivityChanged()

    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('keeps a pending reload deferred if the timer becomes active before release is processed', () => {
    const reload = vi.fn()
    let timerActive = true
    const controller = createDeferredReloadController(() => timerActive, reload)

    controller.onNeedReload()
    timerActive = false
    timerActive = true
    controller.onTimerActivityChanged()

    expect(controller.isPending()).toBe(true)
    expect(reload).not.toHaveBeenCalled()
  })
})
