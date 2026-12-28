type HostRoomMethod = 'sca-103-2024' | 'sca-104-2024'
type LegacyDraft = { method:HostRoomMethod; lots:string[]; target:string; hostTastes:boolean; participantName:string }
export type HostProvider = 'google' | 'custom:telegram'
export const hostProviderLabel = (provider:HostProvider) => provider === 'google' ? 'Google' : 'Telegram'
type ReturnContext = { provider:HostProvider; startedAt:number; method:HostRoomMethod; previousDraft?:true }
type Pending = ReturnContext & ({phase:'outbound';project:string} | {phase:'returning'})
type Arrival = { pending?:Pending; draft?:LegacyDraft; code?:string; message?:string }
const pendingKey = 'bm-room-host-oauth-pending'
const scopedPrefix = pendingKey + ':'
const marker = 'bm_room_host'
const ttl = 15 * 60_000
const interrupted = (provider?:HostProvider) => provider ? 'Вход через '+hostProviderLabel(provider)+' не завершён. Попробуйте ещё раз.' : 'Вход не завершён. Попробуйте ещё раз.'
const draftLost = 'Прежний черновик недоступен. Заполните данные комнаты заново после входа.'
const validMethod = (value:unknown):value is HostRoomMethod => value === 'sca-103-2024' || value === 'sca-104-2024'
// Only a public project identifier, never arbitrary callback URLs or form text.
const publicProject = (value:unknown):value is string => typeof value === 'string' &&
  (/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(value) || /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(value))

function legacyDraft(p:unknown):LegacyDraft|undefined {
  if (!p || typeof p !== 'object') return
  const d = p as Record<string,unknown>
  if (!validMethod(d.method) || !Array.isArray(d.lots) || d.lots.length < 1 || d.lots.length > 12 ||
      !d.lots.every((v:unknown)=>typeof v==='string' && v.length<=80) ||
      typeof d.target !== 'string' || !/^\d{0,3}$/.test(d.target) || typeof d.hostTastes !== 'boolean' ||
      typeof d.participantName !== 'string' || d.participantName.length>80) return
  return {method:d.method,lots:d.lots,target:d.target,hostTastes:d.hostTastes,participantName:d.participantName}
}

function readPending(raw:string|null, now:number, scopedProject?:string):{pending?:Pending;draft?:LegacyDraft;previousDraft:boolean;needsMigration:boolean} {
  const empty = {previousDraft:false,needsMigration:false}
  try {
    const p = JSON.parse(raw ?? 'null')
    if (!p || typeof p !== 'object') return empty
    // New outbound markers are scoped by the public project namespace and
    // have a closed scalar schema. Legacy data is accepted only at the old key.
    if (scopedProject !== undefined && (!publicProject(scopedProject) || p.phase !== 'outbound' ||
        Object.keys(p).some(key=>!['provider','startedAt','phase','method'].includes(key)))) return empty
    const hasDraft = Object.hasOwn(p,'draft')
    const previousDraft = hasDraft || p.previousDraft === true
    const invalid = {previousDraft,needsMigration:hasDraft}
    // Prior Google-only builds wrote no provider. All new flows bind it.
    const provider = p.provider === undefined && hasDraft ? 'google' : p.provider
    if ((provider !== 'google' && provider !== 'custom:telegram') ||
        typeof p.startedAt !== 'number' || !Number.isFinite(p.startedAt) ||
        p.startedAt > now || now-p.startedAt > ttl || !['outbound','returning'].includes(p.phase)) return invalid
    const outboundProject = scopedProject ?? p.project
    if (p.phase === 'outbound' && !publicProject(outboundProject)) return invalid
    const draft = legacyDraft(p.draft)
    const method = hasDraft ? draft?.method : p.method
    if (!validMethod(method)) return invalid
    const common:ReturnContext = {provider,startedAt:p.startedAt,method,...(previousDraft?{previousDraft:true}:{})}
    const pending:Pending = p.phase === 'outbound' ? {...common,project:outboundProject,phase:'outbound'} : {...common,phase:'returning'}
    const allowed = pending.phase === 'outbound' ? ['project','provider','startedAt','phase','method','previousDraft'] : ['provider','startedAt','phase','method','previousDraft']
    return {pending,draft,previousDraft,needsMigration:hasDraft || Object.keys(p).some(key=>!allowed.includes(key))}
  } catch { return empty }
}

/** Fixed app callback: no caller-supplied return route or arbitrary redirect. */
export const hostOAuthRedirect = (origin:string) => origin + '/?' + marker + '=1'
export function inspectHostOAuthReturn(url:URL, raw:string|null, now:number, scopedProject?:string):Arrival|undefined {
  const {pending,draft,previousDraft} = readPending(raw,now,scopedProject)
  const marked = url.pathname === '/' && url.searchParams.has(marker)
  const message = interrupted(pending?.provider) + (previousDraft && !draft ? ' '+draftLost : '')
  if (!marked) {
    // Reload/back after a return was consumed: never replay the authorization code.
    return (url.pathname === '/' && url.hash === '#/cupping' && (pending || previousDraft)) ? {pending,draft,message} : undefined
  }
  const codes = url.searchParams.getAll('code')
  const valid = pending?.phase === 'outbound' && url.searchParams.getAll(marker).length===1 &&
    url.searchParams.get(marker)==='1' && codes.length===1 && /^[A-Za-z0-9._~-]{1,2048}$/.test(codes[0]) &&
    url.searchParams.size===2 && !url.hash
  return valid ? {pending,...(draft?{draft}:{}),code:codes[0],...(previousDraft&&!draft?{message:draftLost}:{})} : {pending,draft,message}
}

// Outbound context is scoped by the validated public project, like the SDK's
// own per-project namespace. The value carries no project, identity or draft.
// The unscoped key is reserved for old records and interruption-only markers.
function ownedPendingKeys() {
  const keys:string[]=[]
  for(let i=0;i<sessionStorage.length;i++) {
    const key=sessionStorage.key(i)
    if (key === pendingKey || key?.startsWith(scopedPrefix)) keys.push(key)
  }
  return keys
}
function clearPendingStrict() {
  for(const key of ownedPendingKeys()) sessionStorage.removeItem(key)
  if(ownedPendingKeys().length) throw new Error('Pending room login could not be cleared.')
}

let arrival:Arrival|undefined
export function captureHostOAuthReturn() {
  const url = new URL(location.href)
  const marked = url.pathname === '/' && url.searchParams.has(marker)
  let keys:string[]=[]
  let raw:string|null = null
  let scopedProject:string|undefined
  try {
    keys=ownedPendingKeys()
    if(keys.length===1) {
      raw=sessionStorage.getItem(keys[0])
      scopedProject=keys[0].startsWith(scopedPrefix) ? keys[0].slice(scopedPrefix.length) : undefined
    } else if (keys.length>1 && keys.includes(pendingKey)) {
      // Only a legacy unscoped record may recover prior text; conflicting
      // contexts never authorize a code exchange.
      raw=sessionStorage.getItem(pendingKey)
    }
  } catch { /* blocked storage means no pending authorization */ }
  const now=Date.now()
  const read = readPending(raw,now,scopedProject)
  if (keys.length>1) {
    arrival = (marked || url.pathname === '/' && url.hash === '#/cupping' || read.previousDraft) ? {
      pending:read.previousDraft ? read.pending : undefined,draft:read.draft,
      message:interrupted() + (read.previousDraft && !read.draft ? ' '+draftLost : ''),
    } : undefined
    if(marked) history.replaceState(history.state,'','/#/cupping')
    try {
      clearPendingStrict()
      if (read.previousDraft && read.pending) storeReturning(read.pending)
    } catch { clearHostOAuth() }
    return
  }
  arrival = inspectHostOAuthReturn(url,raw,now,scopedProject)
  if (!arrival) {
    // A boot on an ordinary route can still precede a host visit in this
    // document. Recover valid legacy text once in memory, never in storage.
    // A later reload has only the nonpersonal marker and a truthful loss notice.
    if (read.previousDraft) arrival = {
      pending:read.pending,draft:read.draft,
      message:interrupted(read.pending?.provider) + (read.draft ? '' : ' '+draftLost),
    }
    if (keys.length>0 && !read.pending) clearHostOAuth()
    else if (read.pending && read.needsMigration) {
      try { clearPendingStrict();storeReturning(read.pending) } catch { clearHostOAuth() }
    }
    return
  }
  // Remove code/error/fragment before rendering or loading the auth client.
  if (marked) history.replaceState(history.state,'','/#/cupping')
  try {
    // Consume every owned marker before recording the interruption context.
    // If removal or the new marker fails, never attempt the asynchronous exchange.
    clearPendingStrict()
    if (arrival.code && arrival.pending) storeReturning(arrival.pending)
  } catch {
    arrival = {pending:arrival.pending,draft:arrival.draft,message:interrupted(arrival.pending?.provider)}
    clearHostOAuth()
  }
}
export function hostOAuthArrival() {
  return arrival ? {method:arrival.pending?.method,draft:arrival.draft,provider:arrival.pending?.provider,waiting:!!arrival.code,message:arrival.message} : undefined
}
/** The mounted host screen owns any recovered form state after the callback. */
export function releaseHostOAuthArrival() { arrival=undefined }
export function prepareHostOAuth(project:string,provider:HostProvider,method:HostRoomMethod) {
  if (!publicProject(project) || !validMethod(method) || (provider !== 'google' && provider !== 'custom:telegram')) throw new Error('Invalid room login context.')
  clearPendingStrict()
  const selectedProvider = provider === 'custom:telegram' ? 'custom:telegram' : 'google'
  const selectedMethod = method === 'sca-103-2024' ? 'sca-103-2024' : 'sca-104-2024'
  sessionStorage.setItem(scopedPrefix+project,JSON.stringify({provider:selectedProvider,startedAt:Date.now(),method:selectedMethod,phase:'outbound'}))
}
function storeReturning(context:ReturnContext) {
  // The return marker is regenerated from constants; it cannot authorize an
  // exchange and does not carry the project or any value read from a form.
  // The original project binding remains in the single in-memory Arrival.
  const provider = context.provider === 'custom:telegram' ? 'custom:telegram' : 'google'
  const method = context.method === 'sca-103-2024' ? 'sca-103-2024' : 'sca-104-2024'
  sessionStorage.setItem(pendingKey,JSON.stringify({provider,startedAt:Date.now(),method,phase:'returning',...(context.previousDraft?{previousDraft:true}:{})}))
}
export function clearHostOAuth() {
  try { clearPendingStrict() } catch { /* fail closed */ }
}
export function discardHostOAuthReturn() {
  if (arrival) arrival = {pending:arrival.pending,draft:arrival.draft,message:interrupted(arrival.pending?.provider)}
  clearHostOAuth()
}
export function takeHostOAuthCode(project:string) {
  const current = arrival
  arrival = current ? {pending:current.pending,draft:current.draft,message:current.message} : undefined
  if (!current?.code || current.pending?.phase !== 'outbound' || current.pending.project !== project || current.pending.startedAt+ttl<Date.now()) return
  return {code:current.code,provider:current.pending.provider}
}
