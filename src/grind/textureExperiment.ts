/** Isolated research descriptor, not particle sizing or calibration.
 * A manually selected rectangular region must be comparable across captures.
 * No runtime import.
 */
export interface TextureLag {
  lagMm: number
  actualLagMm: number
  horizontal: number
  vertical: number
}
export function describeRegionTexture(_gray: Uint8Array, _width: number, _height: number, _pxPerMm: number): TextureLag[] | null {
  return null
}
