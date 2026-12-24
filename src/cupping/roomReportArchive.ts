import type { LobbyView } from './roomViewTypes'
import { roomResultsCoverage, roomResultsText } from './roomResultsText'

// Per-room immutable reports: no read-modify-write on a shared history array.
export const ROOM_REPORT_PREFIX = 'brewmate.room-report.v1.'
export type RoomReport = {
  id:string
  method:LobbyView['method']
  savedAt:number
  lots:string[]
  report:string
}
export const roomReportKey = (id:string) => ROOM_REPORT_PREFIX + id

export function parseRoomReport(value:unknown):RoomReport|null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string,unknown>
  if (Object.keys(row).some(key => !['id','method','savedAt','lots','report'].includes(key))) return null
  if (typeof row.id !== 'string' || !/^[a-f0-9]{32}$/.test(row.id) ||
      (row.method !== 'sca-103-2024' && row.method !== 'sca-104-2024') ||
      typeof row.savedAt !== 'number' || !Number.isSafeInteger(row.savedAt) || row.savedAt <= 0 || row.savedAt > 8.64e15 ||
      !Array.isArray(row.lots) || !row.lots.length || row.lots.length > 12 ||
      !row.lots.every((lot:unknown) => typeof lot === 'string' && lot.trim() && lot.length <= 160) ||
      typeof row.report !== 'string' || !row.report.trim() || row.report.length > 192_000) return null
  return {id:row.id,method:row.method,savedAt:row.savedAt,lots:row.lots,report:row.report}
}

export function readRoomReport(id:string, storage:Pick<Storage,'getItem'> = localStorage):RoomReport|null {
  const raw = storage.getItem(roomReportKey(id))
  if (raw === null) return null
  try {
    const report = parseRoomReport(JSON.parse(raw))
    return report?.id === id ? report : null
  } catch { return null }
}

export function collectRoomReports(storage:Pick<Storage,'length'|'key'|'getItem'> = localStorage) {
  const reports:RoomReport[] = []
  let invalid = 0
  for (let i=0;i<storage.length;i++) {
    const key = storage.key(i)
    if (!key?.startsWith(ROOM_REPORT_PREFIX)) continue
    const saved = readRoomReport(key.slice(ROOM_REPORT_PREFIX.length),storage)
    if (saved) reports.push(saved)
    else invalid++
  }
  return {reports:reports.sort((a,b) => b.savedAt-a.savedAt || a.id.localeCompare(b.id)),invalid}
}

export function sameRoomReport(a:RoomReport,b:RoomReport):boolean {
  return a.id === b.id && a.method === b.method && a.report === b.report &&
    JSON.stringify(a.lots) === JSON.stringify(b.lots)
}

/** The server must have revealed a complete, authorized aggregate. Never store
 * the LobbyView, participant objects, draft, or any room credential. */
export function saveRoomReport(id:string,view:LobbyView,storage:Pick<Storage,'getItem'|'setItem'> = localStorage,now = Date.now()):RoomReport|null {
  const report = roomResultsText(view)
  if (report === null || !roomResultsCoverage(view)) return null
  const next = parseRoomReport({id,method:view.method,savedAt:now,lots:view.lots,report})
  if (!next) throw new Error('Некорректный итоговый отчёт.')
  const key = roomReportKey(id)
  const raw = storage.getItem(key)
  if (raw !== null) {
    const previous = readRoomReport(id,storage)
    if (!previous || !sameRoomReport(previous,next)) throw new Error('Сохранённый отчёт отличается. Он не изменён.')
    return previous
  }
  const bytes = JSON.stringify(next)
  storage.setItem(key,bytes)
  if (storage.getItem(key) !== bytes) throw new Error('Не удалось подтвердить сохранение отчёта.')
  return next
}
