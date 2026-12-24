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

// An explicit negative processing claim is not evidence for the positive
// process, nor does it establish another method. Keep the original OCR line.
const processTerm = /^(?:washed|natural|honey|anaerobic|(?:полу)?мыт\p{L}*|натураль\p{L}*|хани|анаэроб\p{L}*)$/u
const negations = new Set(['not', 'non', 'no', 'without', 'не', 'без'])
const modifiers = new Set(['fully', 'completely', 'semi', 'полностью', 'совсем'])
const hasNegatedProcess = (words: string[]) => words.some((word, i) =>
  /^(?:не(?:полумыт|мыт|натураль|хани|анаэроб)\p{L}*|unwashed|nonwashed|unnatural|nonanaerobic)$/u.test(word) ||
  (negations.has(word) && (processTerm.test(words[i + 1] ?? '') ||
    (modifiers.has(words[i + 1] ?? '') && processTerm.test(words[i + 2] ?? '')))))

/* OCR often keeps only the root of a process word, so map the root to the enum value. */
const processOf = (value: string): BeanProcess | undefined => {
  const key = value.toLowerCase()
  if (isBeanProcess(key)) return key
  const words = key.split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  if (hasNegatedProcess(words)) return undefined
  const anaerobic = key.includes('анаэроб') || words.includes('anaerobic')
  const natural = key.includes('натураль') || words.includes('natural')
  const honey = key.includes('хани') || words.includes('honey')
  const washed = key.includes('мыт') || words.includes('washed')
  if (Number(natural) + Number(honey) + Number(washed) > 1) return
  if (natural) return anaerobic ? 'natural-anaerobic' : 'natural'
  if (honey) return anaerobic ? 'honey-anaerobic' : 'honey'
  if (washed) return anaerobic ? 'washed-anaerobic' : 'washed'
  if (anaerobic) return 'anaerobic'
  return undefined
}

/** Actual OCR line that produced a field value. Never invent a quote. */
export interface LabelFieldSources {
  origin?: string
  variety?: string
  process?: string
  elevationM?: string
  roastDate?: string
}

interface MatchWithLine {
  value: string
  line: string
}

/** Only unambiguous, explicitly labelled lines. The user must confirm even these. */
export function localLabelFieldsWithSources(text: string): {
  label: PackageLabel
  sources: LabelFieldSources
} {
  const space = '[^\\S\\r\\n]'
  const separator = `${space}*(?::|[–—]|-(?=${space}))${space}*`
  const matchesWithLine = (keys: string, allowSpaceOnly = false): MatchWithLine[] => {
    const gap = allowSpaceOnly ? `(?:${separator}|${space}+)` : separator
    const pattern = new RegExp(`^(?:${keys})${gap}([^\\r\\n]+)$`, 'gimu')
    return [...text.matchAll(pattern)]
      .map(row => ({ value: row[1].trim(), line: row[0].trim() }))
      .filter(m => m.value)
  }
  const uniqueWithLine = (keys: string, allowSpaceOnly = false): MatchWithLine[] => {
    const seen = new Set<string>()
    const result: MatchWithLine[] = []
    for (const m of matchesWithLine(keys, allowSpaceOnly)) {
      if (!seen.has(m.value)) {
        seen.add(m.value)
        result.push(m)
      }
    }
    return result
  }
  const fieldWithLine = (keys: string, allowSpaceOnly = false): MatchWithLine | undefined => {
    const values = uniqueWithLine(keys, allowSpaceOnly)
    return values.length === 1 ? values[0] : undefined
  }

  const processes = new Set<BeanProcess>()
  const processLines: string[] = []
  let processConflict = false
  for (const m of matchesWithLine('process(?:ing)?|обработка|способ обработки')) {
    const process = processOf(m.value)
    if (process) {
      processes.add(process)
      processLines.push(m.line)
    } else {
      processConflict = true // an unreadable claim must not be overridden by another line
    }
  }
  // Some printed labels use an OCR-readable separator followed by the process
  // on its own row. Do not treat generic "natural coffee" packaging as a fact.
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    const marker = line.match(/^[=•–—-]\s*(натуральн(?:ый|ая|ое)|мыт(?:ый|ая|ое)|natural|washed|honey|хани)$/iu)
    if (!marker) continue
    const process = processOf(marker[1])
    if (process) { processes.add(process); processLines.push(line) }
  }
  // Sparse OCR can put a numeric row between the heading and the translation pair.
  const rows = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).join('\n')
  const pairs = /^proceso *\/ *process *:\n(?:\d+\n)?([^/\n:]+\/[^/\n:]+)$/gim
  for (const match of rows.matchAll(pairs)) {
    const pair = match[1]
    // An unsupported pair can flag a conflict but must never become a new process.
    if (/^lavado *\/ *washed$/i.test(pair)) {
      processes.add('washed')
      processLines.push(pair)
    } else {
      processConflict = true
    }
  }
  const heightMatch = fieldWithLine('altitude|elevation|высота', true)
  const height = heightMatch?.value
  const metres = height?.match(/^([\d–—\-\s]+)\s*(?:m|м|masl)$/iu)?.[1]?.trim()
  const names = uniqueWithLine('name|coffee name|название')
  const name = names.length === 1 ? names[0].value : names.length ? undefined : headingName(text)

  const originMatch = fieldWithLine('country|origin|region|страна|происхождение|регион')
  const varietyMatch = fieldWithLine('variety|разновидность|сорт')

  const roastDateMatch = fieldWithLine('дата\\s+(?:изготовления\\s*\\/\\s*)?обжарки|(?:\\p{L}{1,15}\\s*\\/\\s*)?обжарки|roast(?:ed)? date|roasted on')
  const date = roastDateMatch?.value.trim().replace(/\.$/u, '')
  const dmy = date?.match(/^(\d{2})\.(\d{2})\.(\d{4})$/u)
  const roastDate = dmy ? `${dmy[3]}-${dmy[2]}-${dmy[1]}` : date

  const label = readPackageLabel({
    name,
    roastDate,
    origin: originMatch?.value,
    variety: varietyMatch?.value.replace(/:+$/u, '').trimEnd(),
    elevationM: metres ? parseBeanElevation(metres) : undefined,
    process: !processConflict && processes.size === 1 ? [...processes][0] : undefined,
  }) ?? EMPTY_PACKAGE_LABEL

  const sources: LabelFieldSources = {}
  if (originMatch && label.origin) sources.origin = originMatch.line
  if (varietyMatch && label.variety) sources.variety = varietyMatch.line
  if (!processConflict && processes.size === 1 && label.process && processLines.length > 0) {
    sources.process = processLines[0]
  }
  if (roastDateMatch && label.roastDate) sources.roastDate = roastDateMatch.line
  if (heightMatch && label.elevationM) sources.elevationM = heightMatch.line

  return { label, sources }
}

/** Only unambiguous, explicitly labelled lines. The user must confirm even these. */
export function localLabelFields(text: string): PackageLabel {
  return localLabelFieldsWithSources(text).label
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
  return !processOf(line) && !hasNegatedProcess(wordsOf(line)) && !hasWord(line, ORIGIN_WORDS) && !hasWord(line, VARIETY_WORDS) && !hasWord(line, SERVICE_WORDS)
}

const headingName = (text: string): string | undefined => {
  const headings = [...new Set(text.split(/\r?\n/).map(line => line.trim()).filter(Boolean))].filter(isHeading)
  return headings.length === 1 ? headings[0] : undefined
}
