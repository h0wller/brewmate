import { readExtractionHistory } from '../extraction/history'
import { calculateCupExtraction, readExtractionMeasurement } from '../extraction/measurement'
import type { BrewLog } from '../types'
import { fmt } from '../useBrewTimer'
import { readDecision } from './cupDecision'
import { hasCalculatedBrewLogFinalG, hasUserReportedBrewLogField } from './provenance'
import type { CupSeries } from './series'
import { TASTE_LABEL } from './taste'

export const NOT_MEASURED = 'не измерено'
export const NOT_RECORDED = 'не записано'
export const FIELD_LABEL = { doseG: 'Доза кофе', tempC: 'Температура воды', grind: 'Настройка помола' }

const decimal = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 })
export const num = (value: unknown, unit: string) =>
  typeof value === 'number' && Number.isFinite(value) ? decimal.format(value) + unit : NOT_RECORDED

export const reportDate = (ts: number) => Number.isFinite(ts) && ts > 0
  ? new Date(ts).toLocaleString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  : 'без даты'

/**
 * Deliberately stricter than the series' "plan to try tomorrow": a printed sheet
 * is read without the app around it, so a preference needs at least two
 * comparable cups in every variant and two «Повторить» for the leader.
 */
export function seriesConclusion({ groups, candidate, choices }: CupSeries): { preferred?: string; text: string } {
  if (!groups.length) return { text: 'Сопоставимых чашек нет.' }
  if (groups.length < 2) return { text: 'Сравнивать не с чем: все сопоставимые чашки относятся к одному варианту.' }
  if (groups.some(group => group.cups.length < 2)) {
    return { text: 'Данных мало: в каждом варианте нужно не меньше двух сопоставимых чашек.' }
  }
  if (choices) return { text: 'Число отметок «Повторить» и их доля указывают на разные варианты.' }
  const leader = candidate && groups.find(group => group.cups.some(cup => cup.log.id === candidate.id))
  if (!leader) {
    return { text: groups.some(group => group.repeats)
      ? 'У нескольких вариантов поровну отметок «Повторить».'
      : 'Отметок «Повторить» нет.' }
  }
  if (leader.repeats < 2) return { text: 'Одной отметки «Повторить» мало для вывода.' }
  return { preferred: leader.value, text: `«Повторить» отмечено в ${leader.repeats} из ${leader.cups.length} чашек этого варианта.` }
}

function extractionFacts(log: BrewLog) {
  const { records, warning, unanchored } = readExtractionHistory(log)
  if (warning) return { tds: ['не прочитано'], ey: ['не прочитано'], note: warning }
  const tds: string[] = []
  const ey: string[] = []
  for (const record of records) {
    const measurement = readExtractionMeasurement(record.measurement)
    if (!measurement) {
      tds.push('неподдерживаемый формат')
      continue
    }
    const reading = measurement.readings[measurement.selectedReadingIndex]
    tds.push(`${decimal.format(reading.tdsPercent)} % · ${reading.source === 'ble' ? 'прибор по Bluetooth' : 'введено вручную'}`)
    const result = calculateCupExtraction(measurement)
    if (result) ey.push(`${decimal.format(result.yieldPercent)} % · расчёт`)
  }
  return {
    tds: tds.length ? tds : [NOT_MEASURED],
    ey: ey.length ? ey : ['не рассчитан'],
    note: unanchored ? 'Есть старые замеры без привязки к чашке, они не показаны.' : undefined,
  }
}

function sensory(log: BrewLog, field: 'rating' | 'taste') {
  const value = log[field]
  if (value === undefined) return 'не оценено'
  if (!hasUserReportedBrewLogField(log, field)) return 'не учтено: источник не подтверждён'
  return field === 'rating' ? `${log.rating} из 5` : TASTE_LABEL[log.taste!]
}

export function cupFacts(log: BrewLog) {
  const decision = readDecision(log)
  const mass = typeof log.finalG === 'number' && Number.isFinite(log.finalG)
    ? `${num(log.finalG, ' г')} · ${hasCalculatedBrewLogFinalG(log) ? 'последняя точка весов' : 'источник не подтверждён'}`
    : NOT_MEASURED
  return {
    time: Number.isFinite(log.durationS) && log.durationS > 0 ? fmt(log.durationS) : NOT_MEASURED,
    mass,
    ...extractionFacts(log),
    rating: sensory(log, 'rating'),
    taste: sensory(log, 'taste'),
    decision: decision === undefined ? 'не прочитано' : decision ?? 'нет вердикта',
    notes: typeof log.notes === 'string' ? log.notes.trim() : '',
  }
}
