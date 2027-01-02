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
// A place name alone is not a country. The allowlist is deliberately small:
// absence here means no suggestion, not a claim that the place cannot grow coffee.
const REGION_ONLY = new Set(['sumatra','суматра','java','ява','sulawesi','сулавеси','papua','папуа','hawaii','гавайи',
  'kivu','киву','guji','гуджи','yirgacheffe','иргачефф','sidamo','сидамо','harar','харар','aceh','ачех','antigua','антигуа'])
/** Existing coffee-region vocabulary; not a claim about a brand or origin. */
export const isKnownCoffeeRegion = (value:string) => REGION_ONLY.has(value.trim().toLowerCase().normalize('NFC'))
const COUNTRY_NAMES = new Set([...ORIGIN_WORDS].filter(word => !REGION_ONLY.has(word)).concat(['etiopía','ruanda','kenia','papua new guinea','папуа новая гвинея']))
const originHeading = /^(?:country|origin|region|origen|страна|происхождение|регион)(?:\s*\/\s*(?:country|origin|orig|region|origen))?\s*[:：?!]?$/iu
const nonOriginHeading = /^(?:roast(?:ed|ing)?|made|packed|distributed|imported|sold|tasting notes?|обжарено|упаковано|произведено)(?:\s+(?:in|by|в))?\s*[:：?!]?$/iu
const literalOrigin = (line: string) => line.trim().replace(/\.$/u,'').trimEnd()
const knownCountry = (value: string) => COUNTRY_NAMES.has(value.toLowerCase().normalize('NFC'))

export type LabelOriginChoice = { value: string; source: string }
/** An OCR choice is not a parsed or verified fact. Show the literal row and
 * let a person choose it; never apply standalone country words automatically.
 * Adjacent headings are only accepted when the next readable row is present. */
export function localLabelOriginChoices(text: string): LabelOriginChoice[] {
  const lines = text.split(/\r?\n/u).map(line => line.trim()).filter(Boolean)
  const found = new Map<string,LabelOriginChoice>()
  for (const [i,line] of lines.entries()) {
    const previous = lines[i-1] ?? ''
    const value = literalOrigin(line)
    if (!value || value.length > 160 || nonOriginHeading.test(previous)) continue
    const labelled = originHeading.test(previous)
    const parts = value.split(',').map(part => part.trim())
    const regionAndCountry = labelled && parts.length >= 2 && parts.length <= 3 &&
      knownCountry(parts.at(-1) ?? '') && parts.slice(0,-1).every(part => /^\p{L}[\p{L}\s'’\-]{1,60}$/u.test(part))
    if (!knownCountry(value) && !regionAndCountry) continue
    const key = value.toLowerCase().normalize('NFC')
    if (!found.has(key) || labelled) found.set(key,{value,source:labelled ? previous + '\n' + line : line})
  }
  return [...found.values()]
}

/** A manually selectable literal, not a structured origin proposal. Reject
 * competing/explicit provenance and obvious preceding non-origin contexts. */
export function manualCountryTextFromScan(raw:string):string|undefined {
  // The display cap can hide competing country rows anywhere after 8000 chars.
  if(raw.length>=8000)return
  const rows=raw.split(/\r?\n/u)
  const lines=rows.map(row=>row.trim()).filter(Boolean)
  const explicit=/^(?:country|origin|origen|region|страна|происхождение|регион)(?!\p{L})/iu
  const claims=lines.map((line,index)=>({line,index})).filter(({line})=>explicit.test(line))
  // The actual bilingual packaging heading can be imperfectly read as
  // ORIGEN / ORIG!. Only permit the immediately following literal country
  // as a user-selectable text choice, never a structured field assertion.
  const bilingual=/^origen\s*\/\s*orig(?:in|!)\s*[:：]?$/iu
  if(claims.length && (claims.length!==1 || !bilingual.test(claims[0].line) || !knownCountry(lines[claims[0].index+1]??'')))return
  const nonOrigin=/^(?:roast(?:ed|ing)?|made|packed|distributed|imported|sold|brand|variet(?:y|al|ies)|process(?:ing)?|blend|ingredients|сорт|разновидность|обработка|обжар\p{L}*|произвед\p{L}*|упак\p{L}*|импорт\p{L}*|купаж|состав|бренд)(?!\p{L})/iu
  const found=new Map<string,string>()
  for(const [i,row] of lines.entries()) {
    if(!knownCountry(row))continue
    const previous=lines[i-1]??''
    if(nonOrigin.test(previous)||nonOriginHeading.test(previous)||/[,;\/+&]$/u.test(previous))return
    const key=row.toLowerCase().normalize('NFC')
    if(!found.has(key))found.set(key,row)
  }
  return found.size===1?[...found.values()][0]:undefined
}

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

// Explicit process claims only: a negative claim never establishes another
// method. The raw OCR line remains available for the user's confirmation.
const processTerm = /^(?:washed|natural|honey|anaerobic|experimental|infused|other|(?:полу)?мыт\p{L}*|натураль\p{L}*|хани|анаэроб\p{L}*|эксперименталь\p{L}*|инфьюз|друг(?:ая|ой|ое))$/u
const negatedTerm = /^(?:не(?:полумыт|мыт|натураль|хани|анаэроб|эксперименталь|инфьюз)\p{L}*|unwashed|unnatural|non(?:washed|natural|anaerobic|experimental|infused|honey))$/u
const flavorNoun = /^(?:flavou?rs?|flavou?rings?|aromas?|(?:ароматизатор|аромат|вкус)(?:а|у|ом|е|ы|ов|ам|ами|ах)?)$/u
// "Natural flavors" is an ordinary product phrase, not a process assertion.
// Exclude its adjective from both positive and negative process matching.
const isFlavorModifier = (words: string[], i: number) =>
  (processTerm.test(words[i] ?? '') || negatedTerm.test(words[i] ?? '')) && flavorNoun.test(words[i + 1] ?? '')
const isTwoWordProcess = (words: string[], i: number) =>
  (words[i] === 'wet' && words[i + 1] === 'hull') || (words[i] === 'вет' && words[i + 1] === 'халл')
const isProcessTerm = (words: string[], i: number) =>
  !isFlavorModifier(words, i) && (processTerm.test(words[i] ?? '') || isTwoWordProcess(words, i))

const negations = new Set(['not', 'non', 'no', 'without', 'не', 'без'])
const clauseBreak = new Set([',', ';', '.', '!', '?', 'but', 'но'])
const processWords = (line: string) => line.toLowerCase().match(/[\p{L}\p{N}]+|[,;.!?:]/gu) ?? []
const conjunctions = new Set(['and', 'or', 'и', 'или'])
// A punctuation-separated, unlabelled flavor noun can be an OCR-split
// adjective/noun phrase. An explicitly labelled flavor clause is separate.
const hasIncompleteFlavorPhrase = (words: string[]) => words.some((word, i) =>
  (processTerm.test(word) || negatedTerm.test(word)) &&
  (words[i + 1] === ',' || words[i + 1] === ';') &&
  flavorNoun.test(words[i + 2] ?? '') && words[i + 3] !== ':')
// The trailing shorthand ("washed not fully") needs explicit qualifiers.
// A preceding negation is ambiguous if it reaches a process in the same
// clause, even when OCR supplies an unfamiliar intervening qualifier.
const modifiers = new Set(['at', 'all', 'fully', 'completely', 'entirely', 'wholly', 'partially', 'partly', 'semi', 'quite', 'really', 'sufficiently', 'exactly',
  'and', 'or', 'полностью', 'совсем', 'вполне', 'вовсе', 'частично', 'целиком', 'достаточно', 'совершенно', 'отчасти', 'точно', 'до', 'конца', 'и', 'или'])
const hasNegatedProcess = (words: string[]) => words.some((word, i) => {
  if (!isFlavorModifier(words, i) && negatedTerm.test(word)) return true
  if (!negations.has(word)) return false
  let end = i + 1
  while (end < words.length && !clauseBreak.has(words[end])) {
    if (isProcessTerm(words, end)) return true
    end++
  }
  // Keep the scope local: a separate positive clause or a flavor-noun
  // phrase does not establish a negated process.
  if (!words.slice(i + 1, end).every(part => modifiers.has(part))) return false
  let previous = i - 1
  while (previous >= 0 && (clauseBreak.has(words[previous]) || conjunctions.has(words[previous]))) previous--
  // An incomplete negative fragment around OCR punctuation is still
  // ambiguous when adjacent to a process ("not, washed" / "washed, not fully").
  let following = end
  while (following < words.length && clauseBreak.has(words[following])) following++
  return isProcessTerm(words, previous) || isTwoWordProcess(words, previous - 1) || isProcessTerm(words, following)
})

/* OCR often keeps only the root of a process word, so map the root to the enum value. */
const processOf = (value: string): BeanProcess | undefined => {
  const key = value.toLowerCase()
  if (isBeanProcess(key)) return key
  // An explicit additive qualifier is not permission to discard it. Only
  // combine the two separately recognised claims our process enum supports.
  if (key.includes('+')) {
    const parts = key.split('+').map(part => part.trim())
    const anaerobic = /^(?:anaerobic|анаэробн(?:ая|ый|ое))$/u
    if (parts.length !== 2 || !parts.some(part => anaerobic.test(part))) return undefined
    const base = parts.find(part => !anaerobic.test(part)) ?? ''
    if (/^(?:natural|натуральн(?:ая|ый|ое))$/u.test(base)) return 'natural-anaerobic'
    if (/^(?:washed|мыт(?:ая|ый|ое))$/u.test(base)) return 'washed-anaerobic'
    if (/^(?:honey|хани)$/u.test(base)) return 'honey-anaerobic'
    return undefined
  }
  const words = processWords(key)
  if (hasNegatedProcess(words) || hasIncompleteFlavorPhrase(words)) return undefined
  const claims = words.filter((_, i) => !isFlavorModifier(words, i))
  const anaerobic = claims.some(word => word.includes('анаэроб') || word === 'anaerobic')
  const natural = claims.some(word => word.includes('натураль') || word === 'natural')
  const honey = claims.some(word => word.includes('хани') || word === 'honey')
  const washed = claims.some(word => word.includes('мыт') || word === 'washed')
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
  const varietyLine = fieldWithLine('variety|разновидность|сорт')
  // An unfinished list (a literal comma, slash, plus or ampersand) is
  // evidence that more of the value may be missing; never save the fragment.
  const varietyMatch = varietyLine && !/[,;/+&]\s*\.?\s*$/u.test(varietyLine.value) ? varietyLine : undefined

  // Sparse multi-column reading can separate a bare fermentation modifier
  // from its labelled base process. Do not join unrelated rows or downgrade
  // it to a plain base process: leave the field for manual confirmation.
  if ([...processes].some(process => process === 'natural' || process === 'washed' || process === 'honey') &&
    text.split(/\r?\n/u).some(line => /^(?:anaerobic|анаэробн(?:ая|ый|ое))$/iu.test(line.trim()))) {
    processConflict = true
  }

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
  const words = processWords(line)
  const bare = wordsOf(line)
  const bareProcess = (bare.length === 1 && isProcessTerm(bare, 0)) || (bare.length === 2 && isTwoWordProcess(bare, 0))
  const compoundProcess = line.includes('+') && words.some((_, i) => isProcessTerm(words, i))
  return !bareProcess && !compoundProcess && !processOf(line) && !hasNegatedProcess(words) && !hasIncompleteFlavorPhrase(words) && !words.some((_, i) => isFlavorModifier(words, i)) &&
    !hasWord(line, ORIGIN_WORDS) && !hasWord(line, VARIETY_WORDS) && !hasWord(line, SERVICE_WORDS)
}

const headingName = (text: string): string | undefined => {
  const headings = [...new Set(text.split(/\r?\n/).map(line => line.trim()).filter(Boolean))].filter(isHeading)
  return headings.length === 1 ? headings[0] : undefined
}
