import { EMPTY_PACKAGE_LABEL, readPackageLabel, type PackageLabel } from './packageLabel'
import { parseBeanElevation } from '../beans/beanFacts'

/** Only unambiguous, explicitly labelled lines. The user must confirm even these. */
export function localLabelFields(text: string): PackageLabel {
  const space = '[^\\S\\r\\n]'
  const separator = `${space}*(?::|[–—]|-(?=${space}))${space}*`
  const field = (keys: string, allowSpaceOnly = false, fallback?: string) => {
    const gap = allowSpaceOnly ? `(?:${separator}|${space}+)` : separator
    const pattern = new RegExp(`^(?:${keys})${gap}([^\\r\\n]+)$`, 'gimu')
    const values = [...new Set([...text.matchAll(pattern)].map(row => row[1].trim()).filter(Boolean))]
    if (!values.length) return fallback
    return values.length === 1 ? values[0] : undefined
  }
  // Sparse OCR can split bilingual columns and put a numeric row between the two labels.
  // Require the complete translation pair, then use the usual conflict check.
  const rows = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).join('\n')
  const columns = rows.split(/^proceso *\/ *process *:\n/im)
  const bilingualWashed = columns.length === 2 && /^(?:\d+\n)?lavado *\/ *washed(?:\n|$)/i.test(columns[1])
  const processing = field('process(?:ing)?|обработка|способ обработки', false, bilingualWashed ? 'washed' : undefined)?.toLowerCase()
  const process = processing === 'мытая' || processing === 'мытый' ? 'washed'
    : processing === 'натуральная' || processing === 'натуральный' ? 'natural'
    : processing === 'хани' ? 'honey' : processing
  const height = field('altitude|elevation|высота', true)
  const metres = height?.match(/^([\d–—\-\s]+)\s*(?:m|м|masl)$/iu)?.[1]?.trim()
  return readPackageLabel({
    name: field('name|coffee name|название'),
    origin: field('country|origin|region|страна|происхождение|регион'),
    variety: field('variety|разновидность|сорт')?.replace(/:+$/u, '').trimEnd(),
    elevationM: metres ? parseBeanElevation(metres) : undefined,
    process: bilingualWashed && process !== 'washed' ? undefined : process,
  }) ?? EMPTY_PACKAGE_LABEL
}
