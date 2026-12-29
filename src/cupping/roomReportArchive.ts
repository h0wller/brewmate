import type { LobbyView } from './roomViewTypes'
import { roomResultsCoverage, roomResultsText } from './roomResultsText'
import { normalizeParticipantName } from './participantName'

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

// Separate local-only metadata: personal backup/restore and report exports must
// continue to use only ROOM_REPORT_PREFIX and the original anonymous RoomReport.
const LOCAL_NAMES_PREFIX = 'brewmate.room-names.local.v1.'
const localNamesKey = (id:string) => LOCAL_NAMES_PREFIX + id
type RoomReportName = {number:number;name:string;submitted:boolean}
// Bind names to all anonymous report content, not merely the room/time. Exact
// canonical text avoids hash collisions and keeps the existing synchronous write.
const reportWitness = (report:RoomReport) => JSON.stringify([report.id,report.method,report.savedAt,report.lots,report.report])

function validNameRow(value:unknown):value is RoomReportName {
  if (!value || typeof value !== 'object') return false
  const row = value as RoomReportName
  return Number.isInteger(row.number) && row.number >= 1 && row.number <= 24 &&
    normalizeParticipantName(row.name) === row.name && typeof row.name === 'string' &&
    typeof row.submitted === 'boolean'
}

/** Only an existing matching local anonymous report can open its local names. */
export function readRoomReportNames(report:RoomReport,storage:Pick<Storage,'getItem'> = localStorage):RoomReportName[] {
  try {
    const saved = readRoomReport(report.id,storage)
    if (!saved || saved.savedAt !== report.savedAt || !sameRoomReport(saved,report)) return []
    const row = JSON.parse(storage.getItem(localNamesKey(report.id)) ?? 'null')
    if (!row || row.witness !== reportWitness(saved) || !Array.isArray(row.names) ||
        row.names.length > 24 || !row.names.every(validNameRow) ||
        new Set(row.names.map((name:RoomReportName) => name.number)).size !== row.names.length) return []
    return row.names.map(({number,name,submitted}:RoomReportName) => ({number,name,submitted}))
  } catch { return [] }
}

function saveRoomReportNames(report:RoomReport,view:LobbyView,storage:Pick<Storage,'getItem'|'setItem'>) {
  const coverage = roomResultsCoverage(view)
  const roster = view.revealedRoster
  // The server exposes this roster only with an authorized revealed aggregate.
  // Never recover missing names from drafts, credentials, progress or old reports.
  if (!coverage || !roster) return
  if (roster.length !== coverage.joined || roster.length > 24 ||
      roster.some((row,index) => row.number !== index+1 || typeof row.submitted !== 'boolean' ||
        (row.name !== null && !validNameRow(row))) ||
      roster.filter(row => row.submitted).length !== coverage.included) throw new Error('Некорректный список участников.')
  const names = roster.flatMap(row => row.name === null ? [] : [{number:row.number,name:row.name,submitted:row.submitted}])
  if (!names.length) return
  const key = localNamesKey(report.id)
  const bytes = JSON.stringify({witness:reportWitness(report),names})
  const previous = storage.getItem(key)
  if (previous !== null && previous !== bytes) throw new Error('Сохранённые имена участников отличаются. Они не изменены.')
  if (previous === null) storage.setItem(key,bytes)
  if (storage.getItem(key) !== bytes) throw new Error('Не удалось подтвердить сохранение имён участников.')
}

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
 * the LobbyView, individual cards, draft, or any room credential; names are
 * a separate local-only record. */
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
    saveRoomReportNames(previous,view,storage)
    return previous
  }
  const bytes = JSON.stringify(next)
  storage.setItem(key,bytes)
  if (storage.getItem(key) !== bytes) throw new Error('Не удалось подтвердить сохранение отчёта.')
  saveRoomReportNames(next,view,storage)
  return next
}
