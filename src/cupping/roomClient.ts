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
  if (method === 'POST') headers['x-bm-stage-navigation'] = '1'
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
      if (problem?.code === 'stage-readiness-client-required' || problem?.code === 'stage-navigation-client-required') throw new Error('В этой комнате нужна новая версия BrewMate. Обновите приложение и попробуйте ещё раз.')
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
const pendingSlot = 'bm-room-pending-create'
const retryError = () => new RoomCreationError('Не удалось подтвердить повторное создание комнаты. Проверьте активные комнаты.')
function readRetryValue(raw:string|null) {
  try { return JSON.parse(raw ?? 'null') } catch { throw retryError() }
}
async function digest(parts:string[]) {
  const bytes = new TextEncoder().encode(JSON.stringify(parts))
  const hash = await crypto.subtle.digest('SHA-256',bytes)
  return Array.from(new Uint8Array(hash),byte=>byte.toString(16).padStart(2,'0')).join('')
}

// Equality checks only. The existing host slot is the sole source of the credential.
async function reserveCreation(legacySetup:string) {
  const navigationSetup='stage-navigation-v1:'+legacySetup
  let setup=navigationSetup
  const previous = localStorage.getItem(pendingSlot)
  const pending = readRetryValue(previous)
  if (previous !== null && !Number.isFinite(pending?.until)) throw retryError()
  let creation: {id:string;key:string} | undefined
  let saved: string | null = null
  if (pending && pending.until > Date.now()) {
    if (!validToken(pending.id)) throw retryError()
    saved = localStorage.getItem(slot(pending.id))
    const session = readRetryValue(saved)
    if (session?.kind !== 'host' || !validToken(session.key)) throw retryError()
    const {id} = pending
    const key = session.key
    if ('setup' in pending) {
      // Migrate an interrupted legacy retry only when both records agree.
      if (typeof pending.setup !== 'string' || pending.key !== key) throw retryError()
      if (pending.setup === legacySetup) { creation = {id,key}; setup=legacySetup }
    } else {
      if (typeof pending.setupHash !== 'string' ||
          pending.binding !== await digest([id,key,pending.setupHash])) throw retryError()
      if (pending.setupHash === await digest([id,navigationSetup])) creation = {id,key}
      else if (pending.setupHash === await digest([id,legacySetup])) { creation={id,key}; setup=legacySetup }
    }
  }
  const fresh = !creation
  creation ??= {id:randomToken(),key:randomToken()}
  const {id,key} = creation
  const setupHash = await digest([id,setup])
  const binding = await digest([id,key,setupHash])
  // A concurrent tab may have completed or changed the reservation during hashing.
  if (localStorage.getItem(pendingSlot) !== previous ||
      localStorage.getItem(slot(id)) !== (fresh ? null : saved)) throw retryError()
  const reservation = JSON.stringify({id,setupHash,binding,until:Date.now()+4*60*60_000})
  const newSession = JSON.stringify({kind:'host',key})
  if (fresh) localStorage.setItem(slot(id),newSession)
  try {
    localStorage.setItem(pendingSlot,reservation)
  } catch (error) {
    // Roll back only our own new slot. Never discard an existing host session.
    if (fresh && localStorage.getItem(slot(id)) === newSession) localStorage.removeItem(slot(id))
    throw error
  }
  return {creation,reservation,navigation:setup===navigationSetup}
}

export async function createRoom(roster: RoomRoster & {hostTastes?:boolean;participantName?:string}, organizerCode?:string, accessToken?:string) {
  const name = normalizeParticipantName(roster.participantName)
  if (roster.hostTastes && !name) throw new RoomCreationError('Введите имя или псевдоним дегустатора.')
  const {creation,reservation,navigation} = await reserveCreation(JSON.stringify(roster))
  const {id,hostKey} = await request(base,'POST',accessToken,{...roster,creation,stageReadiness:true,namesRequired:true,...(navigation?{stageNavigation:true}:{})},undefined,organizerCode)
  if (id !== creation.id || hostKey !== creation.key) throw new Error('Сервер не подтвердил создание комнаты.')
  const hosted = {id,until:Date.now()+4*60*60_000,lots:roster.lots}
  localStorage.setItem(hostedPrefix+id,JSON.stringify(hosted))
  localStorage.setItem('bm-room-active-host', JSON.stringify(hosted))
  if (localStorage.getItem(pendingSlot) === reservation) localStorage.removeItem(pendingSlot)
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

export function roomCommand(id: string, key: string, action: 'join'|'join-host'|'start'|'advance'|'previous'|'pause'|'resume'|'submit'|'reveal'|'ready'|'cancel', cards?: RoomCvaDraft[], stageIndex?:number, partialConfirmed?:boolean, method?:LobbyView['method'], expectedParticipants?:number, expectedReady?:number, participantName?:string, stageVisit?:number): Promise<LobbyView> {
  const ballot = cards?.map(card => method === 'sca-103-2024' ? {
    intensity:card.intensity,tags:card.tags,tagGroupsReviewed:card.tagGroupsReviewed ?? [false,false,false,false],
  } : ({quality:card.quality, uneven:card.uneven, defective:card.defective, defect:card.defect, reviewed:card.reviewed}))
  const visit = stageVisit !== undefined ? {stageIndex,stageVisit} : {}
  const data = (action === 'join' || action === 'join-host') && participantName !== undefined ? {participantName}
    : action === 'ready' ? {stageIndex,ready:partialConfirmed,...visit}
    : action === 'advance' ? {stageIndex,partialConfirmed,expectedReady,...visit}
    : action === 'previous' ? {stageIndex,...visit}
    : action === 'reveal' ? {partialConfirmed,...visit}
    : action === 'start' && expectedParticipants !== undefined ? {expectedParticipants}
    : action === 'submit' && stageVisit !== undefined ? {cards:ballot,...visit}
    : (action === 'pause' || action === 'resume') && stageVisit !== undefined ? visit : ballot
  return request(base + '/' + id + '/' + action, 'POST', key, data)
}
