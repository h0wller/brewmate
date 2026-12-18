import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearComparisonSelection, COMPARISON_SELECTION_KEY, parseComparisonSelection,
  readComparisonSelection, saveComparisonSelection,
} from './comparisonSelection'

afterEach(() => vi.unstubAllGlobals())

describe('comparison selection references', () => {
  it('stores and restores only cup and measurement record references', () => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value) },
      removeItem: (key: string) => { store.delete(key) },
    })
    const selection = {
      version: 1 as const, firstId: 'cup-a', secondId: 'cup-b',
      firstRecordId: 'record-2', secondRecordId: 'record-b',
    }

    expect(saveComparisonSelection(selection)).toBe(true)
    expect(JSON.parse(store.get(COMPARISON_SELECTION_KEY) ?? 'null')).toEqual(selection)
    expect(readComparisonSelection()).toEqual(selection)
    expect(clearComparisonSelection()).toBe(true)
    expect(readComparisonSelection()).toBeNull()
  })

  it.each([
    null, '', '{', '[]', JSON.stringify({ version: 2 }),
    JSON.stringify({ version: 1, firstId: 'a', secondId: 'a', firstRecordId: '', secondRecordId: '' }),
    JSON.stringify({ version: 1, firstId: 'a', secondId: 'b', firstRecordId: 1, secondRecordId: '' }),
    JSON.stringify({ version: 1, firstId: 'a', secondId: 'b', firstRecordId: '', secondRecordId: '', extra: true }),
  ])('rejects an incompatible stored value: %s', raw => {
    expect(parseComparisonSelection(raw)).toBeNull()
  })
})
