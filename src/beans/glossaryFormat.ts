import type seed from '../../bean-glossary.json'
import { isBeanProcess } from './processLabel.ts'

export const LIMIT = 128 * 1024
const required = ['origin', 'process:washed', 'process:natural', 'process:honey', 'variety:bourbon', 'variety:caturra']
const source = /^https:\/\/(?:pmc\.ncbi\.nlm\.nih\.gov\/articles\/PMC\d+\/|pubmed\.ncbi\.nlm\.nih\.gov\/\d+\/|varieties\.worldcoffeeresearch\.org\/varieties\/[a-z0-9-]+)$/
type Entry = typeof seed.entries[number]
export type GlossarySnapshot = { revision: number; entries: Map<string, Entry> }

function exact(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

function localized(value: unknown, limit: number): value is Entry['text'] {
  return exact(value, ['ru', 'en']) && Object.values(value).every(s =>
    typeof s === 'string' && s.trim() && s.length <= limit && !/\p{Cc}/u.test(s))
}

function validId(id: string) {
  return id === 'origin' || (id.startsWith('process:') && isBeanProcess(id.slice(8))) ||
    (id === id.normalize('NFKC').toLowerCase() && /^variety:[\p{L}\d]+(?:[ -][\p{L}\d]+)*$/u.test(id))
}

export function parseGlossary(data: unknown): GlossarySnapshot {
  if (!exact(data, ['formatVersion', 'revision', 'entries']) || data.formatVersion !== 1 ||
      typeof data.revision !== 'number' || !Number.isSafeInteger(data.revision) || data.revision < 1 ||
      !Array.isArray(data.entries) || data.entries.length > 256) throw new Error('Недопустимый формат, ревизия или размер справочника')
  const entries = new Map<string, Entry>()
  for (const [index, row] of data.entries.entries()) {
    if (typeof row?.id !== 'string' || row.id.length > 100 || !validId(row.id) || entries.has(row.id)) {
      throw new Error(`Запись №${index + 1} · недопустимый или повторный ID`)
    }
    if (typeof row.source !== 'string' || row.source.length > 256 || !source.test(row.source)) {
      throw new Error(`${row.id} · отсутствует или недопустим источник`)
    }
    if (!localized(row.title, 100) || !localized(row.text, 800)) {
      throw new Error(`${row.id} · проверьте переводы title и text на ru и en`)
    }
    if (!exact(row, ['id', 'title', 'text', 'source'])) throw new Error(`${row.id} · лишние поля`)
    entries.set(row.id, { id: row.id, title: row.title, text: row.text, source: row.source })
  }
  const missing = required.filter(id => !entries.has(id))
  if (missing.length) throw new Error(`Отсутствуют обязательные ID: ${missing.join(', ')}`)
  return { revision: data.revision, entries }
}
