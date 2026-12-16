import { closeSync, lstatSync, openSync } from 'node:fs'
import { dirname, isAbsolute } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export class RoomStorageError extends Error {}

export function roomStore(path) {
  function guard(operation) {
    try { return operation() }
    catch (cause) { throw new RoomStorageError('Room storage unavailable.', { cause }) }
  }
  if (path === undefined) {
    const rooms = new Map()
    return {
      get(id, now) {
        const room = rooms.get(id)
        return room?.expiresAt > now ? room : undefined
      },
      transaction(callback) { return callback(this) },
      put(id, room) { rooms.set(id, room) },
      count(now) {
        for (const [id, room] of rooms) if (room.expiresAt <= now) rooms.delete(id)
        return rooms.size
      },
      close() {},
    }
  }

  if (!isAbsolute(path)) throw new Error('CUPPING_ROOM_DB requires an absolute path.')
  const dir = lstatSync(dirname(path))
  if (!dir.isDirectory() || (process.platform !== 'win32' && (dir.mode & 0o077))) {
    throw new Error('Use a private room database directory (0700 on Unix).')
  }
  try { closeSync(openSync(path, 'wx', 0o600)) }
  catch (error) { if (error.code !== 'EEXIST') throw error }
  const file = lstatSync(path)
  if (!file.isFile() || (process.platform !== 'win32' && (file.mode & 0o077))) {
    throw new Error('Use a private regular database file (0600 on Unix).')
  }

  const db = new DatabaseSync(path)
  try {
    db.exec(`
      PRAGMA synchronous = FULL;
      PRAGMA busy_timeout = 250;
      CREATE TABLE IF NOT EXISTS cupping_room_v1 (
        id TEXT PRIMARY KEY NOT NULL,
        expires_at INTEGER NOT NULL,
        payload TEXT NOT NULL
      ) STRICT;
    `)
  } catch (error) { db.close(); throw error }
  const read = db.prepare('SELECT payload FROM cupping_room_v1 WHERE id = ? AND expires_at > ?')
  const write = db.prepare(`INSERT INTO cupping_room_v1 (id, expires_at, payload) VALUES (?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET expires_at = excluded.expires_at, payload = excluded.payload`)
  const prune = db.prepare('DELETE FROM cupping_room_v1 WHERE expires_at <= ?')
  const count = db.prepare('SELECT count(*) AS total FROM cupping_room_v1')
  return {
    get(id, now) {
      return guard(() => {
        const row = read.get(id, now)
        if (!row) return
        const data = JSON.parse(row.payload)
        return { ...data, scores: new Map(data.scores) }
      })
    },
    transaction(callback) {
      return guard(() => {
        db.exec('BEGIN IMMEDIATE')
        try {
          const result = callback(this)
          db.exec('COMMIT')
          return result
        } catch (error) {
          if (db.isTransaction) db.exec('ROLLBACK')
          throw error
        }
      })
    },
    put(id, room) {
      write.run(id, room.expiresAt, JSON.stringify({ ...room, scores: [...room.scores] }))
    },
    count(now) { prune.run(now); return count.get().total },
    close() { db.close() },
  }
}
