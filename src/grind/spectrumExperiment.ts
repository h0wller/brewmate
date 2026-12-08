/** Experimental spatial-frequency descriptor, not a particle-size estimate.
 * Input is a calibrated grayscale ROI. Not imported by the application.
 */
export interface SpectrumDescriptor {
  bands: { minCyclesPerMm: number; maxCyclesPerMm: number | null; fraction: number }[]
  binCyclesPerMm: number
  horizontalFraction: number
}
export function describeRegionSpectrum(_gray: Uint8Array, _size: number, _pxPerMm: number): SpectrumDescriptor | null {
  return null
}
