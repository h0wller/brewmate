import { emptyManualDraft, measurementFromDraft } from './manualDraft'
import { calculateCupExtraction } from './measurement'
import type { ExtractionMeasurementV1 } from './measurement'

export type CupMeasurementEntry = { tds: string; dryDose: string; beverageMass: string }

export function compareManualCupMeasurements(
  first: CupMeasurementEntry, second: CupMeasurementEntry, recordedAtMs: number,
) {
  function calculate({ tds, dryDose, beverageMass }: CupMeasurementEntry) {
    const draft = { ...emptyManualDraft(), instrument: 'other-refractometer' as const,
      readings: [{ tds, temperature: '' }], dryDose, beverageMass }
    return measurementFromDraft(draft, recordedAtMs)
  }
  return measurePair(calculate(first), calculate(second))
}

function measurePair(firstMeasurement: ExtractionMeasurementV1 | null, secondMeasurement: ExtractionMeasurementV1 | null) {
  const a = calculateCupExtraction(firstMeasurement)
  const b = calculateCupExtraction(secondMeasurement)
  return {
    first: a, second: b,
    deltaTdsPoints: a && b ? b.tdsPercent - a.tdsPercent : null,
    deltaYieldPoints: a && b ? b.yieldPercent - a.yieldPercent : null,
  }
}
