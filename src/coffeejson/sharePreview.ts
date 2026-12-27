import { SIZE_LABEL } from '../grinders/size'

export const MAX_BYTES = 8192
const MAX_QUERY_CHARS = 32_768
type Obj = Record<string, unknown>
const object = (value: unknown): Obj | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Obj : undefined
const items = (value: unknown): Obj[] =>
  Array.isArray(value) ? value.flatMap(item => { const record = object(item); return record ? [record] : [] }) : []
const text = (value: unknown, limit = 160) => typeof value === 'string' ? value.trim().slice(0, limit) : ''
const amount = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
const names: Record<string, string> = { washed: 'Мытая', natural: 'Натуральная', honey: 'Хани', anaerobic: 'Анаэробная', 'wet-hull': 'Вет-халл' }
const kinds: Record<string, string> = { bloom: 'Предсмачивание', pour: 'Вливание', wait: 'Ожидание', valve_open: 'Открыть клапан', valve_close: 'Закрыть клапан' }
const units: Record<string, string> = { meter: 'м', gram: 'г', ounce: 'унц.', milliliter: 'мл', celsius: '°C', fahrenheit: '°F' }

function ownLabel(labels: Record<string, string>, value: unknown): string {
  const key = text(value)
  return Object.hasOwn(labels, key) ? labels[key] : key
}

function measure(value: unknown): string {
  const m = object(value)
  if (!m || typeof m.unit !== 'string' || !Object.hasOwn(units, m.unit)) return ''
  const exact = amount(m.value)
  if (exact !== undefined) return `${exact} ${units[m.unit]}`
  const min = amount(m.min), max = amount(m.max)
  return min !== undefined && max !== undefined && min <= max ? `${min}–${max} ${units[m.unit]}` : ''
}

function safeHttps(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 1000) return
  try {
    const link = new URL(value)
    if (link.protocol === 'https:' && link.hostname && !link.username && !link.password) return link.href
  } catch { /* URLs in payload are not trusted. */ }
}

export function brewTime(seconds: number): string {
  const s = Math.round(seconds)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

export function formatShareBean(bean: Obj) {
  const origins = items(object(bean.origin)?.items).slice(0, 3)
  const origin = origins.map(item => [text(item.country, 40), text(item.region, 100)].filter(Boolean).join(', ')).filter(Boolean).join(' / ')
  const processes = Array.isArray(bean.process) ? bean.process.slice(0, 5).map(value => ownLabel(names, value)).filter(Boolean) : []
  const varietals = Array.isArray(bean.varietals) ? bean.varietals.slice(0, 5).map(value => text(value, 65)).filter(Boolean) : []
  const altitude = origins.length === 1 ? measure(origins[0]?.altitude) : ''
  return { name: text(bean.name) || 'Зерно без названия', origin, processes, roaster: text(object(bean.roaster)?.name), varietals, altitude }
}

export function readSharePreview(doc: unknown) {
  const record = object(doc)
  if (!record || typeof record.coffeejson !== 'string') throw new Error('В ссылке нет документа CoffeeJSON.')
  if (!/^1\.(0|[1-9]\d*)$/.test(record.coffeejson)) throw new Error('Поддерживаются ссылки CoffeeJSON версии 1.x.')
  const beans = items(record.beans)
  const recipes = items(record.recipes)
  if (!beans.length && !recipes.length) throw new Error('В ссылке нет зерна или рецепта.')
  const selected = recipes.find(recipe => recipe.recommended === true) ?? recipes[0]
  const beanRef = typeof selected?.bean_ref === 'string' ? selected.bean_ref.normalize('NFC') : undefined
  const matching = beanRef === undefined ? [] : beans.filter(b => typeof b.id === 'string' && b.id.normalize('NFC') === beanRef)
  const bean = beanRef !== undefined ? (matching.length === 1 ? matching[0] : undefined)
    : beans.length === 1 ? beans[0] : undefined
  const steps = items(selected?.steps)
  return {
    bean: bean ? formatShareBean(bean) : undefined,
    recipe: selected ? {
      title: text(selected.title) || 'Рецепт без названия',
      method: text(object(selected.brewer)?.label) || (object(selected.brewer)?.id === 'hario-v60' ? 'V60' : text(selected.method)),
      coffee: measure(selected.coffee), water: measure(selected.water), temp: measure(selected.water_temp),
      finish: amount(selected.finish_s), source: safeHttps(selected.based_on), grind: ownLabel(SIZE_LABEL, object(selected.grind)?.size),
      steps: steps.slice(0, 20).map(step => ({
        at: amount(step.at_s), water: measure(step.to_water), action: ownLabel(kinds, step.kind),
        note: text(step.instruction, 220),
      })),
      totalSteps: steps.length,
    } : undefined,
    recipeCount: recipes.length,
    beanCount: beans.length,
  }
}

async function inflateBounded(input: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') throw new Error('Этот браузер не читает сжатые ссылки CoffeeJSON.')
  const reader = new Blob([input]).stream().pipeThrough(new DecompressionStream('deflate')).getReader()
  const output = new Uint8Array(MAX_BYTES)
  let length = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return output.subarray(0, length)
      if (length + value.length > MAX_BYTES) {
        void reader.cancel().catch(() => undefined)
        throw new Error('Документ в ссылке слишком большой.')
      }
      output.set(value, length)
      length += value.length
    }
  } finally { reader.releaseLock() }
}

export async function decodeSharePreview(search: string) {
  if (search.length > MAX_QUERY_CHARS) throw new Error('Ссылка CoffeeJSON слишком длинная.')
  const params = new URLSearchParams(search)
  const payloads = params.getAll('d')
  if (payloads.length !== 1 || !payloads[0]) throw new Error('В ссылке не найден один документ CoffeeJSON.')
  const clean = payloads[0].replace(/[ \t\r\n\f]/g, '').replace(/=+$/, '')
  if (!clean || !/^[A-Za-z0-9+/_-]+$/.test(clean) || clean.length % 4 === 1) throw new Error('Ссылка CoffeeJSON повреждена.')
  if (Math.floor(clean.length * 3 / 4) > MAX_BYTES) throw new Error('Документ в ссылке слишком большой.')
  const base64 = clean.replace(/-/g, '+').replace(/_/g, '/')
  const bytes = Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')), char => char.charCodeAt(0))
  const zlib = bytes.length > 1 && (bytes[0] & 15) === 8 &&
    ((bytes[0] << 8) | bytes[1]) % 31 === 0 && (bytes[1] & 32) === 0
  if (bytes[0] !== 0x7b && !zlib) throw new Error('Неизвестный формат ссылки CoffeeJSON.')
  const decoded = zlib ? await inflateBounded(bytes) : bytes
  const original = new TextDecoder('utf-8', { fatal: true }).decode(decoded)
  return { original, ...readSharePreview(JSON.parse(original)) }
}

export type SharePreview = Awaited<ReturnType<typeof decodeSharePreview>>
