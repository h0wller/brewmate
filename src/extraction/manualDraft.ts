import { calculateCupExtraction, readExtractionMeasurement, readMassObservation } from './measurement'
import type { ExtractionMeasurementV1, ManualTdsReading, MassObservationV2 } from './measurement'

export type Instrument = ManualTdsReading['instrument']
export interface ReadingDraft {
  tds: string
  temperature: string
}
export interface ManualDraft {
  instrument: Instrument
  readings: ReadingDraft[]
  selectedReadingIndex: number
  dryDose: string
  beverageMass: string
}

export const emptyManualDraft = (): ManualDraft => ({
  instrument: 'difluid-r2',
  readings: [{ tds: '', temperature: '' }],
  selectedReadingIndex: 0,
  dryDose: '',
  beverageMass: '',
})

/** Accept decimal comma or decimal point, never coercion, exponent or units. */
export function parseDecimal(value: string): number | undefined {
  const trimmed = value.trim()
  if (!/^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(trimmed)) return undefined
  const parsed = Number(trimmed.replace(',', '.'))
  return Number.isFinite(parsed) ? parsed : undefined
}

/** Entry time belongs to the manual transcription, not the physical instrument clock. */
export function measurementFromDraft(draft: ManualDraft, recordedAtMs: number): ExtractionMeasurementV1 | null {
  const readings: ManualTdsReading[] = []
  for (const row of draft.readings) {
    const tdsPercent = parseDecimal(row.tds)
    const temp = parseDecimal(row.temperature)
    if (tdsPercent === undefined || (row.temperature.trim() && temp === undefined)) return null
    readings.push({
      source: 'manual', instrument: draft.instrument, recordedAtMs, tdsPercent,
      ...(temp === undefined ? {} : { sampleTemperature: { value: temp, unit: 'C' as const } }),
    })
  }
  const dose = parseDecimal(draft.dryDose)
  const mass = parseDecimal(draft.beverageMass)
  if ((draft.dryDose.trim() && dose === undefined) || (draft.beverageMass.trim() && mass === undefined)) return null
  const measurement = readExtractionMeasurement({
    version: 1, readings, selectedReadingIndex: draft.selectedReadingIndex,
    ...(dose === undefined ? {} : { actualDryDose: { grams: dose, source: 'user_reported', recordedAtMs } }),
    ...(mass === undefined ? {} : { beverageMass: { grams: mass, source: 'user_reported', recordedAtMs } }),
  })
  // Both masses supplied but impossible yield: do not present a successful measurement form.
  if (measurement?.actualDryDose && measurement.beverageMass && !calculateCupExtraction(measurement)) return null
  return measurement
}

/** A deliberately blank TDS field permits an independently reported mass.
 * A nonblank invalid reading is never silently discarded. V1 is unchanged. */
export function manualObservationFromDraft(draft: ManualDraft, recordedAtMs: number): ExtractionMeasurementV1 | MassObservationV2 | null {
  if (draft.readings.length !== 1 || draft.selectedReadingIndex !== 0 ||
      draft.readings[0].tds.trim() || draft.readings[0].temperature.trim()) return measurementFromDraft(draft, recordedAtMs)
  const dose = parseDecimal(draft.dryDose), beverage = parseDecimal(draft.beverageMass)
  if (dose === undefined || (draft.beverageMass.trim() && beverage === undefined)) return null
  return readMassObservation({
    version: 2, actualDryDose: { grams: dose, source: 'user_reported', recordedAtMs },
    ...(beverage === undefined ? {} : { beverageMass: { grams: beverage, source: 'user_reported', recordedAtMs } }),
  })
}
