import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Recipe } from '../src/types'

const state = vi.hoisted(() => ({ status: 'idle', elapsed: 0, stepIndex: 0, liveG: 10 }))
vi.mock('../src/useBrewTimer', () => ({
  fmt: (seconds: number) => String(seconds),
  useBrewTimer: () => ({
    ...state, total: 180, flow: null, lockState: 'acquired', canControl: true,
    liveTrace: { segments: [], open: false, lastReceipt: null, count: 0, trimmed: false },
    liveStatus: { fresh: false, g: null, rate: null },
    restored: false, setLiveReading: vi.fn(), getCurve: () => [],
    start: vi.fn(), pause: vi.fn(), resume: vi.fn(), reset: vi.fn(),
  }),
}))
vi.mock('../src/ScaleChip', () => ({ ScaleChip: () => null }))
import { BrewTimer } from '../src/BrewTimer'

const recipe: Recipe = {
  id: 'qa-f2', title: 'Synthetic V60', method: 'v60', doseG: 15,
  waterG: 250, tempC: 93, steps: [{ duration: 45, pourTo: 45 }, { duration: 135, pourTo: 250 }],
  createdAt: 1,
}
function markup(status: string, elapsed: number, stepIndex: number) {
  Object.assign(state, { status, elapsed, stepIndex })
  const html = renderToStaticMarkup(createElement(BrewTimer, { recipe }))
  const progress = html.match(/<div[^>]*role="progressbar"[^>]*>/)?.[0]
  expect(progress).toBeDefined()
  return { html, progress }
}
describe('F2: distinguish active weight progress from idle/completed timer', () => {
  it.each([['idle', 0, 0], ['done', 180, 1]] as const)('does not call a non-active %s state step weight', (status, elapsed, stepIndex) => {
    const { html, progress } = markup(status, elapsed, stepIndex)
    expect(progress).toContain('aria-label="Время заваривания"')
    expect(progress).toContain(`aria-valuenow="${status === 'idle' ? 0 : 100}"`)
    expect(html).not.toContain('Вес на шаге · цель')
  })
  it.each(['run', 'pause'])('keeps truthful active weight progress in %s', status => {
    const { html, progress } = markup(status, 10, 0)
    expect(progress).toContain('aria-label="Вес на шаге"')
    expect(progress).toContain('aria-valuenow="22"')
    expect(html).toContain('Вес на шаге · цель 45 г')
  })
})
