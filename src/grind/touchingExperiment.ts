/** Experimental only: a proposed partition, never verified grain identity.
 * Not imported by the app. Do not use for calibration or recommendations.
 * A narrow neck can also belong to one irregular grain.
 */
export interface ProposedPartition {
  labels: Uint8Array
  areas: number[]
  erosion: number
}

const MAX_PIXELS = 65536
const MIN_RESOLVED_AREA = 13 // approximately 4px equivalent diameter

export function proposeTouchingPartition(mask: Uint8Array, width: number, height: number, maxArea: number): ProposedPartition | null {
  const n = width * height
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 3 || height < 3 ||
      n > MAX_PIXELS || mask.length !== n || !Number.isFinite(maxArea) || maxArea < MIN_RESOLVED_AREA) return null
  let area = 0
  for (const v of mask) {
    if (v !== 0 && v !== 1) return null
    area += v
  }
  if (area < 2 * MIN_RESOLVED_AREA || area > 4 * maxArea) return null

  const queue = new Int32Array(n)
  const neighbors = (p: number, visit: (q: number) => void) => {
    const x = p % width
    if (x > 0) visit(p - 1)
    if (x + 1 < width) visit(p + 1)
    if (p >= width) visit(p - width)
    if (p < n - width) visit(p + width)
  }
  // Count connected components using 4-connectivity, stopping early on ambiguity.
  const label = (src: Uint8Array, cap: number) => {
    const labels = new Uint8Array(n)
    const sizes: number[] = []
    for (let p = 0; p < n; p++) {
      if (!src[p] || labels[p]) continue
      if (sizes.length === cap) return null
      const id = sizes.length + 1
      let head = 0, tail = 0
      labels[p] = id
      queue[tail++] = p
      while (head < tail) {
        neighbors(queue[head++], q => {
          if (src[q] && !labels[q]) {
            labels[q] = id
            queue[tail++] = q
          }
        })
      }
      sizes.push(tail)
    }
    return { labels, sizes }
  }
  if (label(mask, 1)?.sizes.length !== 1) return null

  let core = mask
  // One or two cross-erosions, not a general watershed. Wide overlaps stay ambiguous.
  for (let depth = 1; depth <= 2; depth++) {
    const next = new Uint8Array(n)
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const p = y * width + x
        if (core[p] && core[p - 1] && core[p + 1] && core[p - width] && core[p + width]) next[p] = 1
      }
    }
    core = next
    const seeds = label(core, 4)
    if (!seeds || !seeds.sizes.length) return null
    if (seeds.sizes.length === 1) continue
    // Don't discard small cores and manufacture an apparently clean split.
    if (seeds.sizes.some(s => s < 4) || seeds.sizes.reduce((a,b) => a+b,0) < 0.30 * area) return null

    // Multi-source geodesic growth assigns each original pixel to one core.
    // Equal distance ties are deterministic (row-major seed/neighbor order).
    const labels = seeds.labels
    const areas = [...seeds.sizes]
    let head = 0, tail = 0
    for (let p = 0; p < n; p++) if (labels[p]) queue[tail++] = p
    while (head < tail) {
      const p = queue[head++], id = labels[p]
      neighbors(p, q => {
        if (mask[q] && !labels[q]) {
          labels[q] = id
          areas[id - 1]++
          queue[tail++] = q
        }
      })
    }
    if (tail !== area || areas.some(a => a < MIN_RESOLVED_AREA || a > maxArea)) return null
    return { labels, areas, erosion: depth }
  }
  return null
}
