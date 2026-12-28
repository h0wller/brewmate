import { normalizeParticipantName } from './participantName'
import type { HostAuth } from './hostAuth'
import type { RoomRoster } from './roomWorkflow'
import type { LobbyView } from './roomViewTypes'
import type { RoomCvaDraft } from './RoomCvaBallot'
import { readRoomReport } from './roomReportArchive'

export type { LobbyView } from './roomViewTypes'

type Credential = { kind:'host'|'guest'; key:string }
const validToken = (key: unknown): key is string => typeof key === 'string' && /^[a-f0-9]{32}$/.test(key)
const base = '/rooms'
const transport = (route:string) => '/api/cupping-room?path=' + encodeURIComponent(route)

export class RoomCreationError extends Error {}
export class RoomExpiredError extends Error {
  constructor() { super('Комната больше недоступна или срок её действия истёк.') }
}
export class HostEntitlementRequired extends RoomCreationError {
  constructor() {super('У аккаунта нет действующего права создавать комнаты. Обратитесь к администратору пилота.')}
}
export class HostSessionExpired extends RoomCreationError {
  constructor() { super('Сессия истекла. Войдите снова. Настройки комнаты сохранены на экране.') }
}


async function request(path: string, method: 'GET'|'POST', key?: string, data?: unknown, signal?: AbortSignal, organizerCode?:string) {
  const headers: Record<string,string> = {}
  if (organizerCode) headers['x-cupping-organizer'] = organizerCode
  if (method === 'POST' && path.endsWith('/join')) {
    headers['x-bm-room-client'] = 'cva-103-v1'
    headers['x-bm-stage-ready'] = '1'
  }
  if (key) headers.authorization = 'Bearer ' + key
  if (data !== undefined) headers['content-type'] = 'application/json'
  const response = await fetch(transport(path), {
    method, headers, redirect:'error', body:data === undefined ? undefined : JSON.stringify(data),
    cache:'no-store', signal:signal ?? AbortSignal.timeout(6000),
  })
  if (!response.ok) {
    if (response.status === 422) {
      const problem = await response.clone().json().catch(() => null)
      if (problem?.code === 'invalid-name') throw new RoomCreationError('Введите имя или псевдоним дегустатора (до 80 символов).')
    }
    if (method === 'POST' && path === base) {
      const problem = await response.json().catch(() => null)
      if (problem?.code === 'host-session-required') throw new HostSessionExpired()
      if (problem?.code === 'host-not-allowed') throw new HostEntitlementRequired()
      if (key && problem?.code === 'room-unavailable') throw new RoomCreationError('Комнаты заняты или сервер недоступен. Попробуйте позже.')
      if (problem?.code === 'host-required') throw new RoomCreationError('Сервер не принял код ведущего. Проверьте, что это код допуска, а не QR или код приглашения гостя.')
      if (problem?.code === 'room-unavailable') throw new RoomCreationError('Не удалось создать комнату. Код мог истечь, уже использоваться или все комнаты сейчас заняты. Проверьте код или попробуйте чуть позже.')
      if (problem?.code === 'invalid-setup') throw new RoomCreationError('Сервер не принял настройки комнаты. Проверьте формат каппинга, число дегустаторов и названия лотов.')
    }
    if (response.status === 409) {
      const problem = await response.json().catch(() => null)
      if (problem?.code === 'name-already-set') throw new Error('Имя уже сохранено в этой комнате. Обновите экран.')
      if (problem?.code === 'descriptive-client-required') throw new Error('Для этой комнаты нужна новая версия BrewMate. Обновите приложение и попробуйте ещё раз.')
      if (problem?.code === 'stage-readiness-client-required') throw new Error('В этой комнате нужна новая версия BrewMate. Обновите приложение и попробуйте ещё раз.')
      if (problem?.code === 'stage-not-ready') throw new Error('Не все готовы или готовность изменилась. Проверьте участников.')
      if (problem?.code === 'stale-stage') throw new Error('Этап уже изменился. Дождитесь обновления комнаты.')
      if (problem?.code === 'submission-not-open') throw new Error('Оценки можно отправить на последнем проходе.')
      if (problem?.code === 'roster-changed') throw new Error('Состав комнаты изменился. Проверьте число участников и начните снова.')
      if (problem?.code === 'started') throw new Error('Каппинг уже начался. Новые участники больше не могут войти.')
      if (problem?.code === 'timer-paused') throw new Error('Сначала продолжите таймер.')
      if (problem?.code === 'room-closed') throw new Error('Каппинг уже завершён.')
    }
    if (response.status === 404 && (await response.json().catch(() => null))?.code === 'room-not-found') throw new RoomExpiredError()
    throw new Error(response.status === 404 ? 'Комната не найдена или истекла.' : 'Команда не подтверждена сервером. Попробуйте ещё раз.')
  }
  return response.json()
}

const randomToken = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2,'0')).join('')

const slotPrefix = 'bm-room-session:'
const slot = (id: string) => slotPrefix + id
const hostedPrefix = 'bm-room-hosted:'
const endedSlot = (id:string) => 'bm-room-ended:'+id
export function markRoomEnded(id:string,reason:'cancelled'|'expired'|'archived'|'unsubmitted') { localStorage.setItem(endedSlot(id),reason) }
export function roomCredential(id: string): Credential {
  const previous = localStorage.getItem(slot(id))
  if (previous !== null) {
    const saved = JSON.parse(previous)
    if (!saved || (saved.kind !== 'host' && saved.kind !== 'guest') || !validToken(saved.key))
      throw new Error('Не удалось восстановить участие в комнате.')
    return saved
  }
  // A new guest credential must never claim a draft left without its original session.
  if (localStorage.getItem('bm-room-draft:' + id) !== null)
    throw new Error('Не удалось восстановить участие в комнате. Черновик не изменён.')
  const key = randomToken()
  const saved = {kind:'guest' as const,key}
  localStorage.setItem(slot(id),JSON.stringify(saved))
  return saved
}

export async function roomAvailability(signal?:AbortSignal):Promise<{enabled:boolean;hostAuth?:HostAuth;organizerCode:boolean;groupMethods:('sca-103-2024'|'sca-104-2024')[]}> {
  try {
    const status = await request('/status','GET',undefined,undefined,signal)
    const auth = status?.hostAuth
    const hostAuth = typeof auth?.url === 'string' && typeof auth.publishableKey === 'string' &&
      auth.publishableKey.startsWith('sb_publishable_') &&
      (/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(auth.url) ||
        (import.meta.env.DEV && auth.url === location.origin && location.hostname === '127.0.0.1'))
      ? {url:auth.url,publishableKey:auth.publishableKey,...(auth.selfServiceGoogle === true ? {selfServiceGoogle:true} : {}),...(auth.selfServiceTelegram === true ? {selfServiceTelegram:true} : {})} : undefined
    return {hostAuth,enabled:status?.enabled === true,organizerCode:status?.organizerCode === true,groupMethods:status?.groupMethods?.includes('sca-103-2024') ? ['sca-103-2024','sca-104-2024'] : ['sca-104-2024']}
  } catch { return {enabled:false,organizerCode:false,groupMethods:[]} }
}
export async function createRoom(roster: RoomRoster & {hostTastes?:boolean;participantName?:string}, organizerCode?:string, accessToken?:string) {
  const name = normalizeParticipantName(roster.participantName)
  if (roster.hostTastes && !name) throw new RoomCreationError('Введите имя или псевдоним дегустатора.')
  const pendingSlot = 'bm-room-pending-create'
  const setup = JSON.stringify(roster)
  const pending = JSON.parse(localStorage.getItem(pendingSlot) ?? 'null')
  const creation = pending?.setup === setup && pending.until > Date.now() &&
    validToken(pending.id) && validToken(pending.key) ? {id:pending.id,key:pending.key} : {id:randomToken(),key:randomToken()}
  localStorage.setItem(pendingSlot,JSON.stringify({...creation,setup,until:Date.now()+4*60*60_000}))
  localStorage.setItem(slot(creation.id),JSON.stringify({kind:'host',key:creation.key}))
  const {id,hostKey} = await request(base,'POST',accessToken,{...roster,creation,stageReadiness:true,namesRequired:true},undefined,organizerCode)
  if (id !== creation.id || hostKey !== creation.key) throw new Error('Сервер не подтвердил создание комнаты.')
  const hosted = {id,until:Date.now()+4*60*60_000,lots:roster.lots}
  localStorage.setItem(hostedPrefix+id,JSON.stringify(hosted))
  localStorage.setItem('bm-room-active-host', JSON.stringify(hosted))
  localStorage.removeItem(pendingSlot)
  return id
}

export function hasRoomSession(id: string): boolean {
  try {
    const saved = JSON.parse(localStorage.getItem(slot(id)) ?? 'null')
    return Boolean(saved) && (saved.kind === 'host' || saved.kind === 'guest') && validToken(saved.key)
  } catch { return false }
}

type HostedRoom = {id:string;until:number;lots?:string[]}
export function activeHostedRooms():HostedRoom[] {
  try {
    const rooms = new Map<string,HostedRoom>()
    const add = (raw:string|null, expectedId?:string) => {
      if (raw === null) return
      try {
        const value = JSON.parse(raw)
        if (!value || !validToken(value.id) || (expectedId !== undefined && expectedId !== value.id) ||
            typeof value.until !== 'number' || value.until <= Date.now()) return
        const saved = JSON.parse(localStorage.getItem(slot(value.id)) ?? 'null')
        const ended = localStorage.getItem(endedSlot(value.id))
        if (saved?.kind !== 'host' || !validToken(saved.key) ||
            ended === 'cancelled' || ended === 'expired' ||
            (ended === 'archived' && readRoomReport(value.id))) return
        const lots = Array.isArray(value.lots) && value.lots.every((lot:unknown) => typeof lot === 'string') ? value.lots : undefined
        rooms.set(value.id,{id:value.id,until:value.until,lots})
      } catch { /* Corrupt archived metadata never replaces preserved keys. */ }
    }
    add(localStorage.getItem('bm-room-active-host'))
    for(let i=0;i<localStorage.length;i++) {
      const key = localStorage.key(i)
      if (key?.startsWith(hostedPrefix)) add(localStorage.getItem(key),key.slice(hostedPrefix.length))
    }
    return [...rooms.values()].sort((a,b) => b.until-a.until || a.id.localeCompare(b.id))
  } catch { return [] }
}

export function activeHostedRoom():string|undefined {
  return activeHostedRooms()[0]?.id
}

/** List local guest invitations, not server-confirmed seats; never create or transmit credentials here. */
export function activeGuestRooms():string[] {
  try {
    const ids:string[] = []
    for(let i=0;i<localStorage.length;i++) {
      const key = localStorage.key(i)
      if (!key?.startsWith(slotPrefix)) continue
      const id = key.slice(slotPrefix.length)
      if (!validToken(id)) continue
      try {
        const saved = JSON.parse(localStorage.getItem(key) ?? 'null')
        if (saved?.kind !== 'guest' || !validToken(saved.key)) continue
        const ended = localStorage.getItem(endedSlot(id))
        if (ended === 'cancelled' || ended === 'expired' || ended === 'unsubmitted' || (ended === 'archived' && readRoomReport(id))) continue
        ids.push(id)
      } catch { /* A malformed seat never authorizes a new one. */ }
    }
    return ids.sort()
  } catch { return [] }
}

export function fetchRoom(id: string, key: string, signal?: AbortSignal): Promise<LobbyView> {
  return request(base + '/' + id, 'GET', key, undefined, signal)
}

export function roomCommand(id: string, key: string, action: 'join'|'join-host'|'start'|'advance'|'pause'|'resume'|'submit'|'reveal'|'ready'|'cancel', cards?: RoomCvaDraft[], stageIndex?:number, partialConfirmed?:boolean, method?:LobbyView['method'], expectedParticipants?:number, expectedReady?:number, participantName?:string): Promise<LobbyView> {
  return request(base + '/' + id + '/' + action, 'POST', key, (action === 'join' || action === 'join-host') && participantName !== undefined ? {participantName} : action === 'ready' ? {stageIndex,ready:partialConfirmed} : action === 'advance' ? {stageIndex,partialConfirmed,expectedReady} : action === 'reveal' ? {partialConfirmed} : action === 'start' && expectedParticipants !== undefined ? {expectedParticipants} : cards?.map(card => method === 'sca-103-2024' ? {
    intensity:card.intensity,tags:card.tags,tagGroupsReviewed:card.tagGroupsReviewed ?? [false,false,false,false],
  } : ({
    quality:card.quality, uneven:card.uneven, defective:card.defective, defect:card.defect, reviewed:card.reviewed,
  })))
}
