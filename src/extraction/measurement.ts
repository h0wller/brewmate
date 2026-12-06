/** Proposed per-cup measurement contract. No BrewLog persistence in this slice. */
export interface ManualTdsReading {
  tdsPercent: number
  source: 'manual'
  instrument: 'difluid-r2' | 'other-refractometer'
  recordedAtMs: number
  sampleTemperature?: { value: number; unit: 'C' | 'F' }
}
export interface ReportedMass {
  grams: number
  source: 'user_reported'
  recordedAtMs: number
}
export interface ExtractionMeasurementV1 {
  version: 1
  readings: ManualTdsReading[]
  selectedReadingIndex: number
  actualDryDose?: ReportedMass
  beverageMass?: ReportedMass
}
export interface CupExtraction {
  method: 'recovered-beverage-solids-v1'
  tdsPercent: number
  dissolvedSolidsG: number
  yieldPercent: number
}
type UnknownRecord = Record<string, unknown>
const isRecord = (value: unknown): value is UnknownRecord =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const own = (value: UnknownRecord, key: string): unknown =>
  Object.hasOwn(value, key) ? value[key] : undefined

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)

const isPositiveNumber = (value: unknown): value is number =>
  isFiniteNumber(value) && value > 0

const isTimestamp = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

function isTemperature(value: unknown): boolean {
  return isRecord(value) && isFiniteNumber(own(value, 'value')) &&
    (own(value, 'unit') === 'C' || own(value, 'unit') === 'F')
}

function isManualReading(value: unknown): value is ManualTdsReading {
  if (!isRecord(value) || own(value, 'source') !== 'manual' ||
      !isTimestamp(own(value, 'recordedAtMs'))) return false
  const instrument = own(value, 'instrument')
  const tds = own(value, 'tdsPercent')
  if (instrument !== 'difluid-r2' && instrument !== 'other-refractometer') return false
  // Zero/negative results may be meaningful for calibration diagnostics,
  // but are not accepted as coffee beverage readings.
  // R2 manual: 0–30% TDS. Other instruments have no asserted device range.
  if (!isPositiveNumber(tds) || tds > (instrument === 'difluid-r2' ? 30 : 100)) return false
  const temperature = own(value, 'sampleTemperature')
  return temperature === undefined || isTemperature(temperature)
}

function isReportedMass(value: unknown): value is ReportedMass {
  return isRecord(value) && own(value, 'source') === 'user_reported' &&
    isPositiveNumber(own(value, 'grams')) && isTimestamp(own(value, 'recordedAtMs'))
}

/** Read-only validation of a JSON-like measurement. Never coerce, migrate,
 * truncate or sanitize unsupported data. A null result must not be used to
 * erase a stored unknown/invalid payload. Persistence is a separate boundary.
 * Manual readings are transcriptions, not independently authenticated device
 * results. The BLE source is intentionally unsupported until session validation.
 */
export function readExtractionMeasurement(value: unknown): ExtractionMeasurementV1 | null {
  if (!isRecord(value) || own(value, 'version') !== 1) return null
  const readings = own(value, 'readings')
  const index = own(value, 'selectedReadingIndex')
  if (!Array.isArray(readings) || !readings.length ||
      typeof index !== 'number' || !Number.isSafeInteger(index) ||
      index < 0 || index >= readings.length) return null
  // Array.every would skip holes. Validate every stored reading, selected or not.
  for (let i = 0; i < readings.length; i++) {
    if (!Object.hasOwn(readings, i) || !isManualReading(readings[i])) return null
  }
  for (const key of ['actualDryDose', 'beverageMass']) {
    const mass = own(value, key)
    if (mass !== undefined && !isReportedMass(mass)) return null
  }
  // JSON-like objects only. Do not let inherited optional mass be consumed by
  // the typed reader or a later calculation.
  if ((!Object.hasOwn(value, 'actualDryDose') && value.actualDryDose !== undefined) ||
      (!Object.hasOwn(value, 'beverageMass') && value.beverageMass !== undefined)) return null
  return value as unknown as ExtractionMeasurementV1
}

/** Estimate dissolved solids recovered in the beverage, not total extraction
 * from grounds (notably for immersion). No rounding, no recipe/curve fallback,
 * no sensory or causal inference. A physically impossible or nonfinite result
 * is not a valid yield. Values remain in percent and grams.
 */
export function calculateCupExtraction(value: unknown): CupExtraction | null {
  const measurement = readExtractionMeasurement(value)
  if (!measurement?.actualDryDose || !measurement.beverageMass) return null
  const tdsPercent = measurement.readings[measurement.selectedReadingIndex].tdsPercent
  const dissolvedSolidsG = measurement.beverageMass.grams * (tdsPercent / 100)
  const yieldPercent = (dissolvedSolidsG / measurement.actualDryDose.grams) * 100
  if (!isPositiveNumber(dissolvedSolidsG) || !isPositiveNumber(yieldPercent) || yieldPercent > 100) return null
  return { method: 'recovered-beverage-solids-v1', tdsPercent, dissolvedSolidsG, yieldPercent }
}
