#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readRegistryText } from './import-coffeejson-gear.mjs'

const seed = fileURLToPath(new URL('../src/beans/coffeejsonVarietals.json', import.meta.url))
const upstream = 'https://raw.githubusercontent.com/coffeejson-org/coffeejson'
const isObject = value => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const normalize = text => text.normalize('NFC').trim().toLowerCase()
const byName = (a, b) => normalize(a).localeCompare(normalize(b), 'en')
function label(value) {
  if (typeof value !== 'string' || value.length > 140 || value !== value.trim() || !value || /[\p{Cc}]/u.test(value)) {
    throw new Error('некорректное название разновидности')
  }
  return value
}

export function parseVarietalRegistry(raw) {
  if (!isObject(raw) || !Array.isArray(raw.varietals) || raw.varietals.length < 1 || raw.varietals.length > 1000) {
    throw new Error('некорректный список varietals')
  }
  const names = new Set()
  const owners = new Map()
  const varieties = raw.varietals.map(row => {
    if (!isObject(row)) throw new Error('некорректная запись varietals')
    const name = label(row.name)
    if (names.has(normalize(name))) throw new Error(`повторяется название: ${name}`)
    names.add(normalize(name))
    if (row.aliases !== undefined && (!Array.isArray(row.aliases) || row.aliases.length > 50)) {
      throw new Error(`некорректные синонимы: ${name}`)
    }
    const aliases = new Map()
    for (const candidate of [name, ...(row.aliases ?? [])]) {
      const alias = label(candidate)
      const key = normalize(alias)
      const previous = owners.get(key)
      if (previous !== undefined && previous !== name) throw new Error(`неоднозначный синоним: ${alias}`)
      owners.set(key, name)
      if (key !== normalize(name) && !aliases.has(key)) aliases.set(key, alias)
    }
    return { name, aliases: [...aliases.values()].sort(byName) }
  })
  return varieties.sort((a, b) => byName(a.name, b.name))
}

export async function updateVarietalCatalog({ commit, seedPath = seed, fetchImpl = fetch }) {
  if (typeof commit !== 'string' || !/^[0-9a-f]{40}$/.test(commit)) {
    throw new Error('укажи полный SHA коммита CoffeeJSON')
  }
  const url = `${upstream}/${commit}/registries/varietals.json`
  const text = await readRegistryText(url, fetchImpl)
  const sha256 = createHash('sha256').update(text).digest('hex')
  const varieties = parseVarietalRegistry(JSON.parse(text))
  const snapshot = { schemaVersion: 1, source: { commit, sha256, url, license: 'CC0-1.0' }, varieties }
  let previousBytes
  try { previousBytes = readFileSync(seedPath, 'utf8') } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  if (previousBytes !== undefined) {
    const previous = JSON.parse(previousBytes)
    if (previous.source?.commit === commit && previous.source.sha256 !== sha256) {
      throw new Error('исходные данные изменились на том же SHA')
    }
    if (previousBytes === JSON.stringify(snapshot, null, 2) + '\n') return { changed: false, snapshot }
  }
  // Validate everything before an atomic replacement of the last good seed.
  const staging = mkdtempSync(join(dirname(seedPath), '.varietals-'))
  try {
    const file = join(staging, 'seed.json')
    writeFileSync(file, JSON.stringify(snapshot, null, 2) + '\n', { flag: 'wx' })
    renameSync(file, seedPath)
  } finally { rmSync(staging, { recursive: true, force: true }) }
  return { changed: true, snapshot }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await updateVarietalCatalog({ commit: process.argv[2] })
    if (result.changed) console.log(`Обновлены подсказки разновидности: ${result.snapshot.varieties.length}`)
  } catch (error) {
    console.error(`Ошибка обновления справочника разновидностей: ${error.message}`)
    process.exitCode = 1
  }
}
