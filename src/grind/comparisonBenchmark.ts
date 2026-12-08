/** Frozen exploratory protocol only; no app imports. */
export type Method = 'morphology' | 'texture' | 'spectrum'
export type Tile = { coverage: number; morphology: number; texture: number; spectrum: number }
export type Decision = 'finer' | 'coarser' | 'indistinguishable' | 'incomparable'

function qualified(t: Tile | null): t is Tile {
  return t !== null && Number.isFinite(t.coverage) && t.coverage >= 0.02 && t.coverage <= 0.95 &&
    Number.isFinite(t.morphology) && Number.isFinite(t.texture) && Number.isFinite(t.spectrum)
}

export function compareBenchmarkTiles(a: (Tile|null)[], b: (Tile|null)[], method: Method): Decision {
  if (a.length !== 8 || b.length !== 8) return 'incomparable'
  let n = 0, coverage = 0, delta = 0
  for (let i = 0; i < 8; i++) {
    const x = a[i], y = b[i]
    if (!qualified(x) || !qualified(y)) continue
    n++
    coverage += Math.abs(x.coverage - y.coverage)
    delta += x[method] - y[method]
  }
  if (n < 4 || coverage / n > 0.10) return 'incomparable'
  const d = delta / n
  return d > 0.05 ? 'coarser' : d < -0.05 ? 'finer' : 'indistinguishable'
}
