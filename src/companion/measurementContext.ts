import type { BrewLog } from '../types'
import { readExtractionHistory } from '../extraction/history'
import { calculateCupExtraction, readExtractionMeasurement, readMassObservation } from '../extraction/measurement'
import { EXTRACTION_RECORDS_KEY } from '../extraction/storedHistoryReader'
import { formatMeasurementNumber as number } from '../extraction/measurementFormat'

const visibleLimit = 3

/** Only confirmed, cup-anchored observations; no raw identifiers, instrument
 * packets, other cups, inferred masses or interpretation of unknown versions. */
export function measurementContext(log: BrewLog): string {
  const { records, warning, unanchored } = readExtractionHistory(log)
  if (warning) return 'Замеры напитка не прочитаны: ' + warning
  const known = records.flatMap(record => {
    const measurement = readExtractionMeasurement(record.measurement)
    return measurement ? [measurement] : []
  })
  const masses = records.flatMap(record => { const mass = readMassObservation(record.measurement); return mass ? [mass] : [] })
  const parts: string[] = []
  if (known.length === 0) parts.push(records.length !== masses.length || unanchored
    ? 'Нет замеров напитка с подтверждённой привязкой и поддерживаемым форматом.'
    : masses.length ? 'Замеров TDS напитка не сохранено.' : 'Замеров напитка не сохранено.')
  else {
    parts.push(known.length > visibleLimit
      ? 'Сохранённые замеры напитка (не воды), показано ' + visibleLimit + ' из ' + known.length + ' по порядку хранения:'
      : 'Сохранённые замеры напитка (не воды):')
    for (const [i, measurement] of known.slice(-visibleLimit).entries()) {
      const reading = measurement.readings[measurement.selectedReadingIndex]
      const source = reading.source === 'ble' ? 'DiFluid R2, Bluetooth, ' + (reading.evidence.mode === 'average' ? 'среднее прибора, ' : '') + 'подтверждено пользователем'
        : reading.instrument === 'difluid-r2' ? 'DiFluid R2, введено вручную' : 'рефрактометр, введено вручную'
      const facts = ['TDS напитка ' + number(reading.tdsPercent) + '% (' + source + ')']
      if (measurement.actualDryDose) facts.push('фактическая доза ' + number(measurement.actualDryDose.grams) + ' г (со слов пользователя)')
      if (measurement.beverageMass) facts.push('масса напитка ' + number(measurement.beverageMass.grams) + ' г (со слов пользователя)')
      const result = calculateCupExtraction(measurement)
      facts.push(result ? 'расчётный EY ' + number(result.yieldPercent) + '% (растворённое в напитке)' : 'EY не рассчитан')
      parts.push('Замер ' + (known.length - Math.min(known.length, visibleLimit) + i + 1) + ': ' + facts.join('; ') + '.')
    }
    const selected = known.map(m => m.readings[m.selectedReadingIndex])
    const differentTds = new Set(selected.map(r => r.tdsPercent)).size > 1
    const differentInstruments = new Set(selected.map(r => r.instrument)).size > 1
    if (differentTds) parts.push('Значения TDS различаются; причина не установлена.')
    if (differentInstruments) parts.push('Указаны разные типы рефрактометра; сопоставимость измерений не подтверждена.')
    if (differentTds || differentInstruments) parts.push('Не усредняю отдельные записи и не выбираю одну автоматически. Проверь условия измерений.')
    parts.push('TDS/EY сами по себе не определяют вкус или причину изменения экстракции.')
  }
  for (const mass of masses.slice(-visibleLimit)) parts.push('Фактическая доза ' + number(mass.actualDryDose.grams) + ' г (со слов пользователя)' + (mass.beverageMass ? '; масса напитка ' + number(mass.beverageMass.grams) + ' г (со слов пользователя)' : '') + '; TDS не записан, EY не рассчитан.')
  if (records.length !== known.length + masses.length) parts.push('Замеры в неподдерживаемом формате не интерпретируются.')
  if (unanchored) parts.push('Старые замеры без привязки к чашке не используются.')
  return parts.join('\n')
}

export function isMeasurementContextStorageEvent(event: StorageEvent): boolean {
  return event.key === EXTRACTION_RECORDS_KEY || event.key === 'brewmate.logs.v1' ||
    event.key === 'brewmate.deleted.v1' || event.key === null
}
