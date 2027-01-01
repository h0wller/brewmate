import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { normalizeParticipantName } from '../src/cupping/participantName.js'
import { actOnLobby, lobbyView } from '../src/cupping/roomLobby.js'
import { parseDescriptiveBallots, descriptiveRoomSummary, type DescriptiveBallot } from './cuppingRoomDescription.js'
import { parseRoomAffectiveCards, roomScoreSummary, participantScoreSummary, type RoomAffectiveCard } from './cuppingRoomScores.js'
import { advanceRoomStage, joinRoom, openRoom, previousRoomStage, recordProgress, roomSubmissionOpen, setRoomTimerPaused, type RoomRoster, type RoomSetup, type RoomWorkflow } from '../src/cupping/roomWorkflow.js'

export type LobbyRecord = {
  kind: 'brewmate-lobby-v1'
  hostDigest: string
  hostTastesAtCreation?: boolean
  hostNameAtCreation?: string
  namesRequired?: boolean
  participantNames?: Record<string,string>
  expiresAt: number
  workflow: RoomWorkflow
  scores?: Record<string, RoomAffectiveCard[]>
  descriptions?: Record<string, DescriptiveBallot[]>
  // Present only in rooms created with explicit stage-readiness support.
  stageReady?: readonly string[]
  /** Opt-in protocol. New visits increase even when an index is revisited. */
  stageVisit?: number
  cancelled?: boolean
  cancelledAt?: number
  revealed?: boolean
  revealedAt?: number
}
type LobbyRow = { version: number; state: unknown }
export type LobbyStore = {
  read(id: string): Promise<LobbyRow | null>
  create(id: string, state: LobbyRecord, organizerProof?: string): Promise<boolean>
  replace(id: string, version: number, state: LobbyRecord): Promise<boolean>
}

const token = () => randomBytes(16).toString('hex')
const validToken = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{32}$/.test(s)
const digest = (id: string, key: string, role: 'host' | 'guest' | 'host-taster') =>
  createHash('sha256').update(role + ':' + id + ':' + key).digest('hex')

function asLobby(state: unknown): LobbyRecord | null {
  if (!state || typeof state !== 'object' || !('kind' in state) || state.kind !== 'brewmate-lobby-v1') return null
  if (!('hostDigest' in state) || typeof state.hostDigest !== 'string' || !/^[a-f0-9]{64}$/.test(state.hostDigest) ||
      !('expiresAt' in state) || !Number.isSafeInteger(state.expiresAt) ||
      !('workflow' in state) || !state.workflow || typeof state.workflow !== 'object') return null
  if ('stageReady' in state && (!Array.isArray(state.stageReady) || !state.stageReady.every(id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id)))) return null
  if ('stageVisit' in state && (typeof state.stageVisit !== 'number' || !Number.isSafeInteger(state.stageVisit) || state.stageVisit < 0 || !Array.isArray((state as LobbyRecord).stageReady))) return null
  return state as LobbyRecord
}

const fail = (status: number, code: string) => ({ status, body:{ code } })

function makeSetup(data: unknown, getProtocol: (method: RoomRoster['method']) => Pick<RoomSetup,'protocolVersion'|'steps'|'manualSteps'|'submitFromStage'> | undefined) {
  if (!data || typeof data !== 'object' || !('method' in data) ||
      (data.method !== 'sca-103-2024' && data.method !== 'sca-104-2024' && data.method !== 'sca-2004') ||
      !('lots' in data) || !Array.isArray(data.lots) || data.lots.length > 12 ||
      !data.lots.every((lot: unknown) => typeof lot === 'string' && lot.length <= 160) ||
      !('target' in data) || typeof data.target !== 'number') return null
  const protocol = getProtocol(data.method)
  if (!protocol) return null
  return openRoom({ method:data.method, lots:data.lots, target:data.target, ...protocol })
}

/** Command service. The HTTP boundary must authenticate creation and enforce its origin before calling it. */
export function createCuppingLobbyService({
  store, getProtocol, now = Date.now, newToken = token,
}: {
  store: LobbyStore
  getProtocol: Parameters<typeof makeSetup>[1]
  now?: () => number
  newToken?: () => string
}) {
  const ttl = 4 * 60 * 60_000
  async function create(data: unknown, hostAuthorized: boolean | string) {
    if (!hostAuthorized) return fail(403, 'host-required')
    const result = makeSetup(data, getProtocol)
    if (!result?.ok) return fail(422, 'invalid-setup')
    const intent = data && typeof data === 'object' && 'creation' in data ? data.creation : undefined
    if (intent !== undefined && (!intent || typeof intent !== 'object' || !('id' in intent) ||
        !('key' in intent) || !validToken(intent.id) || !validToken(intent.key))) return fail(422,'invalid-creation')
    const id = intent && typeof intent === 'object' && 'id' in intent && validToken(intent.id) ? intent.id : newToken()
    const hostKey = intent && typeof intent === 'object' && 'key' in intent && validToken(intent.key) ? intent.key : newToken()
    const hostDigest = digest(id, hostKey, 'host')
    const hostTastes = data && typeof data === 'object' && 'hostTastes' in data ? data.hostTastes : undefined
    if (hostTastes !== undefined && typeof hostTastes !== 'boolean') return fail(422,'invalid-setup')
    const namesRequired = data && typeof data === 'object' && 'namesRequired' in data ? data.namesRequired : undefined
    if (namesRequired !== undefined && typeof namesRequired !== 'boolean') return fail(422,'invalid-setup')
    const rawName = data && typeof data === 'object' && 'participantName' in data ? data.participantName : undefined
    const name = normalizeParticipantName(rawName)
    if ((hostTastes && namesRequired && !name) || (rawName !== undefined && (!hostTastes || !name))) return fail(422,'invalid-name')
    const joined = hostTastes ? joinRoom(result.room,digest(id,hostKey,'host-taster')) : result
    if (!joined.ok) return fail(422,'invalid-setup')
    const expected = joined.room.setup
    const stageReadiness = data && typeof data === 'object' && 'stageReadiness' in data ? data.stageReadiness : undefined
    if (stageReadiness !== undefined && typeof stageReadiness !== 'boolean') return fail(422,'invalid-setup')
    const supportsReadiness = stageReadiness === true && expected.manualSteps?.length === 7
    const navigation = data && typeof data === 'object' && 'stageNavigation' in data ? data.stageNavigation : undefined
    if ((navigation !== undefined && typeof navigation !== 'boolean') || (navigation === true && !supportsReadiness)) return fail(422,'invalid-setup')
    const supportsNavigation = navigation === true
    const saved = await store.create(id, {
      kind:'brewmate-lobby-v1', hostDigest, hostTastesAtCreation:hostTastes === true,
      expiresAt:now() + ttl, workflow:joined.room,
      ...(namesRequired ? {namesRequired:true} : {}),
      ...(name ? {hostNameAtCreation:name,participantNames:{[digest(id,hostKey,'host-taster')]:name}} : {}),
      ...(supportsReadiness ? {stageReady:[]} : {}),
      ...(supportsNavigation ? {stageVisit:0} : {}),
    }, typeof hostAuthorized === 'string' ? hostAuthorized : undefined)
    if (saved) return { status:201, body:{ id, hostKey } }
    // A previous response may have been lost. Only the same private key and
    // immutable setup can recover the created room, never the invitation alone.
    if (intent) {
      const existing = asLobby((await store.read(id))?.state)
      if (existing && existing.expiresAt > now() &&
          timingSafeEqual(Buffer.from(existing.hostDigest,'hex'),Buffer.from(hostDigest,'hex')) &&
          Boolean(existing.hostTastesAtCreation) === Boolean(hostTastes) &&
          Boolean(existing.namesRequired) === Boolean(namesRequired) &&
          (existing.stageVisit !== undefined) === supportsNavigation &&
          ((existing.hostNameAtCreation ?? null) === name) &&
          existing.workflow.setup.method === expected.method && existing.workflow.setup.target === expected.target &&
          JSON.stringify(existing.workflow.setup.lots) === JSON.stringify(expected.lots))
        return {status:200,body:{id,hostKey}}
    }
    return fail(503, 'room-unavailable')
  }

  async function room(id: string, key: unknown, action: 'read' | 'join' | 'join-host' | 'start' | 'advance' | 'previous' | 'pause' | 'resume' | 'submit' | 'reveal' | 'ready' | 'cancel', data?: unknown, descriptiveClient = false, readinessClient = false, navigationClient = false) {
    if (!validToken(id)) return fail(404, 'room-not-found')
    if (!validToken(key)) return fail(403, 'key-required')
    for (let attempt = 0; attempt < 4; attempt++) {
      const row = await store.read(id)
      const state = asLobby(row?.state)
      const time = now()
      if (!row || !state || state.expiresAt <= time) return fail(404, 'room-not-found')
      const host = timingSafeEqual(Buffer.from(state.hostDigest, 'hex'), Buffer.from(digest(id, key, 'host'), 'hex'))
      const scoringId = digest(id,key,host ? 'host-taster' : 'guest')
      const actor = host
        ? { role:'host' as const }
        : { role:'participant' as const, memberId:scoringId }
      const descriptive = state.workflow.setup.method === 'sca-103-2024'
      const view = (current: LobbyRecord) => {
        const own = current.workflow.members.find(member => member.id === scoringId)
        const ownName = own && !current.cancelled && !current.revealed ? normalizeParticipantName(current.participantNames?.[scoringId]) : null
        const accepted = host || Boolean(own?.submitted)
        const stage = current.workflow.manualStage?.index
        const ready = current.stageReady
        const stageReadiness = !current.revealed && !current.cancelled && ready && (stage === 4 || stage === 5) ? {
          stageIndex:stage, ownReady: Boolean(own && ready.includes(own.id)),
          ...(own ? {ownNumber:current.workflow.members.indexOf(own)+1} : {}),
          ...(host ? {ready:current.workflow.members.filter(member => ready.includes(member.id)).length,
            people:current.workflow.members.map((member,index) => ({number:index+1,ready:ready.includes(member.id)}))} : {}),
        } : undefined
        const base = lobbyView(current.workflow, actor, current.revealedAt ?? current.cancelledAt ?? time)
        return {
          ...base,
          ...(current.stageVisit !== undefined && base.clock ? {clock:{...base.clock,stageVisit:current.stageVisit}} : {}),
          ...(current.stageVisit !== undefined ? {stageNavigation:true,canPrevious:host && !current.revealed && !current.cancelled && (stage ?? 0)>0 && current.workflow.timing?.pausedAt==null && !current.workflow.members.some(member=>member.submitted)} : {}),
          ...(current.revealed ? {revealed:true} : {}),
          ...(current.cancelled ? {cancelled:true} : {}),
          ...(stageReadiness ? {stageReadiness} : {}),
          canSubmit:!current.revealed && !current.cancelled && Boolean(own && !own.submitted) && roomSubmissionOpen(current.workflow),
          ...(ownName ? {ownParticipantName:ownName} : own && !current.cancelled && !current.revealed ? {ownNameMissing:true} : {}),
          ...(current.revealed && accepted ? {revealedRoster:current.workflow.members.map((member,index) => ({number:index+1, name:normalizeParticipantName(current.participantNames?.[member.id]), submitted:member.submitted}))} : {}),
          ...(host ? {joinedAsParticipant:Boolean(own),submitted:own?.submitted ?? false} : {}),
          ...(current.revealed && accepted
            ? descriptive ? { descriptiveResults:descriptiveRoomSummary(current.workflow.setup.lots,Object.values(current.descriptions ?? {})) } : {
                results:roomScoreSummary(current.workflow.setup.lots, Object.values(current.scores ?? {})),
                ...(host ? {participantResults:current.workflow.members.map((member,index) =>
                  participantScoreSummary(index+1,current.scores?.[member.id] ?? []))} : {}),
              }
            : {}),
        }
      }
      if (action === 'read') return { status:200, body:view(state) }
      if (state.cancelled) return action === 'cancel' && host ? {status:200,body:view(state)} : fail(409,'room-closed')

      // An older installed PWA must not consume a descriptive seat it cannot complete.
      if (action === 'join' && descriptive && !descriptiveClient) return fail(409,'descriptive-client-required')
      if (action === 'join' && state.stageReady && !readinessClient) return fail(409,'stage-readiness-client-required')
      const capable = state.stageVisit !== undefined
      if (capable && !navigationClient) return fail(409,'stage-navigation-client-required')
      const payload = data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string,unknown> : null
      const validVisit = !capable || (payload?.stageIndex === state.workflow.manualStage?.index && payload?.stageVisit === state.stageVisit)
      if (capable && ['advance','previous','ready','pause','resume','reveal'].includes(action) && !validVisit) return fail(409,'stale-stage')
      let next: LobbyRecord
      if (action === 'cancel') {
        if (!host) return fail(403,'host-required')
        if (state.revealed) return fail(409,'room-closed')
        const stopped = setRoomTimerPaused(state.workflow,true,time)
        next = {...state,cancelled:true,cancelledAt:time,workflow:stopped.ok ? stopped.room : state.workflow}
      } else if (action === 'join-host' || action === 'join') {
        if (host !== (action === 'join-host')) return fail(403,'host-required')
        const rawName = data && typeof data === 'object' && 'participantName' in data ? data.participantName : undefined
        const name = normalizeParticipantName(rawName)
        const previous = normalizeParticipantName(state.participantNames?.[scoringId])
        const member = state.workflow.members.find(person => person.id === scoringId)
        if (rawName !== undefined && !name) return fail(422,'invalid-name')
        if (previous && name && previous !== name) return fail(409,'name-already-set')
        if (!member && state.namesRequired && !name) return fail(422,'invalid-name')
        if (state.revealed) return member && (!name || name === previous) ? {status:200,body:view(state)} : fail(409,'room-closed')
        const result = joinRoom(state.workflow,scoringId)
        if (!result.ok) return fail(409,result.reason)
        if (result.room === state.workflow && (!name || previous)) return {status:200,body:view(state)}
        next = {...state,workflow:result.room,
          ...(name && !previous ? {participantNames:{...state.participantNames,[scoringId]:name}} : {})}
      } else if (action === 'ready') {
        if (state.revealed) return fail(409,'room-closed')
        const member = state.workflow.members.find(entry => entry.id === scoringId)
        if (!member || member.submitted) return fail(403,'participant-required')
        const stage = state.workflow.manualStage?.index
        if (!state.stageReady || (stage !== 4 && stage !== 5) ||
            !data || typeof data !== 'object' || !('stageIndex' in data) || data.stageIndex !== stage)
          return fail(409,'stale-stage')
        if (!('ready' in data) || typeof data.ready !== 'boolean') return fail(422,'invalid-readiness')
        if (data.ready === state.stageReady.includes(scoringId)) return {status:200,body:view(state)}
        next = {...state,stageReady:data.ready ? [...state.stageReady,scoringId] : state.stageReady.filter(memberId => memberId !== scoringId)}
      } else if (action === 'submit') {
        if (host && !state.workflow.members.some(member => member.id === scoringId)) return fail(403,'participant-required')
        if (!descriptive && state.workflow.setup.method !== 'sca-104-2024') return fail(422, 'method-not-supported')
        const count = state.workflow.setup.lots.length
        const write = <T>(parse:(unknown:unknown,n:number)=>T[]|null, existing:Record<string,T[]>|undefined,
            patch:(previous:Record<string,T[]>,workflow:RoomWorkflow)=>LobbyRecord) => {
          const cards = parse(capable ? payload?.cards : data,count)
          if (!cards) return fail(422,'invalid-ballot')
          const previous = existing?.[scoringId]
          if (previous) return JSON.stringify(parse(previous,count)) === JSON.stringify(cards)
            ? {status:200,body:view(state)}
            : fail(409,'already-submitted')
          if (state.revealed) return fail(409,'room-closed')
          if (!validVisit) return fail(409,'stale-stage')
          if (state.workflow.startedAt !== null && !roomSubmissionOpen(state.workflow)) return fail(409,'submission-not-open')
          const result = recordProgress(state.workflow,scoringId,cards.length,true)
          if (!result.ok) return fail(409,result.reason)
          return patch({...existing,[scoringId]:cards},result.room)
        }
        const change = descriptive
          ? write(parseDescriptiveBallots,state.descriptions,(descriptions,workflow) => ({...state,descriptions,workflow}))
          : write(parseRoomAffectiveCards,state.scores,(scores,workflow) => ({...state,scores,workflow}))
        if ('status' in change) return change
        next = change
      } else if (action === 'pause' || action === 'resume') {
        if (!host) return fail(403,'host-required')
        if (state.revealed) return fail(409,'room-closed')
        const result = setRoomTimerPaused(state.workflow,action === 'pause',time)
        if (!result.ok) return fail(409,result.reason)
        if (result.room === state.workflow) return {status:200,body:view(state)}
        next = {...state,workflow:result.room}
      } else if (action === 'advance' || action === 'previous') {
        if (!host) return fail(403,'host-required')
        if (state.revealed) return fail(409,'room-closed')
        const expected = data && typeof data === 'object' && 'stageIndex' in data ? data.stageIndex : null
        if (action === 'previous' && !capable) return fail(409,'stage-navigation-unsupported')
        if (capable && state.stageVisit === Number.MAX_SAFE_INTEGER) return fail(409,'stale-stage')
        const result = action === 'previous' ? previousRoomStage(state.workflow,expected,time) : advanceRoomStage(state.workflow,expected,time)
        if (!result.ok) return fail(409,result.reason)
        const stageReady = state.stageReady
        if (action === 'advance' && stageReady && (expected === 4 || expected === 5)) {
          const ready = state.workflow.members.filter(member => stageReady.includes(member.id)).length
          const confirmed = data && typeof data === 'object' && 'partialConfirmed' in data && data.partialConfirmed === true &&
            'expectedReady' in data && data.expectedReady === ready
          if (ready !== state.workflow.members.length && !confirmed) return fail(409,'stage-not-ready')
        }
        next = {...state,workflow:result.room,...(state.stageReady ? {stageReady:[]} : {}),...(state.stageVisit !== undefined ? {stageVisit:state.stageVisit+1} : {})}
      } else if (action === 'reveal') {
        if (!host) return fail(403, 'host-required')
        if (state.revealed) return {status:200,body:view(state)}
        const submitted = state.workflow.members.filter(member => member.submitted && (descriptive ? state.descriptions?.[member.id] : state.scores?.[member.id])).length
        const confirmed = data && typeof data === 'object' && 'partialConfirmed' in data && data.partialConfirmed === true
        const minimum = !descriptive && confirmed ? 1 : 2
        if (state.workflow.startedAt === null || submitted < minimum ||
            (submitted !== state.workflow.members.length && !confirmed)) return fail(409, 'not-all-submitted')
        const stopped = setRoomTimerPaused(state.workflow,true,time)
        next = {...state,revealed:true,revealedAt:time,workflow:stopped.ok ? stopped.room : state.workflow}
      } else {
        const expected = action === 'start' && data && typeof data === 'object' && 'expectedParticipants' in data
          ? data.expectedParticipants : undefined
        const result = actOnLobby(state.workflow, actor, action, time, expected)
        if (!result.ok) return fail(result.reason === 'forbidden' ? 403 : 409, result.reason)
        if (result.room === state.workflow) return {status:200,body:view(state)}
        next = {...state,workflow:result.room}
      }
      if (await store.replace(id, row.version, next)) return {status:200,body:view(next)}

    }
    return fail(503, 'room-busy')
  }
  return { create, room }
}
