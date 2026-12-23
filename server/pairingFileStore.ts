import { createHash, randomBytes } from 'node:crypto'
import { link, mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PairingRecord, PairingStore } from './pairing.js'
import { PairingAdmissionError, PairingQuotaError } from './pairing.js'

/* Файловое хранилище relay-сессий: одна сессия — один JSON-файл, данные переживают
   перезапуск процесса. `replace` пишет через temp + rename, `create` — эксклюзивно
   `wx` без перезаписи; версия строки даёт CAS, общие квоты по числу сессий и байтам
   проверяются под процессным lock, права 0600 не открывают снимок другим пользователям.
   Подходит одиночному серверу/стенду; на serverless общий диск не гарантируется. */

type StoredRow = { version: number; state: PairingRecord; admissionDigest?: string }

export type PairingFileStore = PairingStore & { sweep(): Promise<number> }

const NAME = /^[a-f0-9]{32}\.json$/
const ADMISSIONS_FILE = '.admissions.json'
const ADMISSION_UNTRUSTED = '.admissions-untrusted'
const ADMISSION_DIGEST = /^[a-f0-9]{64}$/

type AdmissionEntry = { usedAt: number | null }

/* Сопоставление payload как в SQL jsonb: порядок ключей не имеет значения. */
const stableJson = (value: unknown): string => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']'
  const record = value as Record<string, unknown>
  return '{' + Object.keys(record).sort()
    .map(key => JSON.stringify(key) + ':' + stableJson(record[key])).join(',') + '}'
}

export function createPairingFileStore({ dir, now = Date.now, retentionMs = 24 * 60 * 60_000,
  maxSessions = 32, maxBytes = 64 * 1024 * 1024 }: {
  dir: string
  now?: () => number
  /** Сколько хранить повреждённый или незавершённый файл, который нельзя проверить по expiresAt. */
  retentionMs?: number
  /** Общая квота активных файлов и байт для одного узла. */
  maxSessions?: number
  maxBytes?: number
}): PairingFileStore {
  const file = (id: string) => join(dir, id + '.json')

  /* Операции одной сессии сериализуются в процессе: replace проверяет версию
     и пишет без гонки с другим запросом того же сервера. */
  const tails = new Map<string, Promise<void>>()
  function withLock<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const previous = tails.get(id) ?? Promise.resolve()
    const run = previous.then(operation, operation)
    const tail = run.then(() => undefined, () => undefined)
    tails.set(id, tail)
    void tail.finally(() => { if (tails.get(id) === tail) tails.delete(id) })
    return run
  }

  /* Общая квота проверяется и применяется под одним процессным lock: два create
     с разными id не могут вместе превысить лимит. */
  let quotaTail: Promise<void> = Promise.resolve()
  function withQuotaLock<T>(operation: () => Promise<T>): Promise<T> {
    const run = quotaTail.then(operation, operation)
    quotaTail = run.then(() => undefined, () => undefined)
    return run
  }

  async function fileSize(id: string): Promise<number | null> {
    try { return (await stat(file(id))).size } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') return null
      throw error
    }
  }

  async function totals(): Promise<{ count: number; bytes: number }> {
    let count = 0
    let bytes = 0
    for (const name of await readdir(dir)) {
      if (!NAME.test(name)) continue
      try {
        bytes += (await stat(join(dir, name))).size
        count += 1
      } catch (error) {
        if ((error as { code?: string }).code !== 'ENOENT') throw error
      }
    }
    return { count, bytes }
  }

  async function readRow(id: string): Promise<StoredRow | null> {
    let raw: string
    try { raw = await readFile(file(id), 'utf8') } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') return null
      throw error
    }
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Повреждённая строка обмена.')
    const row = parsed as StoredRow
    if (!Number.isSafeInteger(row.version) || !row.state || typeof row.state !== 'object' ||
        (row.admissionDigest !== undefined && !ADMISSION_DIGEST.test(row.admissionDigest))) {
      throw new Error('Повреждённая строка обмена.')
    }
    return row
  }

  async function writePayload(id: string, payload: string): Promise<void> {
    const temp = join(dir, `.${id}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`)
    await writeFile(temp, payload, { mode: 0o600 })
    await rename(temp, file(id))
  }

  /* Допуски хранятся только как digest; владельцем заполняются внеполосно.
     Повреждённый файл допусков даёт fail-closed: неизвестный допуск отклоняется. */
  async function readAdmissions(): Promise<Record<string, AdmissionEntry>> {
    try {
      const parsed: unknown = JSON.parse(await readFile(join(dir, ADMISSIONS_FILE), 'utf8'))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
      const out: Record<string, AdmissionEntry> = {}
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (!/^[a-f0-9]{64}$/.test(key) || !value || typeof value !== 'object' || Array.isArray(value)) return {}
        const usedAt = (value as { usedAt?: unknown }).usedAt
        if (usedAt !== null && (typeof usedAt !== 'number' || !Number.isSafeInteger(usedAt))) return {}
        out[key] = { usedAt }
      }
      return out
    } catch {
      return {}
    }
  }

  /* A session file itself is the durable consumption witness. Publish the entire
     row in one exclusive link; before that there is neither row nor consumption.
     Preserve the witness on replace. Before expiry removes a row, publish a small
     digest-only marker. This deliberately does not promise cross-process locks:
     FileStore remains the single-instance loopback pilot/QA transport. */
  function usedPath(digest: string) { return join(dir, '.used-' + digest) }
  async function exists(path: string): Promise<boolean> {
    try { await stat(path); return true } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') return false
      throw error
    }
  }
  async function mark(path: string): Promise<void> {
    try { await writeFile(path, '', { flag: 'wx', mode: 0o600 }) } catch (error) {
      if ((error as { code?: string }).code !== 'EEXIST') throw error
    }
  }
  async function admissionUsed(digest: string): Promise<boolean> {
    if (await exists(join(dir, ADMISSION_UNTRUSTED)) || await exists(usedPath(digest))) return true
    for (const name of await readdir(dir)) {
      if (!NAME.test(name)) continue
      // An unreadable row may be an unmarked consumption: fail closed.
      if ((await readRow(name.slice(0, 32)))?.admissionDigest === digest) return true
    }
    return false
  }
  async function createPayload(id: string, payload: string): Promise<boolean> {
    const temp = join(dir, `.${id}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`)
    try {
      await writeFile(temp, payload, { flag: 'wx', mode: 0o600 })
      // Atomic exclusive publication (same directory/filesystem). A process
      // crash before link can leave only an unused temp; after link the
      // complete row proves both the session and admission consumption.
      await link(temp, file(id))
      return true
    } catch (error) {
      if ((error as { code?: string }).code === 'EEXIST') return false
      throw error
    } finally { await unlink(temp).catch(() => undefined) }
  }

  return {
    async read(id) {
      await mkdir(dir, { recursive: true })
      const row = await readRow(id)
      return row && { version: row.version, state: row.state }
    },
    async create(id, state, admission) {
      await mkdir(dir, { recursive: true })
      return withQuotaLock(async () => {
        if (await fileSize(id) !== null) {
          // Идемпотентный повтор после потерянного ответа — только той же сессии
          // с совпадающими host-credentials и исходным payload; чужая не раскрывается.
          const row = await readRow(id)
          return !!row && row.version === 0 && row.state.expiresAt > now() &&
            row.state.hostDigest === state.hostDigest &&
            stableJson(row.state.snapshot) === stableJson(state.snapshot) &&
            row.state.updatedAt === state.updatedAt
        }
        const digest = createHash('sha256').update(admission).digest('hex')
        const admissions = await readAdmissions()
        const entry = admissions[digest]
        if (!entry) throw new PairingAdmissionError('admission-required')
        if (entry.usedAt !== null || await admissionUsed(digest)) throw new PairingAdmissionError('admission-used')
        const payload = JSON.stringify({ version: 0, state, admissionDigest: digest } satisfies StoredRow)
        const { count, bytes } = await totals()
        // Отказ квоты происходит до расхода допуска: допуск не сгорает.
        if (count >= maxSessions) throw new PairingQuotaError('pairing session limit reached')
        if (bytes + Buffer.byteLength(payload) > maxBytes) {
          throw new PairingQuotaError('pairing storage limit reached')
        }
        return createPayload(id, payload)
      })
    },
    replace(id, version, state) {
      return withQuotaLock(() => withLock(id, async () => {
        const row = await readRow(id)
        if (!row || row.version !== version) return false
        const current = await fileSize(id)
        if (current === null) return false
        const payload = JSON.stringify({ version: version + 1, state, admissionDigest: row.admissionDigest } satisfies StoredRow)
        const { bytes } = await totals()
        if (bytes - current + Buffer.byteLength(payload) > maxBytes) {
          throw new PairingQuotaError('pairing storage limit reached')
        }
        await writePayload(id, payload)
        return true
      }))
    },
    /* Срок хранения: истёкшие сессии удаляются с диска, а не только скрываются ответом 410.
       Повреждённый файл не роняет стенд, а старые temp-файлы неудачных записей убираются. */
    async sweep() {
      await mkdir(dir, { recursive: true })
      return withQuotaLock(async () => {
        let removed = 0
        const entries = await readdir(dir)
        for (const name of entries) {
          if (!NAME.test(name)) continue
          const id = name.slice(0, 32)
          const removeByAge = async (): Promise<boolean> => {
            try {
              if ((await stat(file(id))).mtimeMs < now() - retentionMs) {
                // No reliable digest remains; keep admission creation fail-closed
                // after removing endangered personal data. Reset only by operator.
                await mark(join(dir, ADMISSION_UNTRUSTED))
                await unlink(file(id)); return true
              }
            } catch { /* файл уже удалён */ }
            return false
          }
          await withLock(id, async () => {
            let row: StoredRow | null
            try { row = await readRow(id) } catch {
              // Повреждённый файл не хранится бессрочно: возраст по mtime, не по содержимому.
              if (await removeByAge()) removed += 1
              return
            }
            if (!row) return
            const expiresAt = (row.state as { expiresAt?: unknown }).expiresAt
            if (typeof expiresAt === 'number' && Number.isFinite(expiresAt)) {
              if (expiresAt <= now()) {
                if (row.admissionDigest) await mark(usedPath(row.admissionDigest))
                await unlink(file(id)); removed += 1
              }
            } else if (await removeByAge()) removed += 1
          })
        }
        const cutoff = now() - 60 * 60_000
        for (const name of entries) {
          if (!/^\..+\.tmp$/.test(name)) continue
          try {
            if ((await stat(join(dir, name))).mtimeMs < cutoff) { await unlink(join(dir, name)); removed += 1 }
          } catch { /* файл уже удалён другим sweep */ }
        }
        return removed
      })
    },
  }
}
