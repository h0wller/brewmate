/** Experimental only: a proposed partition, never verified grain identity.
 * Not imported by the app. Do not use for calibration or recommendations.
 */
export interface ProposedPartition {
  labels: Uint8Array
  areas: number[]
  erosion: number
}
export function proposeTouchingPartition(_mask: Uint8Array, _width: number, _height: number, _maxArea: number): ProposedPartition | null {
  return null
}
