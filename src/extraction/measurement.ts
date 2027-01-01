/** Versioned per-cup measurement, independently stored from BrewLog. */
import type { R2Sample } from '../bt/difluidR2Session'
import { isR2BeverageTds, isR2NativeSample } from '../bt/difluidR2Evidence'
export interface ManualTdsReading {
  tdsPercent: number
  source: 'manual'
  instrument: 'difluid-r2' | 'other-refractometer'
  recordedAtMs: number
  sampleTemperature?: { value: number; unit: 'C' | 'F' }
}
export interface BleTdsReading {
  tdsPercent: number
  source: 'ble'
  instrument: 'difluid-r2'
  /** Host receipt time, not an instrument clock. */
  recordedAtMs: number
  sampleTemperature?: { value: number; unit: 'C' | 'F' }
  evidence: {
    version: 1
    transport: 'web_bluetooth'
    model: 'DFT-R102'
    firmware: 'V230'
    mode: 'single' | 'average'
    receivedAtMs: number
    confirmedAtMs: number
    samples: readonly R2Sample[]
  }
}
export type TdsReading = ManualTdsReading | BleTdsReading

export interface ReportedMass {
  grams: number
  source: 'user_reported'
  recordedAtMs: number
}
export interface ExtractionMeasurementV1 {
  version: 1
  readings: TdsReading[]
  selectedReadingIndex: number
  actualDryDose?: ReportedMass
  beverageMass?: ReportedMass
}
/** Separate actual-mass report: no instrument reading and no calculated EY. */
export interface MassObservationV2 {
  version: 2
  actualDryDose: ReportedMass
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
      !isTimestamp(own(value, 'recordedAtMs')) || own(value, 'evidence') !== undefined) return false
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

function isBleReading(value: unknown): value is BleTdsReading {
  if (!isRecord(value) || own(value, 'source') !== 'ble' ||
      own(value, 'instrument') !== 'difluid-r2' || !isR2BeverageTds(own(value, 'tdsPercent'))) return false
  const received = own(value, 'recordedAtMs')
  const evidence = own(value, 'evidence')
  if (!isTimestamp(received) || !isRecord(evidence) || own(evidence, 'version') !== 1 ||
      own(evidence, 'transport') !== 'web_bluetooth' || own(evidence, 'model') !== 'DFT-R102' ||
      own(evidence, 'firmware') !== 'V230' || own(evidence, 'receivedAtMs') !== received) return false
  const confirmed = own(evidence, 'confirmedAtMs')
  if (!isTimestamp(confirmed) || confirmed < received) return false
  const mode = own(evidence, 'mode')
  const samples = own(evidence, 'samples')
  if ((mode !== 'single' && mode !== 'average') || !Array.isArray(samples) ||
      samples.length < 1 || samples.length > 10 || (mode === 'single' && samples.length !== 1)) return false
  for (let i = 0; i < samples.length; i++) {
    if (!Object.hasOwn(samples, i) || !isR2NativeSample(samples[i])) return false
  }
  const temperature = own(value, 'sampleTemperature')
  if (mode === 'average') return temperature === undefined && own(value, 'refractiveIndex') === undefined
  const sample = samples[0] as R2Sample
  return own(value, 'tdsPercent') === sample.tdsPercent &&
    isRecord(temperature) && own(temperature, 'value') === sample.sampleTemperature.value &&
    own(temperature, 'unit') === sample.sampleTemperature.unit &&
    own(value, 'refractiveIndex') === undefined
}

function isReportedMass(value: unknown): value is ReportedMass {
  return isRecord(value) && own(value, 'source') === 'user_reported' &&
    isPositiveNumber(own(value, 'grams')) && isTimestamp(own(value, 'recordedAtMs'))
}

const exactKeys = (value: UnknownRecord, keys: string[]) =>
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) &&
  Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))

/** V1 remains unchanged. V2 has its own strict reader; it cannot masquerade
 * as a TDS measurement. The outer immutable record already preserves opaque
 * versions on old clients. Reading never migrates or writes anything. */
export function readMassObservation(value: unknown): MassObservationV2 | null {
  if (!isRecord(value) || own(value, 'version') !== 2 ||
      !exactKeys(value, Object.hasOwn(value, 'beverageMass') ? ['version','actualDryDose','beverageMass'] : ['version','actualDryDose'])) return null
  const dose = own(value, 'actualDryDose'), beverage = own(value, 'beverageMass')
  const validMass = (mass: unknown): mass is ReportedMass =>
    isReportedMass(mass) && exactKeys(mass as unknown as UnknownRecord, ['grams','source','recordedAtMs'])
  if (!validMass(dose) || (Object.hasOwn(value, 'beverageMass') && !validMass(beverage))) return null
  return value as unknown as MassObservationV2
}

/** Read-only validation of a JSON-like measurement. Never coerce, migrate,
 * truncate or sanitize unsupported data. A null result must not be used to
 * erase a stored unknown/invalid payload. Persistence is a separate boundary.
 * Manual readings are transcriptions, not independently authenticated device
 * results. BLE evidence is a protocol-complete, user-confirmed observation,
 * not a cryptographically authenticated instrument or proof of calibration.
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
    if (!Object.hasOwn(readings, i)) return null
    if (isBleReading(readings[i])) {
      // One completed BLE session is one observation; rounds are evidence,
      // not independently selected readings. Manual series remain unchanged.
      if (readings.length !== 1 || index !== 0) return null
    } else if (!isManualReading(readings[i])) return null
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
