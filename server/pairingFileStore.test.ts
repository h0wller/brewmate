import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPairingService } from './pairing'
import { createPairingFileStore } from './pairingFileStore'

const id = 'a'.repeat(32)
const hostKey = 'b'.repeat(32)
const qrKey = 'c'.repeat(32)
const guestKey = 'd'.repeat(32)
const otherGuest = 'e'.repeat(32)
const iso = (ms: number) => new Date(ms).toISOString()

/** Свежий одноразовый допуск на каждую публикацию (токены — только в тесте). */
const nextAdmission = (() => {
  let counter = 0
  return () => (++counter).toString(16).padStart(32, '0')
})()

/** Заполняет admissions-файл каталога digest'ами токенов 1..50. */
async function seedAdmissions(dir: string) {
  const admissions: Record<string, { usedAt: number | null }> = {}
  for (let n = 1; n <= 50; n++) {
    const token = n.toString(16).padStart(32, '0')
    admissions[createHash('sha256').update(token).digest('hex')] = { usedAt: null }
  }
  await writeFile(join(dir, '.admissions.json'), JSON.stringify(admissions), { mode: 0o600 })
}

/** Только файлы сессий, без служебных dot-файлов (admissions, temp). */
const sessionFiles = async (dir: string) => (await readdir(dir)).filter(name => !name.startsWith('.'))
const snapshot = (extra: Record<string, unknown> = {}) => ({
  recipes: [{ id: 'r1', title: 'V60', updatedAt: 1 }],
  sessions: [], beans: [], logs: [], grindChecks: [], dialInProfiles: [], photoProfiles: [],
  deleted: { old: 2 },
  ...extra,
})

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function fixture(options: { maxSessions?: number; maxBytes?: number } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'brewmate-pairing-'))
  dirs.push(dir)
  await seedAdmissions(dir)
  let clock = 1_000_000
  const now = () => clock
  const store = createPairingFileStore({ dir, now, ...options })
  const service = createPairingService({ store, now })
  /* Новый экземпляр сервиса и хранилища над тем же каталогом = перезапуск процесса. */
  const restart = () => createPairingService({ store: createPairingFileStore({ dir, now, ...options }), now })
  const publish = (api = service, sessionId = id) =>
    api.publish(hostKey, nextAdmission(), { id: sessionId, data: snapshot(), updated_at: iso(clock) })
  return { dir, store, service, restart, setTime: (value: number) => { clock = value }, publish, nextAdmission }
}

describe('pairing file store: durable relay sessions', () => {
  it('survives a service restart with the snapshot and deletion markers intact', async () => {
    const f = await fixture()
    expect((await f.publish()).status).toBe(201)
    const restarted = f.restart()
    const read = await restarted.read(id, hostKey)
    expect(read.status).toBe(200)
    expect(read.body).toMatchObject({ data: snapshot(), updatedAt: iso(1_000_000) })
    // Хост-ключ не лежит в файле открытым текстом.
    const raw = await readFile(join(f.dir, id + '.json'), 'utf8')
    expect(raw).not.toContain(hostKey)
    expect(raw).toContain('hostDigest')
  })

  it('keeps a one-time QR usable across a restart and then consumes it', async () => {
    const f = await fixture()
    await f.publish()
    expect((await f.service.issueQr(id, hostKey, { qrKey })).status).toBe(200)
    const afterQr = await readFile(join(f.dir, id + '.json'), 'utf8')
    expect(afterQr).not.toContain(qrKey)
    const restarted = f.restart()
    expect((await restarted.claim(id, { qrKey, guestKey })).status).toBe(200)
    const afterClaim = await readFile(join(f.dir, id + '.json'), 'utf8')
    expect(afterClaim).not.toContain(qrKey)
    expect(afterClaim).not.toContain(guestKey)
    expect((await restarted.claim(id, { qrKey, guestKey: otherGuest })).status).toBe(409)
    expect((await f.restart().read(id, guestKey)).status).toBe(200)
  })

  it('never overwrites an existing session file', async () => {
    const f = await fixture()
    expect((await f.publish()).status).toBe(201)
    // Идемпотентный повтор той же сессии не перезаписывает файл.
    expect((await f.publish()).status).toBe(201)
    // Изменённый payload той же сессии — конфликт без перезаписи.
    expect((await f.service.publish(hostKey, f.nextAdmission(), {
      id, data: snapshot({ recipes: [] }), updated_at: iso(1_000_000),
    })).status).toBe(409)
    expect(await sessionFiles(f.dir)).toEqual([id + '.json'])
  })

  it('keeps test directories isolated from each other', async () => {
    const a = await fixture()
    const b = await fixture()
    expect(a.dir).not.toBe(b.dir)
    await a.publish()
    expect(await sessionFiles(a.dir)).toEqual([id + '.json'])
    expect(await sessionFiles(b.dir)).toEqual([])
  })

  it('removes a corrupt or unfinished file once it is older than the retention window', async () => {
    const f = await fixture()
    const corrupt = join(f.dir, 'f'.repeat(32) + '.json')
    await writeFile(corrupt, 'not json')
    // Свежий повреждённый файл не трогаем: возможно, его ещё пишут.
    f.setTime(100_000_000)
    expect(await f.store.sweep()).toBe(0)
    expect(await sessionFiles(f.dir)).toContain('f'.repeat(32) + '.json')
    // Старше 24 часов — удаляем, иначе он лежал бы бессрочно.
    await utimes(corrupt, new Date(0), new Date(0))
    expect(await f.store.sweep()).toBe(1)
    expect(await sessionFiles(f.dir)).toEqual([])
  })

  it('sweeps temp leftovers but skips a corrupt session file without crashing', async () => {
    const f = await fixture()
    await f.publish()
    const temp = join(f.dir, `.${id}.${process.pid}.abcdef.tmp`)
    await writeFile(temp, 'partial')
    await utimes(temp, new Date(0), new Date(0))
    const corrupt = join(f.dir, 'f'.repeat(32) + '.json')
    await writeFile(corrupt, 'not json')
    f.setTime(100_000_000)
    // Истёкшая сессия и старый temp удалены; повреждённый файл оставлен и не бросил исключение.
    expect(await f.store.sweep()).toBe(2)
    expect((await sessionFiles(f.dir)).sort()).toEqual(['f'.repeat(32) + '.json'])
  })

  it('allows exactly one of two simultaneous claims with different keys', async () => {
    const f = await fixture()
    await f.publish()
    await f.service.issueQr(id, hostKey, { qrKey })
    const results = await Promise.all([
      f.service.claim(id, { qrKey, guestKey }),
      f.service.claim(id, { qrKey, guestKey: otherGuest }),
    ])
    expect(results.map(result => result.status).sort()).toEqual([200, 409])
    // Тот же гость после потери ответа получает идемпотентное подтверждение.
    const winner = results[0].status === 200 ? guestKey : otherGuest
    const again = await Promise.all([
      f.service.claim(id, { qrKey, guestKey: winner }),
      f.restart().claim(id, { qrKey, guestKey: winner }),
    ])
    expect(again.map(result => result.status)).toEqual([200, 200])
  })

  it('expires by TTL and sweeps the expired file from disk', async () => {
    const f = await fixture()
    await f.publish()
    await f.service.issueQr(id, hostKey, { qrKey })
    f.setTime(1_000_000 + 24 * 60 * 60_000)
    expect((await f.service.read(id, hostKey)).status).toBe(410)
    expect((await f.service.status(id, hostKey)).status).toBe(410)
    expect(await f.store.sweep()).toBe(1)
    expect(await sessionFiles(f.dir)).toEqual([])
  })

  it('persists guest and QR revocation across a restart', async () => {
    const f = await fixture()
    await f.publish()
    await f.service.issueQr(id, hostKey, { qrKey })
    await f.service.claim(id, { qrKey, guestKey })
    expect((await f.service.revoke(id, guestKey, { target: 'guest' })).status).toBe(200)
    const restarted = f.restart()
    expect((await restarted.read(id, guestKey)).status).toBe(403)
    expect((await restarted.status(id, hostKey)).body).toMatchObject({ guestRevoked: true, claimed: false })
    // Повтор отзыва после потери ответа идемпотентен и после перезапуска.
    expect((await restarted.revoke(id, guestKey, { target: 'guest' })).status).toBe(200)
    expect((await restarted.read(id, hostKey)).status).toBe(200)
  })

  it('enforces the total session quota atomically before writing another file', async () => {
    const f = await fixture({ maxSessions: 1 })
    const first = '1'.repeat(32)
    const second = '2'.repeat(32)
    const publish = (session: string) => f.service.publish(hostKey, f.nextAdmission(), { id: session, data: snapshot(), updated_at: iso(1_000_000) })
    const results = await Promise.all([publish(first), publish(second)])
    expect(results.map(result => result.status).sort()).toEqual([201, 429])
    expect(results.find(result => result.status === 429)).toEqual({ status: 429, body: { code: 'quota-exceeded' } })
    expect(await sessionFiles(f.dir)).toEqual([results[0].status === 201 ? first + '.json' : second + '.json'])
  })

  it('enforces total bytes across creates and updates without replacing the old row', async () => {
    const create = await fixture({ maxBytes: 1100 })
    const first = '1'.repeat(32)
    expect((await create.service.publish(hostKey, create.nextAdmission(), {
      id: first, data: snapshot({ pad: 'x'.repeat(300) }), updated_at: iso(1_000_000),
    })).status).toBe(201)
    expect(await create.service.publish(hostKey, create.nextAdmission(), {
      id: '2'.repeat(32), data: snapshot({ pad: 'x'.repeat(300) }), updated_at: iso(1_000_000),
    })).toEqual({ status: 429, body: { code: 'quota-exceeded' } })
    expect(await sessionFiles(create.dir)).toEqual([first + '.json'])

    const update = await fixture({ maxBytes: 1100 })
    const second = '2'.repeat(32)
    expect((await update.service.publish(hostKey, update.nextAdmission(), { id: first, data: snapshot(), updated_at: iso(1_000_000) })).status).toBe(201)
    expect((await update.service.publish(hostKey, update.nextAdmission(), { id: second, data: snapshot(), updated_at: iso(1_000_000) })).status).toBe(201)
    expect(await update.service.update(first, hostKey,
      { data: snapshot({ pad: 'y'.repeat(600) }), updated_at: iso(1_000_001) }, iso(1_000_000)))
      .toEqual({ status: 429, body: { code: 'quota-exceeded' } })
    expect((await update.service.read(first, hostKey)).body).toMatchObject({ data: snapshot(), updatedAt: iso(1_000_000) })
  })

  it('keeps CAS on finish so a repeated completion does not duplicate records', async () => {
    const f = await fixture()
    await f.publish()
    const before = await f.service.read(id, hostKey)
    const updatedAt = (before.body as { updatedAt: string }).updatedAt
    const nextData = snapshot({ recipes: [{ id: 'r1', title: 'V60', updatedAt: 1 }, { id: 'r2', title: 'Switch', updatedAt: 2 }] })
    const write = (api: ReturnType<typeof f.restart>, expected: string, at: string) =>
      api.update(id, hostKey, { data: nextData, updated_at: at }, expected)

    expect((await write(f.service, updatedAt, iso(1_000_001))).status).toBe(200)
    // Повтор с устаревшей версией не перезаписывает и не добавляет записи.
    expect((await write(f.restart(), updatedAt, iso(1_000_002))).status).toBe(409)
    const current = await f.restart().read(id, hostKey)
    const currentAt = (current.body as { updatedAt: string }).updatedAt
    expect((await write(f.restart(), currentAt, iso(1_000_003))).status).toBe(200)
    const final = await f.restart().read(id, hostKey)
    const recipes = (final.body as { data: { recipes: Array<{ id: string }> } }).data.recipes
    expect(recipes.map(item => item.id)).toEqual(['r1', 'r2'])
    expect(new Set(recipes.map(item => item.id)).size).toBe(2)
  })
})

describe('pairing file store: single-use admission at session creation', () => {
  it('refuses an unknown admission and does not burn it on a quota refusal', async () => {
    const f = await fixture({ maxSessions: 1 })
    const unknown = 'f'.repeat(32)
    expect((await f.service.publish(hostKey, unknown, { id, data: snapshot(), updated_at: iso(1_000_000) })).status).toBe(403)
    // Квота исчерпана первой сессией; второй допуск не сгорает при отказе.
    await f.publish()
    const second = '2'.repeat(32)
    const admission = f.nextAdmission()
    expect((await f.service.publish(hostKey, admission, { id: second, data: snapshot(), updated_at: iso(1_000_000) })).status).toBe(429)
    // После снятия лимита тот же допуск создаёт сессию.
    const store = createPairingFileStore({ dir: f.dir, now: () => 1_000_000, maxSessions: 32 })
    const service = createPairingService({ store, now: () => 1_000_000 })
    expect((await service.publish(hostKey, admission, { id: second, data: snapshot(), updated_at: iso(1_000_000) })).status).toBe(201)
  })

  it('lets exactly one of two concurrent creates with the same admission win', async () => {
    const f = await fixture()
    const admission = f.nextAdmission()
    const body = (sessionId: string) => ({ id: sessionId, data: snapshot(), updated_at: iso(1_000_000) })
    const results = await Promise.all([
      f.service.publish(hostKey, admission, body('c'.repeat(32))),
      f.service.publish(hostKey, admission, body('d'.repeat(32))),
    ])
    expect(results.map(result => result.status).sort()).toEqual([201, 403])
    expect(results.find(result => result.status === 403)?.body).toEqual({ code: 'admission-used' })
    expect(await sessionFiles(f.dir)).toHaveLength(1)
  })

  it('allows an idempotent replay of the same session but not a foreign host or payload', async () => {
    const f = await fixture()
    const admission = f.nextAdmission()
    const body = (data: object = snapshot()) => ({ id, data, updated_at: iso(1_000_000) })
    expect((await f.service.publish(hostKey, admission, body())).status).toBe(201)
    // Повтор после потерянного ответа — та же сессия, те же host-credentials и payload.
    expect((await f.service.publish(hostKey, admission, body())).status).toBe(201)
    // Другой host-ключ — общий конфликт; исходная сессия не изменилась.
    expect((await f.service.publish('f'.repeat(32), admission, body())).status).toBe(409)
    expect((await f.service.publish(hostKey, admission, body({ recipes: [] }))).status).toBe(409)
    expect((await f.service.read(id, hostKey)).body).toMatchObject({ data: snapshot() })
    expect(await sessionFiles(f.dir)).toEqual([id + '.json'])
  })
})
