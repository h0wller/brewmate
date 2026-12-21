import { EMPTY_PACKAGE_LABEL, readPackageLabel, type PackageLabel } from './packageLabel'
import { parseBeanElevation } from '../beans/beanFacts'
import { isBeanProcess, type BeanProcess } from '../beans/processLabel'

/* Rows that are an origin, variety or packaging line must never become the coffee name. */
const ORIGIN_WORDS = new Set([
  'rwanda', 'руанда', 'kenya', 'кения', 'ethiopia', 'эфиопия', 'colombia', 'колумбия',
  'brazil', 'бразилия', 'burundi', 'бурунди', 'uganda', 'уганда', 'tanzania', 'танзания',
  'indonesia', 'индонезия', 'sumatra', 'суматра', 'java', 'ява', 'sulawesi', 'сулавеси',
  'papua', 'папуа', 'guatemala', 'гватемала', 'honduras', 'гондурас', 'nicaragua', 'никарагуа',
  'costa rica', 'коста рика', 'panama', 'панама', 'peru', 'перу', 'bolivia', 'боливия',
  'ecuador', 'эквадор', 'mexico', 'мексика', 'india', 'индия', 'yemen', 'йемен',
  'vietnam', 'вьетнам', 'china', 'китай', 'myanmar', 'мьянма', 'malawi', 'малави',
  'zambia', 'замбия', 'zimbabwe', 'зимбабве', 'congo', 'конго', 'cameroon', 'камерун',
  'jamaica', 'ямайка', 'hawaii', 'гавайи', 'australia', 'австралия', 'timor', 'тимор',
  'laos', 'лаос', 'thailand', 'таиланд', 'philippines', 'филиппины', 'nepal', 'непал',
  'kivu', 'киву', 'guji', 'гуджи', 'yirgacheffe', 'иргачефф', 'sidamo', 'сидамо',
  'harar', 'харар', 'aceh', 'ачех', 'antigua', 'антигуа',
])
const VARIETY_WORDS = new Set([
  'bourbon', 'бурбон', 'gesha', 'geisha', 'гейша', 'heirloom', 'castillo', 'кастильо',
  'typica', 'типика', 'caturra', 'катурра', 'catuai', 'катуаи', 'pacamara', 'пакамара',
  'pacas', 'пакас', 'sl28', 'sl34', 'ruiru', 'batian', 'mundo novo', 'maragogipe',
  'марагоджип', 'pache', 'паче', 'villa sarchi', 'pacifico', 'пасифико',
])
const SERVICE_WORDS = new Set([
  'name', 'название', 'country', 'origin', 'region', 'страна', 'регион', 'происхождение',
  'variety', 'разновидность', 'сорт', 'process', 'processing', 'обработка',
  'altitude', 'elevation', 'высота', 'roast', 'roasting', 'обжарка', 'обжарено',
  'notes', 'заметки', 'lot', 'лот', 'coffee', 'кофе', 'roasters', 'roastery', 'обжарщик',
  'cafe', 'café', 'кофейня', 'specialty', 'speciality', 'organic', 'органик',
  'arabica', 'арабика', 'espresso', 'эспрессо', 'filter', 'weight', 'вес', 'net', 'нетто',
  'mass', 'масса', 'date', 'дата', 'product', 'продукт', 'made', 'произведено',
  'packed', 'упаковано', 'best', 'before', 'до',
])

/* OCR often keeps only the root of a process word, so map the root to the enum value. */
const processOf = (value: string): BeanProcess | undefined => {
  const key = value.toLowerCase()
  if (isBeanProcess(key)) return key
  const words = key.split(/[^\p{L}\p{N}]+/u)
  if (key.includes('натураль') || words.includes('natural')) return 'natural'
  if (key.includes('хани') || words.includes('honey')) return 'honey'
  if (key.includes('мыт') || words.includes('washed')) return 'washed'
  return undefined
}

/** Only unambiguous, explicitly labelled lines. The user must confirm even these. */
export function localLabelFields(text: string): PackageLabel {
  const space = '[^\\S\\r\\n]'
  const separator = `${space}*(?::|[–—]|-(?=${space}))${space}*`
  const matches = (keys: string, allowSpaceOnly = false) => {
    const gap = allowSpaceOnly ? `(?:${separator}|${space}+)` : separator
    const pattern = new RegExp(`^(?:${keys})${gap}([^\\r\\n]+)$`, 'gimu')
    return [...text.matchAll(pattern)].map(row => row[1].trim()).filter(Boolean)
  }
  const unique = (keys: string, allowSpaceOnly = false) => [...new Set(matches(keys, allowSpaceOnly))]
  const field = (keys: string, allowSpaceOnly = false) => {
    const values = unique(keys, allowSpaceOnly)
    return values.length === 1 ? values[0] : undefined
  }
  const processes = new Set<BeanProcess>()
  let processConflict = false
  for (const value of matches('process(?:ing)?|обработка|способ обработки')) {
    const process = processOf(value)
    if (process) processes.add(process)
    else processConflict = true // an unreadable claim must not be overridden by another line
  }
  // Sparse OCR can put a numeric row between the heading and the translation pair.
  const rows = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).join('\n')
  const pairs = /^proceso *\/ *process *:\n(?:\d+\n)?([^/\n:]+\/[^/\n:]+)$/gim
  for (const [, pair] of rows.matchAll(pairs)) {
    // An unsupported pair can flag a conflict but must never become a new process.
    if (/^lavado *\/ *washed$/i.test(pair)) processes.add('washed')
    else processConflict = true
  }
  const height = field('altitude|elevation|высота', true)
  const metres = height?.match(/^([\d–—\-\s]+)\s*(?:m|м|masl)$/iu)?.[1]?.trim()
  const names = unique('name|coffee name|название')
  const name = names.length === 1 ? names[0] : names.length ? undefined : headingName(text)
  return readPackageLabel({
    name,
    origin: field('country|origin|region|страна|происхождение|регион'),
    variety: field('variety|разновидность|сорт')?.replace(/:+$/u, '').trimEnd(),
    elevationM: metres ? parseBeanElevation(metres) : undefined,
    process: !processConflict && processes.size === 1 ? [...processes][0] : undefined,
  }) ?? EMPTY_PACKAGE_LABEL
}

const letters = (line: string) => line.match(/\p{L}/gu)?.length ?? 0
const wordsOf = (line: string) => line.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
const hasWord = (line: string, list: Set<string>) => {
  const padded = ` ${wordsOf(line).join(' ')} `
  return [...list].some(word => padded.includes(` ${word} `))
}

/* A single unlabelled heading, only when it cannot be a place, variety, process or service row. */
const isHeading = (line: string): boolean => {
  if (letters(line) < 3) return false
  if (/[:：]/u.test(line) || /\p{L}[^\S\r\n]+[-–—]|[-–—][^\S\r\n]+\p{L}/u.test(line)) return false
  if (letters(line) / line.replace(/\s+/gu, '').length < 0.5) return false
  if (/^\d[\d\s.,–—-]*(?:m|м|masl|ft|фут[а-я]*)$/iu.test(line) || parseBeanElevation(line)) return false
  return !processOf(line) && !hasWord(line, ORIGIN_WORDS) && !hasWord(line, VARIETY_WORDS) && !hasWord(line, SERVICE_WORDS)
}

const headingName = (text: string): string | undefined => {
  const headings = [...new Set(text.split(/\r?\n/).map(line => line.trim()).filter(Boolean))].filter(isHeading)
  return headings.length === 1 ? headings[0] : undefined
}
