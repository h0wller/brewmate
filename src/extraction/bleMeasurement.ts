import type { R2Result } from '../bt/difluidR2Session'
import type { ExtractionMeasurementV1 } from './measurement'

/** Called only after explicit user confirmation of the current live candidate. */
export function measurementFromR2(
  _result: R2Result, _identity: { model: string; firmware: string },
  _confirmedAtMs: number, _masses: { dryDose: string; beverageMass: string },
): ExtractionMeasurementV1 | null {
  return null
}
