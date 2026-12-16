import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { stripTypeScriptTypes } from 'node:module'
import { completeRoomCards } from './affective.mjs'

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

export function cuppingRoomServer({ now = Date.now, publicOrigin } = {}) {
  if (publicOrigin !== undefined) {
    const url = new URL(publicOrigin)
    if (url.protocol !== 'https:' || url.origin !== publicOrigin) {
      throw new Error('CUPPING_PUBLIC_ORIGIN must be an exact HTTPS origin without a path.')
    }
  }
  const rooms = new Map()
  return createServer(async (req, res) => {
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
      for (const [id, room] of rooms) if (room.expiresAt <= now()) rooms.delete(id)
      if (req.method === 'POST' && pathname === '/rooms') {
        if (rooms.size >= 16) return fail(503, 'Лимит тестовых комнат исчерпан.')
        const id = token(), host = token()
        rooms.set(id, { host, lots: null, scores: new Map(), revealed: false, expiresAt: now() + TTL })
        return reply(res, 201, { id, host })
      }
      const match = pathname.match(/^\/rooms\/([a-f0-9]{32})(?:\/(create-cupping|submit|reveal))?$/)
      if (!match) return fail(404, 'Не найдено.')
      const [, id, action] = match
      const room = rooms.get(id)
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
        if (room.lots !== null) {
          if (room.lots.length === count) return reply(res, 200, { lots: room.lots })
          return fail(409, 'Каппинг в этой комнате уже создан.')
        }
        room.lots = Array.from({ length: count }, (_, n) => String.fromCharCode(65 + n))
        return reply(res, 201, { lots: room.lots })
      }
      if (req.method === 'POST' && action === 'submit') {
        if (!validToken(key) || key === room.host) return fail(403, 'Нужен ключ участника.')
        if (room.lots === null) return fail(409, 'Ведущий ещё не создал каппинг.')
        const { cards: submitted } = await body(req)
        let cards
        try { cards = completeRoomCards(submitted, room.lots) }
        catch { return fail(422, 'Завершите форму SCA-104 для каждого образца.') }
        const previous = room.scores.get(key)
        if (previous) {
          if (JSON.stringify(previous) !== JSON.stringify(cards)) return fail(409, 'Эта карточка уже отправлена.')
          return reply(res, 200, { submitted: true })
        }
        if (room.revealed) return fail(409, 'Приём оценок завершён.')
        if (room.scores.size >= 24) return fail(409, 'В комнате уже 24 карточки.')
        room.scores.set(key, cards)
        return reply(res, 201, { submitted: true })
      }
      if (req.method === 'POST' && action === 'reveal') {
        if (key !== room.host) return fail(403, 'Только ведущий может раскрыть оценки.')
        if (room.scores.size < 2) return fail(409, 'Нужно минимум две отправленные карточки.')
        room.revealed = true
        return reply(res, 200, { revealed: true })
      }
      return fail(405, 'Действие недоступно.')
    } catch {
      return fail(400, 'Не удалось прочитать запрос.')
    }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 4137)
  cuppingRoomServer({ publicOrigin: process.env.CUPPING_PUBLIC_ORIGIN }).listen(port, '127.0.0.1', () => console.log('http://127.0.0.1:' + port))
}
