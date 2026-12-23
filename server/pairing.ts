import { createHash, timingSafeEqual } from 'node:crypto'

/* Одноразовый QR-обмен журналом между двумя устройствами.
   Сервер хранит только digest ключей (как cuppingLobby), снимок и версию строки.
   Merge/CAS живёт на клиенте в syncWithStore; здесь только доступ, QR и CAS-проверка версии. */

export type PairingRecord = {
  kind: 'brewmate-pairing-v1'
  hostDigest: string
  guestDigest?: string
  guestRevoked?: boolean
  guestDoneAt?: number
  qr?: { digest: string; expiresAt: number; usedAt?: number }
  snapshot: Record<string, unknown>
  updatedAt: string
  createdAt: number
  expiresAt: number
}

type PairingRow = { version: number; state: unknown }
export type PairingStore = {
  read(id: string): Promise<PairingRow | null>
  /** Создание сессии атомарно с расходом одноразового допуска (токен в открытом виде не хранится). */
  create(id: string, state: PairingRecord, admission: string): Promise<boolean>
  replace(id: string, version: number, state: PairingRecord): Promise<boolean>
}

type Reply = { status: number; body: Record<string, unknown> }
const fail = (status: number, code: string): Reply => ({ status, body: { code } })

/** Общая квота хранилища исчерпана; HTTP-граница отвечает 429, а не 500. */
export class PairingQuotaError extends Error {}

/** Создание сессии требует одноразовый серверный допуск; отказ до расхода не сжигает его. */
export class PairingAdmissionError extends Error {
  readonly code: 'admission-required' | 'admission-used'
  constructor(code: 'admission-required' | 'admission-used') {
    super('pairing ' + code)
    this.code = code
  }
}

const validToken = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{32}$/.test(s)
const validDigest = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
const validIso = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(s) && Number.isFinite(Date.parse(s))
const validObject = (s: unknown): s is Record<string, unknown> => !!s && typeof s === 'object' && !Array.isArray(s)

const digest = (id: string, key: string, role: 'host' | 'guest' | 'qr') =>
  createHash('sha256').update(role + ':' + id + ':' + key).digest('hex')
const sameDigest = (stored: string, candidate: string) =>
  timingSafeEqual(Buffer.from(stored, 'hex'), Buffer.from(candidate, 'hex'))
const isHost = (state: PairingRecord, id: string, key: unknown) =>
  validToken(key) && sameDigest(state.hostDigest, digest(id, key, 'host'))
const isGuestIdentity = (state: PairingRecord, id: string, key: unknown) =>
  validToken(key) && Boolean(state.guestDigest) && sameDigest(state.guestDigest!, digest(id, key, 'guest'))
const isGuest = (state: PairingRecord, id: string, key: unknown) =>
  isGuestIdentity(state, id, key) && !state.guestRevoked
const isQr = (state: PairingRecord, id: string, key: string) =>
  Boolean(state.qr) && sameDigest(state.qr!.digest, digest(id, key, 'qr'))

function asPairing(state: unknown): PairingRecord | null {
  if (!validObject(state)) return null
  if (state.kind !== 'brewmate-pairing-v1' || !validDigest(state.hostDigest) || !validIso(state.updatedAt) ||
      !Number.isSafeInteger(state.createdAt) || !Number.isSafeInteger(state.expiresAt) ||
      !validObject(state.snapshot)) return null
  if (state.guestDigest !== undefined && !validDigest(state.guestDigest)) return null
  if (state.guestDoneAt !== undefined && !Number.isSafeInteger(state.guestDoneAt)) return null
  if (state.qr !== undefined) {
    if (!validObject(state.qr) || !validDigest(state.qr.digest) || !Number.isSafeInteger(state.qr.expiresAt)) return null
    if (state.qr.usedAt !== undefined && !Number.isSafeInteger(state.qr.usedAt)) return null
  }
  return state as unknown as PairingRecord
}

const COUNT_SECTIONS = ['recipes', 'beans', 'logs', 'sessions', 'grindChecks', 'dialInProfiles', 'photoProfiles'] as const

export function snapshotCounts(snapshot: Record<string, unknown>): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const key of COUNT_SECTIONS) {
    counts[key] = Array.isArray(snapshot[key]) ? (snapshot[key] as unknown[]).length : 0
  }
  counts.deleted = validObject(snapshot.deleted) ? Object.keys(snapshot.deleted).length : 0
  return counts
}

export function createPairingService({
  store, now = Date.now, qrTtlMs = 10 * 60_000, sessionTtlMs = 24 * 60 * 60_000,
  maxSnapshotBytes = 8 * 1024 * 1024,
}: {
  store: PairingStore
  now?: () => number
  qrTtlMs?: number
  sessionTtlMs?: number
  maxSnapshotBytes?: number
}) {
  async function mutate(
    id: string,
    fn: (state: PairingRecord, time: number) => { reply: Reply; state?: never } | { reply: Reply; state: PairingRecord },
  ): Promise<Reply> {
    for (let attempt = 0; attempt < 4; attempt++) {
      const row = await store.read(id)
      const state = asPairing(row?.state)
      if (!row || !state) return fail(404, 'pair-not-found')
      const time = now()
      if (state.expiresAt <= time) return fail(410, 'pair-expired')
      const outcome = fn(state, time)
      if (!outcome.state) return outcome.reply
      try {
        if (await store.replace(id, row.version, outcome.state)) return outcome.reply
      } catch (error) {
        if (error instanceof PairingQuotaError) return fail(429, 'quota-exceeded')
        throw error
      }
    }
    return fail(503, 'pair-busy')
  }

  async function publish(hostKey: unknown, admissionKey: unknown, data: unknown): Promise<Reply> {
    if (!validToken(hostKey)) return fail(403, 'key-required')
    if (!validToken(admissionKey)) return fail(403, 'admission-required')
    if (!validObject(data)) return fail(422, 'invalid-snapshot')
    const id = data.id
    if (!validToken(id)) return fail(422, 'invalid-session')
    if (!validObject(data.data) || !validIso(data.updated_at)) return fail(422, 'invalid-snapshot')
    if (Buffer.byteLength(JSON.stringify(data.data)) > maxSnapshotBytes) return fail(413, 'snapshot-too-large')
    const time = now()
    const state: PairingRecord = {
      kind: 'brewmate-pairing-v1',
      hostDigest: digest(id, hostKey, 'host'),
      snapshot: structuredClone(data.data),
      updatedAt: data.updated_at,
      createdAt: time,
      expiresAt: time + sessionTtlMs,
    }
    try {
      if (!(await store.create(id, state, admissionKey))) return fail(409, 'session-exists')
    } catch (error) {
      if (error instanceof PairingQuotaError) return fail(429, 'quota-exceeded')
      if (error instanceof PairingAdmissionError) return fail(403, error.code)
      throw error
    }
    return { status: 201, body: { id } }
  }

  async function read(id: string, key: unknown): Promise<Reply> {
    if (!validToken(id)) return fail(404, 'pair-not-found')
    if (!validToken(key)) return fail(403, 'key-required')
    const row = await store.read(id)
    const state = asPairing(row?.state)
    if (!row || !state) return fail(404, 'pair-not-found')
    if (state.expiresAt <= now()) return fail(410, 'pair-expired')
    if (!isHost(state, id, key) && !isGuest(state, id, key)) return fail(403, 'key-rejected')
    return { status: 200, body: { data: state.snapshot, updatedAt: state.updatedAt } }
  }

  async function update(id: string, key: unknown, data: unknown, expected: string | null): Promise<Reply> {
    if (!validToken(id)) return fail(404, 'pair-not-found')
    if (!validToken(key)) return fail(403, 'key-required')
    if (!validIso(expected)) return fail(422, 'expected-required')
    if (!validObject(data) || !validObject(data.data) || !validIso(data.updated_at)) return fail(422, 'invalid-snapshot')
    const snapshot = data.data
    const updatedAt = data.updated_at
    if (Buffer.byteLength(JSON.stringify(snapshot)) > maxSnapshotBytes) return fail(413, 'snapshot-too-large')
    return mutate(id, state => {
      if (!isHost(state, id, key) && !isGuest(state, id, key)) return { reply: fail(403, 'key-rejected') }
      if (state.updatedAt !== expected) return { reply: fail(409, 'SYNC_CAS_CONFLICT') }
      if (!(Date.parse(updatedAt) > Date.parse(state.updatedAt))) return { reply: fail(409, 'SYNC_CAS_CONFLICT') }
      const next = structuredClone(state)
      next.snapshot = structuredClone(snapshot)
      next.updatedAt = updatedAt
      return { state: next, reply: { status: 200, body: { updated: true } } }
    })
  }

  async function issueQr(id: string, hostKey: unknown, data: unknown): Promise<Reply> {
    if (!validToken(id)) return fail(404, 'pair-not-found')
    if (!validToken(hostKey)) return fail(403, 'host-required')
    const qrKey = validObject(data) ? data.qrKey : undefined
    if (!validToken(qrKey)) return fail(422, 'invalid-qr')
    return mutate(id, (state, time) => {
      if (!isHost(state, id, hostKey)) return { reply: fail(403, 'host-required') }
      const qrDigest = digest(id, qrKey, 'qr')
      const current = state.qr
      if (current && !current.usedAt && current.expiresAt > time && sameDigest(current.digest, qrDigest)) {
        return { reply: { status: 200, body: { expiresAt: current.expiresAt } } }
      }
      if (state.guestDigest && !state.guestRevoked) return { reply: fail(409, 'already-claimed') }
      const next = structuredClone(state)
      // Старый отозванный ключ не должен снова стать активным после выдачи нового QR.
      delete next.guestRevoked
      delete next.guestDigest
      delete next.guestDoneAt
      next.qr = { digest: qrDigest, expiresAt: time + qrTtlMs }
      return { state: next, reply: { status: 200, body: { expiresAt: next.qr.expiresAt } } }
    })
  }

  function qrAccess(state: PairingRecord, id: string, qrKey: unknown, time: number): Reply | null {
    if (!validToken(qrKey) || !isQr(state, id, qrKey)) return fail(403, 'qr-rejected')
    if (state.qr!.usedAt !== undefined) return fail(409, 'qr-used')
    if (state.qr!.expiresAt <= time) return fail(410, 'qr-expired')
    return null
  }

  async function preview(id: string, data: unknown): Promise<Reply> {
    if (!validToken(id)) return fail(404, 'pair-not-found')
    const qrKey = validObject(data) ? data.qrKey : undefined
    const row = await store.read(id)
    const state = asPairing(row?.state)
    if (!row || !state) return fail(404, 'pair-not-found')
    const time = now()
    if (state.expiresAt <= time) return fail(410, 'pair-expired')
    const denied = qrAccess(state, id, qrKey, time)
    if (denied) return denied
    // До подтверждения отдаём только состав: сам снимок выдаётся после claim.
    return { status: 200, body: { counts: snapshotCounts(state.snapshot) } }
  }

  async function claim(id: string, data: unknown): Promise<Reply> {
    if (!validToken(id)) return fail(404, 'pair-not-found')
    const qrKey = validObject(data) ? data.qrKey : undefined
    const guestKey = validObject(data) ? data.guestKey : undefined
    if (!validToken(qrKey) || !validToken(guestKey)) return fail(422, 'invalid-claim')
    return mutate(id, (state, time) => {
      if (!isQr(state, id, qrKey)) return { reply: fail(403, 'qr-rejected') }
      const guestDigest = digest(id, guestKey, 'guest')
      if (state.qr!.usedAt !== undefined) {
        if (state.guestDigest && !state.guestRevoked && sameDigest(state.guestDigest, guestDigest)) {
          return { reply: { status: 200, body: { claimed: true } } }
        }
        return { reply: fail(409, 'qr-used') }
      }
      if (state.qr!.expiresAt <= time) return { reply: fail(410, 'qr-expired') }
      const next = structuredClone(state)
      next.qr = { ...next.qr!, usedAt: time }
      next.guestDigest = guestDigest
      delete next.guestRevoked
      delete next.guestDoneAt
      return { state: next, reply: { status: 200, body: { claimed: true } } }
    })
  }

  /* Гость подтверждает, что его объединённый снимок уже сохранён на сервере.
     Хост не объявляет подключение завершённым раньше этого маркера. */
  async function done(id: string, key: unknown): Promise<Reply> {
    if (!validToken(id)) return fail(404, 'pair-not-found')
    if (!validToken(key)) return fail(403, 'key-required')
    return mutate(id, (state, time) => {
      if (!isGuest(state, id, key)) return { reply: fail(403, 'key-rejected') }
      if (state.guestDoneAt !== undefined) return { reply: { status: 200, body: { done: true } } }
      const next = structuredClone(state)
      next.guestDoneAt = time
      return { state: next, reply: { status: 200, body: { done: true } } }
    })
  }

  async function revoke(id: string, credential: unknown, data: unknown): Promise<Reply> {
    if (!validToken(id)) return fail(404, 'pair-not-found')
    if (!validToken(credential)) return fail(403, 'host-required')
    const target = validObject(data) ? data.target : undefined
    if (target !== 'guest' && target !== 'qr') return fail(422, 'invalid-target')
    return mutate(id, state => {
      const host = isHost(state, id, credential)
      const selfGuest = target === 'guest' && isGuestIdentity(state, id, credential)
      if (!host && !selfGuest) return { reply: fail(403, 'host-required') }
      if (target === 'qr' && !host) return { reply: fail(403, 'host-required') }
      const next = structuredClone(state)
      if (target === 'guest') {
        // Digest остаётся для идемпотентного повтора отзыва после потери ответа.
        next.guestRevoked = true
        delete next.qr
      } else {
        delete next.qr
      }
      return { state: next, reply: { status: 200, body: { revoked: true } } }
    })
  }

  async function status(id: string, hostKey: unknown): Promise<Reply> {
    if (!validToken(id)) return fail(404, 'pair-not-found')
    if (!validToken(hostKey)) return fail(403, 'host-required')
    const row = await store.read(id)
    const state = asPairing(row?.state)
    if (!row || !state) return fail(404, 'pair-not-found')
    const time = now()
    if (state.expiresAt <= time) return fail(410, 'pair-expired')
    if (!isHost(state, id, hostKey)) return fail(403, 'host-required')
    const qrActive = Boolean(state.qr && state.qr.usedAt === undefined && state.qr.expiresAt > time)
    return {
      status: 200,
      body: {
        claimed: Boolean(state.guestDigest && !state.guestRevoked),
        guestRevoked: state.guestRevoked === true,
        guestDone: Boolean(state.guestDigest && !state.guestRevoked && state.guestDoneAt !== undefined),
        hasQr: qrActive,
        qrExpiresAt: qrActive ? state.qr!.expiresAt : null,
        expiresAt: state.expiresAt,
        counts: snapshotCounts(state.snapshot),
      },
    }
  }

  return { publish, read, update, issueQr, preview, claim, done, revoke, status }
}
