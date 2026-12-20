import { EMPTY_PACKAGE_LABEL, readPackageLabel, type PackageLabel } from './packageLabel'
import { parseBeanElevation } from '../beans/beanFacts'

/** Only unambiguous, explicitly labelled lines. The user must confirm even these. */
export function localLabelFields(text: string): PackageLabel {
  const space = '[^\\S\\r\\n]'
  const separator = `${space}*(?::|[–—]|-(?=${space}))${space}*`
  const matches = (keys: string, allowSpaceOnly = false) => {
    const gap = allowSpaceOnly ? `(?:${separator}|${space}+)` : separator
    const pattern = new RegExp(`^(?:${keys})${gap}([^\\r\\n]+)$`, 'gimu')
    return [...text.matchAll(pattern)].map(row => row[1].trim()).filter(Boolean)
  }
  const field = (keys: string, allowSpaceOnly = false) => {
    const values = [...new Set(matches(keys, allowSpaceOnly))]
    return values.length === 1 ? values[0] : undefined
  }
  const processes = new Set(matches('process(?:ing)?|обработка|способ обработки').map(value => {
    const key = value.toLowerCase()
    return key === 'мытая' || key === 'мытый' ? 'washed'
      : key === 'натуральная' || key === 'натуральный' ? 'natural'
      : key === 'хани' ? 'honey' : key
  }))
  // Sparse OCR can put a numeric row between the heading and the translation pair.
  const rows = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).join('\n')
  const pairs = /^proceso *\/ *process *:\n(?:\d+\n)?([^/\n:]+\/[^/\n:]+)$/gim
  for (const [, pair] of rows.matchAll(pairs)) {
    // An unsupported pair can flag a conflict but must never become a new process.
    processes.add(/^lavado *\/ *washed$/i.test(pair) ? 'washed' : pair)
  }
  const height = field('altitude|elevation|высота', true)
  const metres = height?.match(/^([\d–—\-\s]+)\s*(?:m|м|masl)$/iu)?.[1]?.trim()
  return readPackageLabel({
    name: field('name|coffee name|название'),
    origin: field('country|origin|region|страна|происхождение|регион'),
    variety: field('variety|разновидность|сорт')?.replace(/:+$/u, '').trimEnd(),
    elevationM: metres ? parseBeanElevation(metres) : undefined,
    process: processes.size === 1 ? [...processes][0] : undefined,
  }) ?? EMPTY_PACKAGE_LABEL
}
