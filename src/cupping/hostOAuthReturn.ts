import type { RoomMethod } from './roomWorkflow'

export type HostOAuthDraft = { method:RoomMethod; lots:string[]; target:string; hostTastes:boolean; participantName:string }
export type HostProvider = 'google' | 'custom:telegram'
export const hostProviderLabel = (provider:HostProvider) => provider === 'google' ? 'Google' : 'Telegram'
type Pending = { project:string; provider:HostProvider; startedAt:number; phase:'outbound'|'returning'; draft:HostOAuthDraft }
type Arrival = { pending?:Pending; code?:string; message?:string }
const pendingKey = 'bm-room-host-oauth-pending'
const marker = 'bm_room_host'
const ttl = 15 * 60_000
const interrupted = (provider?:HostProvider) => provider ? 'Вход через '+hostProviderLabel(provider)+' не завершён. Попробуйте ещё раз.' : 'Вход не завершён. Попробуйте ещё раз.'

function pendingValue(raw:string|null, now:number):Pending|undefined {
  try {
    const p = JSON.parse(raw ?? 'null')
    const d = p?.draft
    // Prior Google-only builds wrote no provider. All new flows bind it.
    const provider = p?.provider === undefined ? 'google' : p.provider
    if (!p || (provider !== 'google' && provider !== 'custom:telegram') || typeof p.project !== 'string' || typeof p.startedAt !== 'number' || !Number.isFinite(p.startedAt) ||
        p.startedAt > now || now-p.startedAt > ttl || !['outbound','returning'].includes(p.phase) ||
        !d || !['sca-103-2024','sca-104-2024'].includes(d.method) || !Array.isArray(d.lots) ||
        d.lots.length < 1 || d.lots.length > 12 || !d.lots.every((v:unknown)=>typeof v==='string' && v.length<=80) ||
        typeof d.target !== 'string' || !/^\d{0,3}$/.test(d.target) || typeof d.hostTastes !== 'boolean' ||
        typeof d.participantName !== 'string' || d.participantName.length>80) return
    return {project:p.project,provider,startedAt:p.startedAt,phase:p.phase,draft:{method:d.method,lots:d.lots,target:d.target,hostTastes:d.hostTastes,participantName:d.participantName}}
  } catch { return }
}

/** Fixed app callback: no caller-supplied return route or arbitrary redirect. */
export const hostOAuthRedirect = (origin:string) => origin + '/?' + marker + '=1'
export function inspectHostOAuthReturn(url:URL, raw:string|null, now:number):Arrival|undefined {
  const pending = pendingValue(raw,now)
  const marked = url.pathname === '/' && url.searchParams.has(marker)
  if (!marked) {
    // Reload/back after a return was consumed: never replay the authorization
    // code. Restore only the local room draft, not any credential.
    return (url.pathname === '/' && url.hash === '#/cupping' && pending) ? {pending,message:interrupted(pending.provider)} : undefined
  }
  const codes = url.searchParams.getAll('code')
  const valid = pending?.phase === 'outbound' && url.searchParams.getAll(marker).length===1 &&
    url.searchParams.get(marker)==='1' && codes.length===1 && /^[A-Za-z0-9._~-]{1,2048}$/.test(codes[0]) &&
    url.searchParams.size===2 && !url.hash
  return valid ? {pending,code:codes[0]} : {pending,message:interrupted(pending?.provider)}
}

let arrival:Arrival|undefined
export function captureHostOAuthReturn() {
  const url = new URL(location.href)
  let raw:string|null = null
  try { raw = sessionStorage.getItem(pendingKey) } catch { /* blocked storage means no pending authorization */ }
  arrival = inspectHostOAuthReturn(url,raw,Date.now())
  if (!arrival) {
    if (raw !== null && !pendingValue(raw,Date.now())) clearHostOAuth()
    return
  }
  // Remove code/error/fragment before rendering or loading the auth client.
  if (url.pathname === '/' && url.searchParams.has(marker)) history.replaceState(history.state,'','/#/cupping')
  try {
    if (arrival.code && arrival.pending) storePending(arrival.pending,'returning')
    else sessionStorage.removeItem(pendingKey)
  } catch { arrival = {pending:arrival.pending,message:interrupted(arrival.pending?.provider)} }
}
export function hostOAuthArrival() {
  return arrival ? {draft:arrival.pending?.draft,provider:arrival.pending?.provider,waiting:!!arrival.code,message:arrival.message} : undefined
}
export function prepareHostOAuth(project:string,provider:HostProvider,draft:HostOAuthDraft) {
  storePending({project,provider,startedAt:Date.now(),draft},'outbound')
}
function storePending({project,provider,startedAt,draft}:Omit<Pending,'phase'>,phase:Pending['phase']) {
  // Only recoverable form fields cross the redirect, never the callback or runtime extras.
  const {method,lots,target,hostTastes,participantName} = draft
  const raw = JSON.stringify({project,provider,startedAt,phase,draft:{method,lots,target,hostTastes,participantName}})
  const pending = pendingValue(raw,Date.now())
  if (!pending) throw new Error('Invalid room draft.')
  sessionStorage.setItem(pendingKey,JSON.stringify(pending))
}
export function clearHostOAuth() {
  try { sessionStorage.removeItem(pendingKey) } catch { /* fail closed */ }
}
export function discardHostOAuthReturn() {
  if (arrival) arrival = {pending:arrival.pending,message:interrupted(arrival.pending?.provider)}
  clearHostOAuth()
}
export function takeHostOAuthCode(project:string) {
  const current = arrival
  arrival = current ? {pending:current.pending,message:current.message} : undefined
  if (!current?.code || current.pending?.project !== project || current.pending.startedAt+ttl<Date.now()) return
  return {code:current.code,provider:current.pending.provider}
}
