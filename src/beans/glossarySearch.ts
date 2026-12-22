import type { GlossarySnapshot } from './glossaryFormat'

type Entry = GlossarySnapshot['entries'] extends Map<string, infer T> ? T : never
const aliases: Record<string, string[]> = {
  'variety:bourbon': ['Бурбон'],
  'variety:caturra': ['Катурра'],
  'variety:typica': ['Типика'],
  'variety:gesha': ['Geisha', 'Геша', 'Гейша'],
  'variety:pacamara': ['Пакамара'],
  'variety:ruiru 11': ['Руиру 11'],
}

export const normalizeSearch = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[\s\p{Pd}_:.]/gu, '')

// Search both translations, but never change the displayed locale or substitute a nearby variety.
export function searchGlossary(query: string, snapshot: GlossarySnapshot): Entry[] {
  const q = normalizeSearch(query)
  if (!q) return []
  return [...snapshot.entries.values()].filter(entry =>
    [entry.id, entry.title.ru, entry.title.en, ...(aliases[entry.id] ?? [])].some(value => normalizeSearch(value).includes(q)))
}

export function groupByCategory(entries: Entry[]) {
  const varieties: Entry[] = [], processes: Entry[] = [], origins: Entry[] = [], other: Entry[] = []
  for (const entry of entries) {
    if (entry.id.startsWith('variety:')) varieties.push(entry)
    else if (entry.id.startsWith('process:')) processes.push(entry)
    else if (entry.id === 'origin') origins.push(entry)
    else other.push(entry)
  }
  return { varieties, processes, origins, other }
}
