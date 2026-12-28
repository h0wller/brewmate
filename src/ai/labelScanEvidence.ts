import { localLabelOriginChoices, type LabelOriginChoice } from './localLabelText'

type Read = { text: string; names: string[] }
export type LabelScanEvidence = Read[]

/** Enhancement is another reading of the same selected area, not a new label.
 * Keep earlier literal evidence distinct; normal reads/new crops replace it. */
export function recordLabelRead(previous: LabelScanEvidence, text: string, names: string[], enhanced: boolean): LabelScanEvidence {
  const next = { text, names }
  if (!enhanced) return [next]
  const last = previous.at(-1)
  if (last?.text === text && last.names.join('\n') === names.join('\n')) return previous
  const reads = [...previous, next]
  // Bound memory if a person repeatedly enhances the same label; retain the
  // first reading and three most recent distinct readings.
  return reads.length <= 4 ? reads : [reads[0], ...reads.slice(-3)]
}

export function evidenceNames(reads: LabelScanEvidence): string[] {
  // Name extraction is a broader heuristic: do not accumulate its noisy guesses.
  return reads.at(-1)?.names ?? []
}

export function evidenceOrigins(reads: LabelScanEvidence): LabelOriginChoice[] {
  const found = new Map<string, LabelOriginChoice>()
  // Parse each pass separately so a heading from one pass cannot supply
  // evidence for a line from another.
  for (const read of reads) {
    for (const choice of localLabelOriginChoices(read.text)) {
      const key = choice.value.toLowerCase().normalize('NFC')
      if (!found.has(key)) found.set(key, choice)
    }
  }
  return [...found.values()]
}

export function evidenceText(reads: LabelScanEvidence, en: boolean): string {
  const nonempty = [...new Set(reads.map(read => read.text).filter(text => text.trim()))]
  if (nonempty.length <= 1) return nonempty[0] ?? ''
  return nonempty.map((text, i) => `--- ${en ? 'Reading' : 'Чтение'} ${i+1} ---\n${text}`).join('\n\n')
}
