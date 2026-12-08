/** Experimental spatial-frequency descriptor, not a particle-size estimate.
 * Input is a calibrated grayscale ROI. Not imported by the application.
 * The >=8 cycles/mm band includes the sampled Fourier corners; its support
 * varies with sampling. Blur, substrate, illumination and packing confound
 * all bands. Resampling cannot create optical information.
 */
export interface SpectrumDescriptor {
  bands: { minCyclesPerMm: number; maxCyclesPerMm: number | null; fraction: number }[]
  binCyclesPerMm: number
  horizontalFraction: number
}
const EDGES = [0, 0.5, 1, 2, 4, 8] as const

// Radix-2 complex DFT, in place on a strided row or column.
function fftLine(re: Float64Array, im: Float64Array, n: number, offset: number, stride: number) {
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      const a = offset + i * stride, b = offset + j * stride
      const r = re[a], v = im[a]
      re[a] = re[b]; im[a] = im[b]; re[b] = r; im[b] = v
    }
  }
  for (let len = 2; len <= n; len *= 2) {
    const half = len / 2
    for (let j = 0; j < half; j++) {
      const phase = -2 * Math.PI * j / len
      const wr = Math.cos(phase), wi = Math.sin(phase)
      for (let i = j; i < n; i += len) {
        const a = offset + i * stride, b = a + half * stride
        const r = re[b] * wr - im[b] * wi, v = re[b] * wi + im[b] * wr
        re[b] = re[a] - r; im[b] = im[a] - v
        re[a] += r; im[a] += v
      }
    }
  }
}

export function describeRegionSpectrum(gray: Uint8Array, size: number, pxPerMm: number): SpectrumDescriptor | null {
  if ((size !== 128 && size !== 256) || gray.length !== size * size ||
      !Number.isFinite(pxPerMm) || pxPerMm < 16 || pxPerMm / size > 0.25) return null
  const n = gray.length
  let sum = 0, sq = 0
  for (const v of gray) { sum += v; sq += v * v }
  const mean = sum / n
  if (sq / n - mean * mean < 4) return null
  const hann = Float64Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / size))
  const re = new Float64Array(n), im = new Float64Array(n)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const p = y * size + x
    re[p] = (gray[p] - mean) * hann[y] * hann[x]
  }
  for (let y = 0; y < size; y++) fftLine(re, im, size, y * size, 1)
  for (let x = 0; x < size; x++) fftLine(re, im, size, x, size)
  const binCyclesPerMm = pxPerMm / size
  const power = new Float64Array(EDGES.length)
  let total = 0, horizontal = 0
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const kx = Math.min(x, size - x), ky = Math.min(y, size - y)
    const r2 = kx * kx + ky * ky
    if (!r2) continue
    const p = y * size + x
    const energy = re[p] ** 2 + im[p] ** 2
    const f = Math.sqrt(r2) * binCyclesPerMm
    let band = EDGES.length - 1
    while (band > 0 && f < EDGES[band]) band--
    power[band] += energy
    total += energy
    horizontal += energy * kx * kx / r2
  }
  if (!Number.isFinite(total) || total <= 0) return null
  return {
    bands: EDGES.map((minCyclesPerMm, i) => ({
      minCyclesPerMm, maxCyclesPerMm: EDGES[i + 1] ?? null, fraction: power[i] / total,
    })),
    binCyclesPerMm,
    horizontalFraction: horizontal / total,
  }
}
