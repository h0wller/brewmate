import { expect, it } from 'vitest'
import { largestClosedPour } from './switchCapacity'

it('counts only the water added during one uninterrupted closure', () => {
  expect(largestClosedPour({
    waterG: 250,
    steps: [
      { duration: 30, pourTo: 50, valve: 'open' },
      { duration: 60, pourTo: 150, valve: 'closed' },
      { duration: 30, pourTo: 250, valve: 'open' },
    ],
  })).toBe(100)
})

it('refuses a plan whose valve is not described', () => {
  expect(largestClosedPour({ waterG: 250, steps: [{ duration: 90, pourTo: 250 }] })).toBeUndefined()
})
