/** Experimental mask morphology. Not a particle-size distribution.
 * The caller supplies a pre-segmented foreground mask and known scale.
 * No runtime integration.
 */
export interface OpeningRetention {
  widthMm: number
  actualWidthMm: number
  retained: number
}
export function describeMaskOpenings(_mask: Uint8Array, _width: number, _height: number, _pxPerMm: number): OpeningRetention[] | null {
  return null
}
