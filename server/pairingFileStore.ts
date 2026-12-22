import { randomBytes } from 'node:crypto'
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PairingRecord, PairingStore } from './pairing.js'

/* Файловое хранилище relay-сессий: одна сессия — один JSON-файл, данные переживают
   перезапуск процесса. Запись атомарна (temp + rename), версия строки даёт CAS,
   а права 0600 не открывают снимок другим пользователям машины.
   Подходит одиночному серверу/стенду; на serverless общий диск не гарантируется. */

type StoredRow = { version: number; state: PairingRecord }

export type PairingFileStore = PairingStore & { sweep(): Promise<number> }

const NAME = /^[a-f0-9]{32}\.json$/

export function createPairingFileStore({ dir, now = Date.now, retentionMs = 24 * 60 * 60_000 }: {
  dir: string
  now?: () => number
  /** Сколько хранить повреждённый или незавершённый файл, который нельзя проверить по expiresAt. */
  retentionMs?: number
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

  async function writeRow(id: string, row: StoredRow): Promise<void> {
    const temp = join(dir, `.${id}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`)
    await writeFile(temp, JSON.stringify(row), { mode: 0o600 })
    await rename(temp, file(id))
  }

  return {
    async read(id) {
      await mkdir(dir, { recursive: true })
      return readRow(id)
    },
    async create(id, state) {
      await mkdir(dir, { recursive: true })
      try {
        // 'wx': существующая сессия никогда не перезаписывается.
        await writeFile(file(id), JSON.stringify({ version: 0, state } satisfies StoredRow), { flag: 'wx', mode: 0o600 })
        return true
      } catch (error) {
        if ((error as { code?: string }).code === 'EEXIST') return false
        throw error
      }
    },
    replace(id, version, state) {
      return withLock(id, async () => {
        const row = await readRow(id)
        if (!row || row.version !== version) return false
        await writeRow(id, { version: version + 1, state })
        return true
      })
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
