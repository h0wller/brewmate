import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { deflateSync } from 'node:zlib'
import qrcode from '../src/cupping/vendor/qrcode.js'

const maxDocumentBytes = 8192 // The /r viewer applies the same decompressed limit.
const maxQrUrlLength = 1000 // Keep printed codes from becoming overly dense.
const publicKeys = new Set(['coffeejson', 'generator', 'beans', 'recipes'])
const loopback = new Set(['127.0.0.1', 'localhost', '[::1]'])

function previewOrigin(value) {
  let parsed
  try { parsed = new URL(value) } catch { /* Report a single actionable error below. */ }
  if (!parsed || !parsed.hostname || parsed.username || parsed.password || parsed.href !== parsed.origin + '/' ||
      (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback.has(parsed.hostname)))) {
    throw new Error('Укажите адрес BrewMate: только HTTPS без пути, параметров и логина (HTTP лишь для localhost).')
  }
  return parsed.origin
}

export function makeCoffeeJsonQr(origin, input) {
  const host = previewOrigin(origin)
  if (Buffer.byteLength(input, 'utf8') > maxDocumentBytes) throw new Error('Файл превышает 8192 байт.')
  let doc
  try { doc = JSON.parse(input) } catch { throw new Error('Не удалось прочитать JSON.') }
  if (!doc || typeof doc.coffeejson !== 'string' || !/^1\.(0|[1-9]\d*)$/.test(doc.coffeejson) ||
      Object.keys(doc).some(key => !publicKeys.has(key))) {
    throw new Error('Нужен публичный документ CoffeeJSON 1.x только с зерном и рецептами, не резервная копия и не журнал.')
  }
  const records = [doc.beans, doc.recipes]
  if (records.some(rows => rows !== undefined && (!Array.isArray(rows) ||
    rows.some(row => !row || typeof row !== 'object' || Array.isArray(row)))) ||
    !records.some(rows => rows?.length)) throw new Error('В файле нет корректных записей зерна или рецепта.')

  const payload = deflateSync(JSON.stringify(doc), { level: 9 }).toString('base64url')
  const url = host + '/r?d=' + payload
  if (url.length > maxQrUrlLength) throw new Error('Ссылка слишком длинная для печатного QR. Оставьте нужный лот и рецепт или передайте файл.')
  const qr = qrcode(0, 'M')
  qr.addData(url, 'Byte')
  qr.make()
  return { url, svg: qr.createSvgTag({ cellSize: 1, title: 'CoffeeJSON · BrewMate' }) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [flag, origin, source, output, extra] = process.argv.slice(2)
    if (flag !== '--public' || !origin || !source || !output || extra !== undefined) {
      throw new Error('Использование: node scripts/coffeejson-qr.mjs --public <адрес BrewMate> <публичный файл.json> <новый файл.svg>')
    }
    const file = statSync(source)
    if (!file.isFile() || file.size > maxDocumentBytes) throw new Error('Нужен обычный файл до 8192 байт.')
    const { url, svg } = makeCoffeeJsonQr(origin, new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(source)))
    writeFileSync(output, svg + '\n', { flag: 'wx' })
    console.log(url)
  } catch (error) {
    console.error(error?.code === 'EEXIST' ? 'Выходной файл уже существует. Выберите другое имя.' : error.message)
    process.exitCode = 1
  }
}
