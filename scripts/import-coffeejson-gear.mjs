#!/usr/bin/env node
/* Импорт каталогов из реестра CoffeeJSON (CC0-1.0).
   Источник: https://github.com/coffeejson-org/coffeejson → registries/gear.json

   Использование:
     node scripts/import-coffeejson-gear.mjs <путь/к/gear.json> [<commit источника>]
     node scripts/import-coffeejson-gear.mjs --equipment [url|путь] [--report <файл>] [--seed <файл>]

   Первый режим пишет src/grinders/catalog.generated.ts (не править руками).
   Второй проверяет формат и дубли, обновляет src/equipment/coffeejsonSeed.json
   только при изменениях и печатает отчёт только при изменениях.
   При любой ошибке источника сохранённый каталог остаётся прежним. */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const GRINDER_CATALOG = resolve(root, 'src/grinders/catalog.generated.ts')
const EQUIPMENT_SEED = resolve(root, 'src/equipment/coffeejsonSeed.json')

export const GEAR_SOURCE = 'https://coffeejson.org/registries/gear.json'
const MAX_REGISTRY_BYTES = 256 * 1024
const MAX_GEAR = 2000
const MAX_SCALES = 200
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const VERSION = /^\d{4}-\d{2}-\d{2}$/

export function buildGrinderCatalog(registry, commit = 'unknown') {
  if (!registry || typeof registry !== 'object' || !Array.isArray(registry.gear)) {
    throw new Error('в файле нет массива gear')
  }
  const grinders = registry.gear
    .filter(g => Array.isArray(g.roles) && g.roles.includes('grinder'))
    .map(g => {
      if (!SLUG.test(g.id)) throw new Error(`некорректный id: ${g.id}`)
      if (typeof g.label !== 'string' || !g.label) throw new Error(`нет label у ${g.id}`)
      const out = { id: g.id, label: g.label }
      if (Array.isArray(g.aliases) && g.aliases.length) out.aliases = g.aliases.filter(a => typeof a === 'string')
      /* в реестре встроенные кофемолки помечены категорией оборудования (эспрессо-машина и т.п.) */
      if (typeof g.category === 'string') out.builtIn = g.category
      return out
    })
    .sort((a, b) => a.label.localeCompare(b.label, 'en'))

  const ids = new Set(grinders.map(g => g.id))
  if (ids.size !== grinders.length) throw new Error('в реестре повторяются id кофемолок')

  return `/* ФАЙЛ СГЕНЕРИРОВАН — не править руками.
   Источник: CoffeeJSON gear registry (https://github.com/coffeejson-org/coffeejson,
   registries/gear.json, коммит ${commit}), лицензия CC0 1.0 (общественное достояние).
   Обновить: node scripts/import-coffeejson-gear.mjs <gear.json> <commit> */

export interface CatalogGrinder {
  id: string          // slug реестра CoffeeJSON (kebab-case), по нему сопоставляются данные между приложениями
  label: string
  aliases?: string[]
  builtIn?: string    // кофемолка встроена в машину (категория оборудования в реестре)
}

export const CATALOG_SOURCE = { name: 'CoffeeJSON gear registry', license: 'CC0-1.0', commit: ${JSON.stringify(commit)} }

export const CATALOG: CatalogGrinder[] = ${JSON.stringify(grinders, null, 2)}
`
}

function scaleEntry(row) {
  if (!row || typeof row !== 'object') throw new Error('некорректная запись каталога')
  const { id, label } = row
  if (typeof id !== 'string' || id.length > 80 || !SLUG.test(id)) throw new Error(`некорректный id: ${id}`)
  if (typeof label !== 'string' || !label.trim() || label.length > 120 || /[\u0000-\u001f\u007f]/.test(label)) {
    throw new Error(`некорректный label у ${id}`)
  }
  return { id, label }
}

function normalizeScales(rows) {
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > MAX_SCALES) {
    throw new Error('некорректное число моделей весов')
  }
  const seen = new Set()
  const scales = rows.map(scaleEntry)
  for (const scale of scales) {
    if (seen.has(scale.id)) throw new Error(`повторяется id: ${scale.id}`)
    seen.add(scale.id)
  }
  return scales.sort((a, b) => a.label.localeCompare(b.label, 'en'))
}

export function parseEquipmentRegistry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('реестр не является объектом')
  if (typeof raw.version !== 'string' || !VERSION.test(raw.version)) throw new Error('некорректная версия реестра')
  if (!Array.isArray(raw.gear) || raw.gear.length > MAX_GEAR) throw new Error('некорректный список gear')
  const scales = normalizeScales(raw.gear.filter(row => Array.isArray(row?.roles) && row.roles.includes('scale')))
  return { sourceVersion: raw.version, scales }
}

function parseEquipmentSeed(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('сохранённый каталог не является объектом')
  if (typeof raw.sourceVersion !== 'string' || !VERSION.test(raw.sourceVersion)) throw new Error('некорректная версия сохранённого каталога')
  return { sourceVersion: raw.sourceVersion, scales: normalizeScales(raw.scales) }
}

function compareEquipment(current, next) {
  const currentById = new Map(current.scales.map(s => [s.id, s.label]))
  const nextById = new Map(next.scales.map(s => [s.id, s.label]))
  const added = next.scales.filter(s => !currentById.has(s.id))
  const removed = current.scales.filter(s => !nextById.has(s.id))
  const renamed = next.scales
    .filter(s => currentById.has(s.id) && currentById.get(s.id) !== s.label)
    .map(s => ({ id: s.id, from: currentById.get(s.id), to: s.label }))
  const versionChanged = current.sourceVersion !== next.sourceVersion
  return { changed: versionChanged || added.length > 0 || removed.length > 0 || renamed.length > 0, versionChanged, added, removed, renamed }
}

function formatEquipmentReport(current, next, diff, source) {
  const lines = [
    '## Обновление каталога оборудования CoffeeJSON',
    '',
    `Источник: ${source}`,
    `Версия источника: ${current.sourceVersion} → ${next.sourceVersion}`,
  ]
  if (diff.added.length === 0 && diff.removed.length === 0 && diff.renamed.length === 0) {
    lines.push('', 'Список моделей не изменился.')
  }
  if (diff.added.length > 0) {
    lines.push('', 'Добавлены модели:', ...diff.added.map(s => `- ${s.label} (\`${s.id}\`)`))
  }
  if (diff.removed.length > 0) {
    lines.push('', 'Удалены модели:', ...diff.removed.map(s => `- ${s.label} (\`${s.id}\`)`))
  }
  if (diff.renamed.length > 0) {
    lines.push('', 'Изменены названия:', ...diff.renamed.map(s => `- \`${s.id}\`: ${s.from} → ${s.to}`))
  }
  lines.push('', 'Новые и изменённые записи добавлены только как реестр моделей (id и название), без статуса «есть драйвер» или «физически проверено».')
  return lines.join('\n')
}

async function readHttpSource(source, fetchImpl) {
  const response = await fetchImpl(source, {
    headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(20_000),
  })
  if (!response.ok) throw new Error(`источник недоступен: HTTP ${response.status}`)
  const length = Number(response.headers.get('content-length') ?? 0)
  if (length > MAX_REGISTRY_BYTES) throw new Error('ответ источника превышает лимит')
  const reader = response.body?.getReader()
  if (!reader) {
    const text = await response.text()
    if (Buffer.byteLength(text) > MAX_REGISTRY_BYTES) throw new Error('ответ источника превышает лимит')
    return text
  }
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0, text = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return text + decoder.decode()
      bytes += value.length
      if (bytes > MAX_REGISTRY_BYTES) throw new Error('ответ источника превышает лимит')
      text += decoder.decode(value, { stream: true })
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

export async function readRegistryText(source, fetchImpl) {
  const text = /^https?:\/\//i.test(source)
    ? await readHttpSource(source, fetchImpl)
    : readFileSync(source, 'utf8')
  if (Buffer.byteLength(text) > MAX_REGISTRY_BYTES) throw new Error('ответ источника превышает лимит')
  return text
}

async function readRegistrySource(source, fetchImpl) {
  const text = await readRegistryText(source, fetchImpl)
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('источник не является корректным JSON')
  }
}

export async function updateEquipmentCatalog({
  source = GEAR_SOURCE, seedPath = EQUIPMENT_SEED, reportPath, fetchImpl = fetch,
} = {}) {
  const current = parseEquipmentSeed(JSON.parse(readFileSync(seedPath, 'utf8')))
  const next = parseEquipmentRegistry(await readRegistrySource(source, fetchImpl))
  if (next.sourceVersion < current.sourceVersion) throw new Error('версия источника старше сохранённого каталога')
  const diff = compareEquipment(current, next)
  if (!diff.changed) return { changed: false, snapshot: next, report: null }
  writeFileSync(seedPath, JSON.stringify(next, null, 2) + '\n')
  const report = formatEquipmentReport(current, next, diff, source)
  if (reportPath) writeFileSync(reportPath, report + '\n')
  return { changed: true, snapshot: next, report }
}

function runGrinderImport(src, commit) {
  if (!src) {
    console.error('Укажи путь к registries/gear.json')
    process.exit(1)
  }
  const registry = JSON.parse(readFileSync(src, 'utf8'))
  const body = buildGrinderCatalog(registry, commit)
  writeFileSync(GRINDER_CATALOG, body)
  console.log(`записано в ${GRINDER_CATALOG}`)
}

async function runEquipmentImport(args) {
  let source = GEAR_SOURCE
  let reportPath
  let seedPath = EQUIPMENT_SEED
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--report') reportPath = args[++i]
    else if (arg === '--seed') seedPath = args[++i]
    else if (!arg.startsWith('--')) source = arg
    else throw new Error(`неизвестный флаг: ${arg}`)
  }
  const result = await updateEquipmentCatalog({ source, seedPath, reportPath })
  if (result.changed) {
    console.log(result.report)
  }
}

async function main() {
  const args = process.argv.slice(2)
  if (args[0] === '--equipment') {
    try {
      await runEquipmentImport(args.slice(1))
    } catch (error) {
      console.error(`Ошибка обновления каталога оборудования: ${error.message}`)
      process.exitCode = 1
    }
    return
  }
  runGrinderImport(args[0], args[1])
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main()
}
