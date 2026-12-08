/** Frozen exploratory protocol only; no app imports. */
export type Method = 'morphology' | 'texture' | 'spectrum'
export type Tile = { coverage: number; morphology: number; texture: number; spectrum: number }
export type Decision = 'finer' | 'coarser' | 'indistinguishable' | 'incomparable'
export function compareBenchmarkTiles(_a: (Tile|null)[], _b: (Tile|null)[], _method: Method): Decision {
  return 'incomparable'
}
