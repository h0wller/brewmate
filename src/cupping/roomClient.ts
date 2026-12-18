import type { RoomRoster, RoomStep } from './roomWorkflow'
import type { CvaRecord } from './cva'

export type LobbyView = {
  phase:'waiting'|'running'
  lots:string[]
  target:number
  joined:number
  clock:null | { elapsedSeconds:number; current:RoomStep & {hint?:string}; next:RoomStep|null; stageIndex?:number; stageSeconds?:number; nextInSeconds?:number; paused?:boolean; elapsedMs?:number; stageElapsedMs?:number }
  joinedAsParticipant?:boolean
  submitted?:boolean
  canSubmit?:boolean
  revealed?:boolean
  progress?:{submitted:number;people:{number:number;completed:number;submitted:boolean}[]}
  results?:{name:string;count:number;mean:number|null;spread:number|null}[]
  participantResults?:{number:number;count:number;mean:number|null}[]
}
type Credential = { kind:'host'|'guest'; key:string }
const validToken = (key: unknown): key is string => typeof key === 'string' && /^[a-f0-9]{32}$/.test(key)
const base = '/rooms'
const transport = (route:string) => '/api/cupping-room?path=' + encodeURIComponent(route)

async function request(path: string, method: 'GET'|'POST', key?: string, data?: unknown, signal?: AbortSignal, organizerCode?:string) {
  const headers: Record<string,string> = {}
  if (organizerCode) headers['x-cupping-organizer'] = organizerCode
  if (key) headers.authorization = 'Bearer ' + key
  if (data !== undefined) headers['content-type'] = 'application/json'
  const response = await fetch(transport(path), {
    method, headers, body:data === undefined ? undefined : JSON.stringify(data),
    cache:'no-store', signal:signal ?? AbortSignal.timeout(6000),
  })
  if (!response.ok) {
    if (response.status === 409) {
      const problem = await response.json().catch(() => null)
      if (problem?.code === 'submission-not-open') throw new Error('Оценки можно отправить на последнем проходе.')
      if (problem?.code === 'timer-paused') throw new Error('Сначала продолжите таймер.')
      if (problem?.code === 'room-closed') throw new Error('Каппинг уже завершён.')
    }
    throw new Error(response.status === 404 ? 'Комната не найдена или истекла.' : 'Команда не подтверждена сервером. Попробуйте ещё раз.')
  }
  return response.json()
}

const randomToken = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2,'0')).join('')

const slot = (id: string) => 'bm-room-session:' + id
export function roomCredential(id: string): Credential {
  const previous = localStorage.getItem(slot(id))
  if (previous !== null) {
    const saved = JSON.parse(previous)
    if (!saved || (saved.kind !== 'host' && saved.kind !== 'guest') || !validToken(saved.key))
      throw new Error('Не удалось восстановить участие в комнате.')
    return saved
  }
  const key = randomToken()
  const saved = {kind:'guest' as const,key}
  localStorage.setItem(slot(id),JSON.stringify(saved))
  return saved
}

export async function roomAvailability(signal?:AbortSignal):Promise<{enabled:boolean;organizerCode:boolean}> {
  try {
    const status = await request('/status','GET',undefined,undefined,signal)
    return {enabled:status?.enabled === true,organizerCode:status?.organizerCode === true}
  } catch { return {enabled:false,organizerCode:false} }
}
export async function createRoom(roster: RoomRoster & {hostTastes?:boolean}, organizerCode?:string) {
  const pendingSlot = 'bm-room-pending-create'
  const setup = JSON.stringify(roster)
  const pending = JSON.parse(localStorage.getItem(pendingSlot) ?? 'null')
  const creation = pending?.setup === setup && pending.until > Date.now() &&
    validToken(pending.id) && validToken(pending.key) ? {id:pending.id,key:pending.key} : {id:randomToken(),key:randomToken()}
  localStorage.setItem(pendingSlot,JSON.stringify({...creation,setup,until:Date.now()+4*60*60_000}))
  localStorage.setItem(slot(creation.id),JSON.stringify({kind:'host',key:creation.key}))
  const {id,hostKey} = await request(base,'POST',undefined,{...roster,creation},undefined,organizerCode)
  if (id !== creation.id || hostKey !== creation.key) throw new Error('Сервер не подтвердил создание комнаты.')
  localStorage.setItem('bm-room-active-host', JSON.stringify({id,until:Date.now()+4*60*60_000}))
  localStorage.removeItem(pendingSlot)
  return id
}

export function activeHostedRoom():string|undefined {
  try {
    const value = JSON.parse(localStorage.getItem('bm-room-active-host') ?? 'null')
    if (value && validToken(value.id) && typeof value.until === 'number' && value.until > Date.now()) return value.id
  } catch { /* Do not overwrite any data on a failed read. */ }
}

export function fetchRoom(id: string, key: string, signal?: AbortSignal): Promise<LobbyView> {
  return request(base + '/' + id, 'GET', key, undefined, signal)
}

export function roomCommand(id: string, key: string, action: 'join'|'join-host'|'start'|'advance'|'pause'|'resume'|'submit'|'reveal', cards?: CvaRecord[], stageIndex?:number, partialConfirmed?:boolean): Promise<LobbyView> {
  return request(base + '/' + id + '/' + action, 'POST', key, action === 'advance' ? {stageIndex} : action === 'reveal' ? {partialConfirmed} : cards?.map(card => ({
    quality:card.quality, uneven:card.uneven, defective:card.defective, defect:card.defect, reviewed:card.reviewed,
  })))
}
