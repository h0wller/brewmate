/** Controlled same-frame experiment only; no runtime use. */
export type Rect = { x: number; y: number; size: number }
export type PairLayout = { a: Rect; b: Rect; referenceA: Rect; referenceB: Rect }
export type PairResult =
  | { decision: 'incomparable'; reason: 'geometry' | 'reference' | 'focus' | 'lighting' | 'density' }
  | { decision: 'finer' | 'coarser' | 'indistinguishable'; scoreA: number; scoreB: number }
export function compareOneFrame(_gray: Uint8Array, _width: number, _height: number, _layout: PairLayout): PairResult {
  return { decision: 'incomparable', reason: 'geometry' }
}
