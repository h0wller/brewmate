import type { AppData } from './merge'
import { stableJson } from './merge'
import { assertRecordCollections } from '../recordAdmission'

/** Admission check only: does not serialize non-cooperating writers or make
 * multiple localStorage writes atomic. Never treat a corrupt read as empty. */
export function captureMergeInput(local: Pick<AppData, 'sessions' | 'beans'>) {
  const snapshot = {
    sessions: localStorage.getItem('brewmate.cupping.v1'),
    beans: localStorage.getItem('brewmate.beans.v1'),
    deleted: localStorage.getItem('brewmate.deleted.v1'),
  }
  assertRecordCollections({ sessions: JSON.parse(snapshot.sessions ?? '[]'), beans: JSON.parse(snapshot.beans ?? '[]') })
  for (const [key, label] of [['sessions', 'Каппинги'], ['beans', 'Данные о зерне']] as const) {
    const rows: unknown = JSON.parse(snapshot[key] ?? '[]')
    if (!Array.isArray(rows) || rows.some(row => !row || typeof row.id !== 'string' || !row.id) ||
        new Set(rows.map(row => row.id)).size !== rows.length ||
        stableJson(rows) !== stableJson(local[key])) {
      throw new Error(label + ' изменились или не читаются. Обновите данные и повторите операцию.')
    }
  }
  return snapshot
}
