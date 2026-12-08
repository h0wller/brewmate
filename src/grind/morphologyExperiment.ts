/** Experimental mask morphology. Not a particle-size distribution.
 * The caller supplies a pre-segmented foreground mask and known scale.
 * Foreground retention measures visible thickness, including merged regions.
 * No runtime integration or inferred grinder adjustment.
 */
export interface OpeningRetention {
  widthMm: number
  actualWidthMm: number
  retained: number
}
const WIDTHS_MM = [0.25, 0.5, 1, 2] as const
const MAX_PIXELS = 1024 * 1024

export function describeMaskOpenings(mask: Uint8Array, width: number, height: number, pxPerMm: number): OpeningRetention[] | null {
  const n = width * height
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 16 || height < 16 ||
      n > MAX_PIXELS || mask.length !== n || !Number.isFinite(pxPerMm) || pxPerMm <= 0) return null
  const sizes = WIDTHS_MM.map(mm => Math.round(mm * pxPerMm))
  if (sizes[0] < 2 || sizes[3] > Math.floor(Math.min(width, height) / 3)) return null
  // Integral image supports all k x k foreground-window queries in O(1).
  const stride = width + 1
  const integral = new Uint32Array(stride * (height + 1))
  let foreground = 0
  for (let y = 0; y < height; y++) {
    let row = 0
    for (let x = 0; x < width; x++) {
      const v = mask[y * width + x]
      if (v !== 0 && v !== 1) return null
      foreground += v
      row += v
      integral[(y + 1) * stride + x + 1] = integral[y * stride + x + 1] + row
    }
  }
  if (foreground === 0 || foreground === n) return null
  const diff = new Int32Array(integral.length)
  return WIDTHS_MM.map((widthMm, index) => {
    const k = sizes[index]
    diff.fill(0)
    // Opening is exactly the union of full k x k foreground windows.
    // Difference-array rectangle updates avoid O(k^2) dilation work.
    for (let y = 0; y <= height - k; y++) {
      for (let x = 0; x <= width - k; x++) {
        const a = y * stride + x
        const b = a + k
        const c = a + k * stride
        const d = c + k
        if (integral[d] - integral[c] - integral[b] + integral[a] !== k * k) continue
        diff[a]++; diff[b]--; diff[c]--; diff[d]++
      }
    }
    let retained = 0
    for (let y = 0; y < height; y++) {
      let row = 0
      for (let x = 0; x < width; x++) {
        const p = y * stride + x
        row += diff[p]
        diff[p] = row + (y > 0 ? diff[p - stride] : 0)
        if (diff[p] > 0) retained++
      }
    }
    return { widthMm, actualWidthMm: k / pxPerMm, retained: retained / foreground }
  })
}
