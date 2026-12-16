import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { stripTypeScriptTypes } from 'node:module'
import { completeRoomCards } from './affective.mjs'
import { roomStore, RoomStorageError } from './room-store.mjs'

const token = () => randomBytes(16).toString('hex')
const validToken = x => typeof x === 'string' && /^[a-f0-9]{32}$/.test(x)
const originFiles = {
  '/': ['text/html; charset=utf-8', 'index.html'],
  '/affective.mjs': ['text/javascript; charset=utf-8', 'affective.mjs'],
  '/src/cupping/cva.ts': ['text/javascript; charset=utf-8', '../../src/cupping/cva.ts', true],
  '/client.mjs': ['text/javascript; charset=utf-8', 'client.mjs'],
  '/vendor/qrcode.mjs': ['text/javascript; charset=utf-8', 'vendor/qrcode.mjs'],
}
const TTL = 4 * 60 * 60_000
// 12 lots × 500 UTF-16 code units, including worst-case JSON escaping.
const MAX_BYTES = 65536

function reply(res, status, data, mime = 'application/json; charset=utf-8') {
  res.writeHead(status, {
    'Content-Type': mime,
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
  })
  res.end(mime.startsWith('application/json') ? JSON.stringify(data) : data)
}

async function body(req) {
  if (req.headers['content-type'] !== 'application/json') throw new Error('Ожидался JSON.')
  let size = 0
  const chunks = []
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > MAX_BYTES) { req.resume(); throw new Error('Запрос слишком большой.') }
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export function cuppingRoomServer({ now = Date.now, publicOrigin, databasePath } = {}) {
  if (publicOrigin !== undefined) {
    const url = new URL(publicOrigin)
    if (url.protocol !== 'https:' || url.origin !== publicOrigin) {
      throw new Error('CUPPING_PUBLIC_ORIGIN must be an exact HTTPS origin without a path.')
    }
    if (!databasePath) throw new Error('CUPPING_ROOM_DB is required for HTTPS staging.')
  }
  const rooms = roomStore(databasePath)
  function changeRoom(id, update) {
    return rooms.transaction(() => {
      const room = rooms.get(id, now())
      if (!room) return [404, { error: 'Комната не найдена или истекла.' }]
      const [status, data, changed] = update(room)
      if (changed) rooms.put(id, room)
      return [status, data]
    })
  }
  const server = createServer(async (req, res) => {
    const fail = (status, error) => reply(res, status, { error })
    try {
      if (req.method === 'POST') {
        const { origin, host } = req.headers
        // HTTPS staging trusts only its explicit browser origin, never proxy headers.
        if (publicOrigin ? origin !== publicOrigin : origin && origin !== 'http://' + host) {
          return fail(403, 'Запрос не с этой страницы.')
        }
      }
      const pathname = new URL(req.url, 'http://localhost').pathname
      const asset = Object.hasOwn(originFiles, pathname) ? originFiles[pathname] : undefined
      if (req.method === 'GET' && asset) {
        const content = await readFile(new URL(asset[1], import.meta.url), 'utf8')
        return reply(res, 200, asset[2] ? stripTypeScriptTypes(content) : content, asset[0])
      }
      if (req.method === 'POST' && pathname === '/rooms') {
        const [status, data] = rooms.transaction(() => {
          const time = now()
          if (rooms.count(time) >= 16) return [503, { error: 'Лимит тестовых комнат исчерпан.' }]
          const id = token(), host = token()
          rooms.put(id, { host, lots: null, scores: new Map(), revealed: false, expiresAt: time + TTL })
          return [201, { id, host }]
        })
        return reply(res, status, data)
      }
      const match = pathname.match(/^\/rooms\/([a-f0-9]{32})(?:\/(create-cupping|submit|reveal))?$/)
      if (!match) return fail(404, 'Не найдено.')
      const [, id, action] = match
      const room = rooms.get(id, now())
      if (!room) return fail(404, 'Комната не найдена или истекла.')
      const key = req.headers['x-cup-key']
      if (req.method === 'GET' && !action) {
        const own = room.scores.get(key)
        const isHost = key === room.host
        const base = { lots: room.lots, revealed: room.revealed, submitted: Boolean(own) }
        return reply(res, 200, {
          ...base,
          ...(isHost ? { received: room.scores.size, ...(publicOrigin ? { inviteOrigin: publicOrigin } : {}) } : {}),
          ...(own ? { own } : {}),
          ...(room.revealed && (isHost || own) ? { results: [...room.scores.values()] } : {}),
        })
      }
      if (req.method === 'POST' && action === 'create-cupping') {
        if (key !== room.host) return fail(403, 'Только ведущий может создать каппинг.')
        const { count } = await body(req)
        if (!Number.isInteger(count) || count < 2 || count > 12) return fail(422, 'Выберите от 2 до 12 образцов.')
        const [status, data] = changeRoom(id, current => {
          if (current.lots !== null) {
            if (current.lots.length === count) return [200, { lots: current.lots }]
            return [409, { error: 'Каппинг в этой комнате уже создан.' }]
          }
          current.lots = Array.from({ length: count }, (_, n) => String.fromCharCode(65 + n))
          return [201, { lots: current.lots }, true]
        })
        return reply(res, status, data)
      }
      if (req.method === 'POST' && action === 'submit') {
        if (!validToken(key) || key === room.host) return fail(403, 'Нужен ключ участника.')
        if (room.lots === null) return fail(409, 'Ведущий ещё не создал каппинг.')
        const { cards: submitted } = await body(req)
        let cards
        try { cards = completeRoomCards(submitted, room.lots) }
        catch { return fail(422, 'Завершите форму SCA-104 для каждого образца.') }
        const [status, data] = changeRoom(id, current => {
          const previous = current.scores.get(key)
          if (previous) {
            if (JSON.stringify(previous) !== JSON.stringify(cards)) return [409, { error: 'Эта карточка уже отправлена.' }]
            return [200, { submitted: true }]
          }
          if (current.revealed) return [409, { error: 'Приём оценок завершён.' }]
          if (current.scores.size >= 24) return [409, { error: 'В комнате уже 24 карточки.' }]
          current.scores.set(key, cards)
          return [201, { submitted: true }, true]
        })
        return reply(res, status, data)
      }
      if (req.method === 'POST' && action === 'reveal') {
        if (key !== room.host) return fail(403, 'Только ведущий может раскрыть оценки.')
        const [status, data] = changeRoom(id, current => {
          if (current.scores.size < 2) return [409, { error: 'Нужно минимум две отправленные карточки.' }]
          if (current.revealed) return [200, { revealed: true }]
          current.revealed = true
          return [200, { revealed: true }, true]
        })
        return reply(res, status, data)
      }
      return fail(405, 'Действие недоступно.')
    } catch (error) {
      if (error instanceof RoomStorageError) return fail(503, 'Хранилище недоступно. Запись не подтверждена; можно повторить.')
      return fail(400, 'Не удалось прочитать запрос.')
    }
  })
  server.once('close', () => rooms.close())
  return server
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 4137)
  cuppingRoomServer({ publicOrigin: process.env.CUPPING_PUBLIC_ORIGIN, databasePath: process.env.CUPPING_ROOM_DB }).listen(port, '127.0.0.1', () => console.log('http://127.0.0.1:' + port))
}
