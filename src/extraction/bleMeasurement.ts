import type { R2Result } from '../bt/difluidR2Session'
import { calculateCupExtraction, readExtractionMeasurement } from './measurement'
import type { ExtractionMeasurementV1 } from './measurement'
import { parseDecimal } from './manualDraft'

/** Called only after explicit user confirmation of the current live candidate.
 * The UI also uses a non-persisted preview with receipt time as a placeholder;
 * only the actual save action supplies the real confirmation timestamp.
 */
export function measurementFromR2(
  result: R2Result, identity: { model: string; firmware: string },
  confirmedAtMs: number, masses: { dryDose: string; beverageMass: string },
): ExtractionMeasurementV1 | null {
  const dose = parseDecimal(masses.dryDose)
  const mass = parseDecimal(masses.beverageMass)
  if ((masses.dryDose.trim() && dose === undefined) ||
      (masses.beverageMass.trim() && mass === undefined)) return null
  const value = readExtractionMeasurement({
    version: 1, selectedReadingIndex: 0,
    readings: [{
      source: 'ble', instrument: 'difluid-r2', tdsPercent: result.tdsPercent,
      recordedAtMs: result.receivedAtMs,
      ...(result.mode === 'single' && result.samples[0] ?
        { sampleTemperature: result.samples[0].sampleTemperature } : {}),
      evidence: {
        version: 1, transport: 'web_bluetooth', model: identity.model, firmware: identity.firmware,
        mode: result.mode, receivedAtMs: result.receivedAtMs, confirmedAtMs, samples: result.samples,
      },
    }],
    ...(dose === undefined ? {} : { actualDryDose: { grams: dose, source: 'user_reported', recordedAtMs: confirmedAtMs } }),
    ...(mass === undefined ? {} : { beverageMass: { grams: mass, source: 'user_reported', recordedAtMs: confirmedAtMs } }),
  })
  if (!value || (value.actualDryDose && value.beverageMass && !calculateCupExtraction(value))) return null
  // Copy only after validation, so sparse arrays/nonfinite evidence are not
  // silently normalized. The saved observation must not alias a live result.
  return JSON.parse(JSON.stringify(value)) as ExtractionMeasurementV1
}
