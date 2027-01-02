import { readExtractionHistory } from '../extraction/history'
import { calculateCupExtraction, readExtractionMeasurement, readMassObservation } from '../extraction/measurement'
import { formatMeasurementNumber } from '../extraction/measurementFormat'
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

export const validTime = (ts: unknown): ts is number =>
  typeof ts === 'number' && ts > 0 && !Number.isNaN(new Date(ts).getTime())
export const reportDate = (ts: unknown) => validTime(ts)
  ? new Date(ts).toLocaleString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  : 'без даты'

/**
 * Deliberately stricter than the series' "plan to try tomorrow": a printed sheet
 * is read without the app around it, so a preference needs at least two
 * comparable cups in every variant and two «Повторить» for the leader.
 */
export function seriesConclusion({ groups, candidate, choices, mixedVotes }: CupSeries): { preferred?: string; text: string } {
  if (!groups.length) return { text: 'Сопоставимых чашек нет.' }
  if (groups.length < 2) return { text: 'Сравнивать не с чем: все сопоставимые чашки относятся к одному варианту.' }
  if (groups.some(group => group.cups.length < 2)) {
    return { text: 'Данных мало: в каждом варианте нужно не меньше двух сопоставимых чашек.' }
  }
  if (mixedVotes) return { text: 'Отметки одного варианта противоречивы. Предпочтительный план не определён.' }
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
  const empty = { tds: NOT_MEASURED, dryDose: NOT_RECORDED, beverageMass: NOT_RECORDED, ey: 'не рассчитан' }
  if (warning) return { measurements: [{ ...empty, tds: 'не прочитано', ey: 'не прочитано' }], note: warning }
  const reportedMass = (mass?: { grams: number }) => mass ? `${formatMeasurementNumber(mass.grams)} г · со слов пользователя` : NOT_RECORDED
  const measurements = records.map(record => {
    const measurement = readExtractionMeasurement(record.measurement)
    const masses = readMassObservation(record.measurement)
    if (masses) return { ...empty, tds:'не записан', dryDose: reportedMass(masses.actualDryDose), beverageMass: reportedMass(masses.beverageMass) }
    if (!measurement) return { ...empty, tds: 'неподдерживаемый формат' }
    const reading = measurement.readings[measurement.selectedReadingIndex]
    const result = calculateCupExtraction(measurement)
    return {
      tds: `${formatMeasurementNumber(reading.tdsPercent)} % · ${reading.source === 'ble' ? 'прибор по Bluetooth' : 'введено вручную'}`,
      dryDose: reportedMass(measurement.actualDryDose),
      beverageMass: reportedMass(measurement.beverageMass),
      ey: result ? `${formatMeasurementNumber(result.yieldPercent)} % · расчёт` : 'не рассчитан',
    }
  })
  return {
    measurements,
    note: unanchored ? 'Есть старые замеры без привязки к чашке, они не показаны.' : undefined,
  }
}

function sensory(log: BrewLog, field: 'rating' | 'taste') {
  const value = log[field]
  if (value === undefined) return 'не оценено'
  if (!hasUserReportedBrewLogField(log, field)) return 'не учтено: источник не подтверждён'
  if (field === 'rating') return Number.isInteger(log.rating) && log.rating! >= 1 && log.rating! <= 5 ? `${log.rating} из 5` : 'не учтено: значение некорректно'
  return TASTE_LABEL[log.taste!] ?? 'не учтено: значение некорректно'
}

export function cupFacts(log: BrewLog) {
  const decision = readDecision(log)
  const mass = typeof log.finalG === 'number' && Number.isFinite(log.finalG) && log.finalG > 0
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
