/** Isolated research descriptor, not particle sizing or calibration.
 * A manually selected rectangular region must be comparable across captures.
 * No runtime import. Brightness normalization cannot remove spatial lighting,
 * blur, background, packing, or perspective effects.
 */
export interface TextureLag {
  lagMm: number
  actualLagMm: number
  horizontal: number
  vertical: number
}
const LAGS_MM = [0.25, 0.5, 1, 2] as const
const MAX_PIXELS = 1024 * 1024

export function describeRegionTexture(gray: Uint8Array, width: number, height: number, pxPerMm: number): TextureLag[] | null {
  const n = width * height
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 16 || height < 16 ||
      n > MAX_PIXELS || gray.length !== n || !Number.isFinite(pxPerMm) || pxPerMm <= 0) return null
  const offsets = LAGS_MM.map(mm => Math.round(mm * pxPerMm))
  if (offsets[0] < 2 || offsets[3] > Math.floor(Math.min(width, height) / 3)) return null
  let sum = 0, sq = 0
  for (const v of gray) { sum += v; sq += v * v }
  const variance = sq / n - (sum / n) ** 2
  // Low contrast offers no meaningful normalized signal. Experimental bound.
  if (variance < 4) return null
  return LAGS_MM.map((lagMm, i) => {
    const d = offsets[i]
    let dx = 0, dy = 0
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const p = y * width + x
        if (x + d < width) dx += (gray[p] - gray[p + d]) ** 2
        if (y + d < height) dy += (gray[p] - gray[p + d * width]) ** 2
      }
    }
    return { lagMm, actualLagMm: d / pxPerMm,
      horizontal: dx / ((width - d) * height) / (2 * variance),
      vertical: dy / (width * (height - d)) / (2 * variance) }
  })
}
