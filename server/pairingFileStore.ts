import { randomBytes } from 'node:crypto'
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PairingRecord, PairingStore } from './pairing.js'
import { PairingQuotaError } from './pairing.js'

/* Файловое хранилище relay-сессий: одна сессия — один JSON-файл, данные переживают
   перезапуск процесса. `replace` пишет через temp + rename, `create` — эксклюзивно
   `wx` без перезаписи; версия строки даёт CAS, общие квоты по числу сессий и байтам
   проверяются под процессным lock, права 0600 не открывают снимок другим пользователям.
   Подходит одиночному серверу/стенду; на serverless общий диск не гарантируется. */

type StoredRow = { version: number; state: PairingRecord }

export type PairingFileStore = PairingStore & { sweep(): Promise<number> }

const NAME = /^[a-f0-9]{32}\.json$/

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
    if (!Number.isSafeInteger(row.version) || !row.state || typeof row.state !== 'object') {
      throw new Error('Повреждённая строка обмена.')
    }
    return row
  }

  async function writePayload(id: string, payload: string): Promise<void> {
    const temp = join(dir, `.${id}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`)
    await writeFile(temp, payload, { mode: 0o600 })
    await rename(temp, file(id))
  }

  return {
    async read(id) {
      await mkdir(dir, { recursive: true })
      return readRow(id)
    },
    async create(id, state) {
      await mkdir(dir, { recursive: true })
      return withQuotaLock(async () => {
        if (await fileSize(id) !== null) return false
        const payload = JSON.stringify({ version: 0, state } satisfies StoredRow)
        const { count, bytes } = await totals()
        if (count >= maxSessions) throw new PairingQuotaError('pairing session limit reached')
        if (bytes + Buffer.byteLength(payload) > maxBytes) {
          throw new PairingQuotaError('pairing storage limit reached')
        }
        try {
          // 'wx': существующая сессия никогда не перезаписывается.
          await writeFile(file(id), payload, { flag: 'wx', mode: 0o600 })
          return true
        } catch (error) {
          if ((error as { code?: string }).code === 'EEXIST') return false
          throw error
        }
      })
    },
    replace(id, version, state) {
      return withQuotaLock(() => withLock(id, async () => {
        const row = await readRow(id)
        if (!row || row.version !== version) return false
        const current = await fileSize(id)
        if (current === null) return false
        const payload = JSON.stringify({ version: version + 1, state } satisfies StoredRow)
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
      let removed = 0
      const entries = await readdir(dir)
      for (const name of entries) {
        if (!NAME.test(name)) continue
        const id = name.slice(0, 32)
        const removeByAge = async (): Promise<boolean> => {
          try {
            if ((await stat(file(id))).mtimeMs < now() - retentionMs) { await unlink(file(id)); return true }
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
            if (expiresAt <= now()) { await unlink(file(id)); removed += 1 }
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
    },
  }
}
