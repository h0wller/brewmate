/** Only references to existing records are stored; measurements stay in their own store. */
import { reportStorageError } from '../storageError'

export const COMPARISON_SELECTION_KEY = 'brewmate.comparison.v1'

export interface ComparisonSelection {
  version: 1
  firstId: string
  secondId: string
  firstRecordId: string
  secondRecordId: string
}

export function parseComparisonSelection(raw: string | null): ComparisonSelection | null {
  if (raw === null) return null
  let value: unknown
  try { value = JSON.parse(raw) } catch { return null }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const item = value as Record<string, unknown>
  if (Object.keys(item).length !== 5 || item.version !== 1 ||
      typeof item.firstId !== 'string' || typeof item.secondId !== 'string' ||
      typeof item.firstRecordId !== 'string' || typeof item.secondRecordId !== 'string') return null
  if (item.firstId && item.firstId === item.secondId) return null
  return {
    version: 1,
    firstId: item.firstId,
    secondId: item.secondId,
    firstRecordId: item.firstRecordId,
    secondRecordId: item.secondRecordId,
  }
}

export function readComparisonSelection(): ComparisonSelection | null {
  try {
    if (typeof localStorage === 'undefined') return null
    return parseComparisonSelection(localStorage.getItem(COMPARISON_SELECTION_KEY))
  } catch {
    return null
  }
}

export function saveComparisonSelection(selection: ComparisonSelection): boolean {
  try {
    localStorage.setItem(COMPARISON_SELECTION_KEY, JSON.stringify(selection))
    return true
  } catch (error) {
    reportStorageError(COMPARISON_SELECTION_KEY, error)
    return false
  }
}

export function clearComparisonSelection(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false
    localStorage.removeItem(COMPARISON_SELECTION_KEY)
    return true
  } catch (error) {
    reportStorageError(COMPARISON_SELECTION_KEY, error, 'remove')
    return false
  }
}
