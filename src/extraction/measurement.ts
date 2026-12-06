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
export function readExtractionMeasurement(_value: unknown): ExtractionMeasurementV1 | null {
  return null
}
export function calculateCupExtraction(_value: unknown): CupExtraction | null {
  return null
}
