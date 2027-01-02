import { formatBeanElevation, parseBeanElevation } from '../beans/beanFacts'
import { readPackageLabel } from './packageLabel'
import type { VisionBenchRecord } from './visionBenchStore'

export const LOCAL_BENCH_PROVIDER = 'local-ocr' // historical Tesseract results only
export const PADDLE_BENCH_PROVIDER = 'local-paddle-v5-cyrillic'

type Reference = Pick<VisionBenchRecord, 'verified' | 'coffeeName' | 'country' | 'region' | 'process' | 'variety' | 'altitude'>
const normalize = (text: string) => text.normalize('NFKC').trim().toLocaleLowerCase('ru').replace(/ё/gu, 'е')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

export function localBenchScore(reference: Reference, result: unknown) {
  const label = readPackageLabel(result)
  if (!reference.verified || !label) return null
  const keys = [reference.country, reference.region].map(normalize).filter(Boolean)
  const fields = [
    { field: 'Название', expected: reference.coffeeName, found: label.name },
    { field: 'Происхождение', expected: keys.join(' · '), found: label.origin },
    { field: 'Разновидность', expected: reference.variety, found: label.variety ?? '' },
    { field: 'Обработка', expected: reference.process, found: label.process ?? '' },
    { field: 'Высота', expected: formatBeanElevation(parseBeanElevation(reference.altitude)), found: formatBeanElevation(label.elevationM) },
  ].filter(row => normalize(row.expected)).map(row => {
    const found = normalize(row.found)
    const matches = row.field === 'Происхождение'
      ? keys.every(part => (' ' + found + ' ').includes(' ' + part + ' '))
      : found === normalize(row.expected)
    const status = !found ? 'Пусто' : matches ? 'Совпало' : 'Отличается'
    return { ...row, status }
  })
  return {
    fields,
    correct: fields.filter(f => f.status === 'Совпало').length,
    missing: fields.filter(f => f.status === 'Пусто').length,
    different: fields.filter(f => f.status === 'Отличается').length,
  }
}
