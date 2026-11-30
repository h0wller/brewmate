import { describe, expect, it, vi } from 'vitest'
import {
  isBrewTimerActive,
  protectsBrewTimerSession,
  setBrewTimerActivity,
  subscribeBrewTimerActivity,
} from './timerActivity'


describe('Brew timer update protection', () => {
  it('protects running, paused and completed sessions until saved or reset', () => {
    expect(protectsBrewTimerSession('run')).toBe(true)
    expect(protectsBrewTimerSession('pause')).toBe(true)
    expect(protectsBrewTimerSession('idle')).toBe(false)
    expect(protectsBrewTimerSession('done')).toBe(true)
  })

  it('keeps the app protected until every active timer instance has ended', () => {
    const first = {}
    const second = {}

    setBrewTimerActivity(first, true)
    setBrewTimerActivity(second, true)
    setBrewTimerActivity(first, false)
    expect(isBrewTimerActive()).toBe(true)

    setBrewTimerActivity(second, false)
    expect(isBrewTimerActive()).toBe(false)
  })

  it('notifies subscribers only when aggregate timer activity changes', () => {
    const token = {}
    const listener = vi.fn()
    const unsubscribe = subscribeBrewTimerActivity(listener)

    setBrewTimerActivity(token, true)
    setBrewTimerActivity(token, true)
    setBrewTimerActivity(token, false)
    unsubscribe()
    setBrewTimerActivity(token, true)

    expect(listener).toHaveBeenCalledTimes(2)
    setBrewTimerActivity(token, false)
  })
})
