import { formatRoute } from '../route'
import { safeRemove, safeWrite } from '../storageError'
import { pairErrorText } from './pairingMessages'
import type { SyncStore, SyncStoreError } from './sync'

/* Клиентская граница одноразового QR-обмена журналом.
   Merge/CAS не дублируется: обмен идёт через syncWithStore и эти адаптеры. */

export const PAIR_HOST_KEY = 'brewmate.pairing.host.v1'
const guestSlot = (id: string) => 'brewmate.pairing.guest.v1.' + id

export type PairHost = {
  id: string
  hostKey: string
  qrKey?: string
  qrExpiresAt?: number
  paired?: boolean
  revoked?: boolean
  revokedGuest?: boolean
}

export type PairCounts = {
  recipes: number
  beans: number
  logs: number
  sessions: number
  grindChecks: number
  dialInProfiles: number
  photoProfiles: number
  deleted: number
}

export const COUNT_LABELS: [keyof PairCounts, string][] = [
  ['recipes', 'Рецепты'],
  ['beans', 'Зерно'],
  ['logs', 'Заваривания'],
  ['sessions', 'Каппинги'],
  ['grindChecks', 'Замеры помола'],
  ['dialInProfiles', 'Dial-in-профили'],
  ['photoProfiles', 'Фото-профили'],
  ['deleted', 'Метки удалений'],
]

export const validPairToken = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{32}$/.test(s)

export const newPairKey = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')

/** Invite IDs/tokens live only in the hash fragment; servers never receive them in a URL. */
export function pairInviteUrl(origin: string, id: string, token: string): string {
  const url = new URL(origin)
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost'
  if (url.origin !== origin || (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')))
    throw new Error('Для QR-обмена нужен адрес BrewMate.')
  if (!validPairToken(id) || !validPairToken(token)) throw new Error('Неверный код QR-обмена.')
  return origin + '/' + formatRoute({ name: 'pair', id, token })
}

export function countData(d: {
  recipes: unknown[]; beans: unknown[]; logs: unknown[]; sessions: unknown[]
  grindChecks: unknown[]; dialInProfiles: unknown[]; photoProfiles: unknown[]; deleted: object
}): PairCounts {
  return {
    recipes: d.recipes.length,
    beans: d.beans.length,
    logs: d.logs.length,
    sessions: d.sessions.length,
    grindChecks: d.grindChecks.length,
    dialInProfiles: d.dialInProfiles.length,
    photoProfiles: d.photoProfiles.length,
    deleted: Object.keys(d.deleted).length,
  }
}

export function pairCountsFrom(raw: unknown): PairCounts {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const counts = {} as PairCounts
  for (const [key] of COUNT_LABELS) {
    const value = source[key]
    counts[key] = typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
  }
  return counts
}

export function loadPairHost(): PairHost | null {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(PAIR_HOST_KEY) ?? 'null')
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const h = parsed as Record<string, unknown>
    if (!validPairToken(h.id) || !validPairToken(h.hostKey)) return null
    return {
      id: h.id,
      hostKey: h.hostKey,
      ...(validPairToken(h.qrKey) ? { qrKey: h.qrKey } : {}),
      ...(typeof h.qrExpiresAt === 'number' && Number.isFinite(h.qrExpiresAt) ? { qrExpiresAt: h.qrExpiresAt } : {}),
      ...(h.paired === true ? { paired: true } : {}),
      ...(h.revoked === true ? { revoked: true } : {}),
      ...(h.revokedGuest === true ? { revokedGuest: true } : {}),
    }
  } catch { return null }
}

export function savePairHost(host: PairHost | null): boolean {
  if (!host) return safeRemove(localStorage, PAIR_HOST_KEY)
  // Only session credentials belong in durable client state. In particular,
  // never preserve a legacy/raw admission code supplied by a wider object.
  const { id, hostKey, qrKey, qrExpiresAt, paired, revoked, revokedGuest } = host
  return safeWrite(localStorage, PAIR_HOST_KEY, { id, hostKey, qrKey, qrExpiresAt, paired, revoked, revokedGuest })
}

export function loadPairGuestKey(id: string): string | null {
  if (!validPairToken(id)) return null
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(guestSlot(id)) ?? 'null')
    return validPairToken(saved) ? saved : null
  } catch { return null }
}

export function savePairGuestKey(id: string, key: string | null): boolean {
  return key
    ? safeWrite(localStorage, guestSlot(id), key)
    : safeRemove(localStorage, guestSlot(id))
}

export class PairNetworkError extends Error {}

export class PairRejectedError extends Error {
  readonly status: number
  readonly code: string | undefined
  constructor(status: number, code: string | undefined) {
    super(pairErrorText(status, code))
    this.status = status
    this.code = code
  }
}

type ApiResult = { status: number; body: Record<string, unknown> }

async function api(path: string, init: { method: 'GET' | 'POST' | 'PATCH'; key?: string; expected?: string; admission?: string; body?: unknown }): Promise<ApiResult> {
  const headers: Record<string, string> = {}
  if (init.key) headers.authorization = 'Bearer ' + init.key
  if (init.expected) headers['x-pair-expected-updated-at'] = init.expected
  if (init.admission) headers['x-pairing-admission'] = init.admission
  if (init.body !== undefined) headers['content-type'] = 'application/json'
  let response: Response
  try {
    response = await fetch('/api/pairing' + path, {
      method: init.method,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      cache: 'no-store',
      signal: AbortSignal.timeout(12_000),
    })
  } catch {
    throw new PairNetworkError('Нет связи с сервером обмена. Проверьте интернет и повторите — данные не потеряны.')
  }
  let parsed: unknown = null
  try { parsed = await response.json() } catch { /* non-JSON error boundary */ }
  const body = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  return { status: response.status, body }
}

function rejected(result: ApiResult): PairRejectedError {
  return new PairRejectedError(result.status, typeof result.body.code === 'string' ? result.body.code : undefined)
}

type Snapshot = { data: Record<string, unknown>; updatedAt: string }

function asSnapshot(body: Record<string, unknown>): Snapshot | null {
  const data = body.data
  const updatedAt = body.updatedAt
  if (!data || typeof data !== 'object' || Array.isArray(data) || typeof updatedAt !== 'string') return null
  return { data: data as Record<string, unknown>, updatedAt }
}

function markerFor(code: unknown): string {
  if (code === 'pair-not-found' || code === 'pair-expired') return 'SYNC_PAIR_NOT_FOUND'
  if (code === 'qr-expired') return 'SYNC_PAIR_QR_EXPIRED'
  if (code === 'snapshot-too-large') return 'SYNC_PAIR_TOO_LARGE'
  if (code === 'already-claimed') return 'SYNC_PAIR_CLAIMED'
  if (code === 'key-rejected' || code === 'access-revoked' || code === 'key-required' || code === 'host-required' || code === 'origin-rejected') {
    return 'SYNC_PAIR_REVOKED'
  }
  if (code === 'admission-required' || code === 'admission-used') return 'SYNC_PAIR_ADMISSION'
  return 'SYNC_PAIR_UNAVAILABLE'
}

function storeError(result: ApiResult): SyncStoreError {
  if (result.status === 409 && result.body.code === 'SYNC_CAS_CONFLICT') {
    return { code: 'P0001', message: 'SYNC_CAS_CONFLICT: версия сессии изменилась' }
  }
  return { message: markerFor(result.body.code) }
}

export function hostPairStore(id: string, key: string, admission?: string): SyncStore {
  return {
    async read() {
      const result = await api('/sessions/' + id, { method: 'GET', key })
      if (result.status === 404 && result.body.code === 'pair-not-found') return null
      if (result.status !== 200) throw rejected(result)
      const snapshot = asSnapshot(result.body)
      if (!snapshot) throw rejected(result)
      return snapshot
    },
    async insert(row) {
      const result = await api('/sessions', {
        method: 'POST', key, admission, body: { id: row.id, data: row.data, updated_at: row.updated_at },
      })
      if (result.status === 201) return { inserted: true }
      if (result.status === 409 && result.body.code === 'session-exists') {
        return { inserted: false, error: { code: '23505', message: 'duplicate session' } }
      }
      return { inserted: false, error: storeError(result) }
    },
    async update(row, expected) {
      const result = await api('/sessions/' + id, {
        method: 'PATCH', key, expected: expected ?? '', body: { data: row.data, updated_at: row.updated_at },
      })
      if (result.status === 200) return { updated: true }
      return { updated: false, error: storeError(result) }
    },
  }
}

export function guestPairStore(id: string, key: string): SyncStore {
  return {
    async read() {
      const result = await api('/sessions/' + id, { method: 'GET', key })
      if (result.status !== 200) throw rejected(result)
      const snapshot = asSnapshot(result.body)
      if (!snapshot) throw rejected(result)
      return snapshot
    },
    // Гость не создаёт строку: ошибка read — терминальная, не повод для insert.
    async insert() {
      return { inserted: false, error: { message: 'SYNC_PAIR_NOT_FOUND' } satisfies SyncStoreError }
    },
    async update(row, expected) {
      const result = await api('/sessions/' + id, {
        method: 'PATCH', key, expected: expected ?? '', body: { data: row.data, updated_at: row.updated_at },
      })
      if (result.status === 200) return { updated: true }
      return { updated: false, error: storeError(result) }
    },
  }
}

export async function issueQrPair(id: string, hostKey: string, qrKey: string): Promise<number> {
  const result = await api(`/sessions/${id}/qr`, { method: 'POST', key: hostKey, body: { qrKey } })
  if (result.status !== 200) throw rejected(result)
  const expiresAt = result.body.expiresAt
  if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) throw rejected(result)
  return expiresAt
}

export async function previewPair(id: string, qrKey: string): Promise<PairCounts> {
  const result = await api(`/sessions/${id}/preview`, { method: 'POST', body: { qrKey } })
  if (result.status !== 200) throw rejected(result)
  return pairCountsFrom(result.body.counts)
}

export async function claimPair(id: string, qrKey: string, guestKey: string): Promise<void> {
  const result = await api(`/sessions/${id}/claim`, { method: 'POST', body: { qrKey, guestKey } })
  if (result.status !== 200) throw rejected(result)
}

/** Гость подтверждает серверу, что его объединённый снимок уже сохранён. */
export async function pairDone(id: string, guestKey: string): Promise<void> {
  const result = await api(`/sessions/${id}/done`, { method: 'POST', key: guestKey })
  if (result.status !== 200) throw rejected(result)
}

export async function revokePair(id: string, hostKey: string, target: 'guest' | 'qr'): Promise<void> {
  const result = await api(`/sessions/${id}/revoke`, { method: 'POST', key: hostKey, body: { target } })
  if (result.status !== 200) throw rejected(result)
}

export type PairStatus = {
  claimed: boolean
  guestRevoked: boolean
  guestDone: boolean
  hasQr: boolean
  qrExpiresAt: number | null
  expiresAt: number
  counts: PairCounts
}

export async function pairStatus(id: string, hostKey: string): Promise<PairStatus> {
  const result = await api(`/sessions/${id}/status`, { method: 'GET', key: hostKey })
  if (result.status !== 200) throw rejected(result)
  const b = result.body
  return {
    claimed: b.claimed === true,
    guestRevoked: b.guestRevoked === true,
    guestDone: b.guestDone === true,
    hasQr: b.hasQr === true,
    qrExpiresAt: typeof b.qrExpiresAt === 'number' ? b.qrExpiresAt : null,
    expiresAt: typeof b.expiresAt === 'number' ? b.expiresAt : 0,
    counts: pairCountsFrom(b.counts),
  }
}
