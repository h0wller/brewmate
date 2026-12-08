/* Измерение помола по фото: чистые функции над пикселями (без DOM), поэтому проверяются тестами.
   Фото — тёмные частицы на светлом фоне (белая бумага). Масштаб даёт монета известного диаметра.
   Что делает код:
   1. при заданном maxArea без явного порога: глобальный порог и консервативный цветовой фильтр,
      исключение монеты до маркировки; иначе — глобальный порог;
   2. связные компоненты → площадь, периметр, круглость, габариты;
   3. слишком крупные, вытянутые, пустотелые или слишком синие компоненты не считаются частицами
      (комки идут в `clumps` и рисуются на снимке, не входят в статистику);
   4. диаметр = круг той же площади; D10/D50/D90 — по объёму (d³).
   Пороги формы и цвета — эвристики, не откалиброваны по ситовому анализу или лазерному анализатору.
   Это оценка для сравнений «до/после» на одной кофемолке, а не лабораторное измерение.
   По умолчанию замер сырой; поправка применяется только при явно переданном calibrationFactor. */

import { SIEVE_REFERENCES } from './target'
import type { SieveBracket } from './target'

export interface Img { data: ArrayLike<number>; width: number; height: number } // RGBA, как ImageData

export interface Particle {
  area: number            // px²
  perimeter: number       // px (длина границы)
  circularity: number     // 4π·area / perimeter² (0..1, у круга = 1, у комков < 0.42)
  cx: number; cy: number  // центр, px
  w: number; h: number    // габариты, px
}

export interface Segmentation {
  particles: Particle[]   // верифицированные одиночные крупинки
  clumps: Particle[]      // отсечённые агломераты (комки и куча)
  foregroundPileFraction?: number // independent diagnostic, not mass fraction
  threshold: number
  coverage: number        // доля тёмных пикселей внутри листа
  dropped: { border: number; tiny: number; excluded: number; clumps: number; shape: number }
}

export type QualityFlag = 'few_particles' | 'too_dense' | 'low_resolution' | 'clumps'

export interface GrindStats {
  n: number
  d10: number; d50: number; d90: number   // мкм, по объёму (d³)
  d50n: number                            // мкм, по числу частиц
  span: number                            // (d90 − d10) / d50
  limitUm: number                         // предел разрешения камеры, мкм
  coverage: number
  flags: QualityFlag[]
}

export interface Circle { cx: number; cy: number; r: number }

export const COINS = [
  { id: 'rub1', label: '1 ₽', mm: 20.5 },
  { id: 'rub2', label: '2 ₽', mm: 23 },
  { id: 'rub5', label: '5 ₽', mm: 25 },
  { id: 'rub10', label: '10 ₽', mm: 22 },
  { id: 'eur1', label: '1 €', mm: 23.25 },
  { id: 'eur2', label: '2 €', mm: 25.75 },
  { id: 'usd25', label: '25 ¢ (США)', mm: 24.26 },
] as const

export function scaleFromPoints(
  a: { x: number; y: number }, b: { x: number; y: number }, diameterMm: number,
): number | null {
  const px = Math.hypot(a.x - b.x, a.y - b.y)
  return px > 0 && diameterMm > 0 ? px / diameterMm : null
}

export function detectCoinCircle(img: Img): Circle {
  const { width: W, height: H } = img
  const gray = toGray(img)
  const rDefault = Math.round(Math.min(W, H) * 0.16)
  let bestX = Math.round(W * 0.5)
  let bestY = Math.round(H * 0.22)
  let bestR = rDefault
  let bestScore = -1

  const step = Math.max(4, Math.round(Math.min(W, H) / 60))
  const rMin = Math.round(Math.min(W, H) * 0.10)
  const rMax = Math.round(Math.min(W, H) * 0.28)
  const rStep = Math.max(4, Math.round((rMax - rMin) / 6))

  for (let r = rMin; r <= rMax; r += rStep) {
    for (let y = Math.round(r * 0.8); y <= H - r - step; y += step * 2) {
      for (let x = r + step; x <= W - r - step; x += step * 2) {
        let edgeSum = 0, inSum = 0, outSum = 0
        const dirs = 16
        for (let k = 0; k < dirs; k++) {
          const ang = (k * 2 * Math.PI) / dirs
          const cos = Math.cos(ang), sin = Math.sin(ang)
          const xi = Math.max(0, Math.min(W - 1, Math.round(x + cos * (r * 0.82))))
          const yi = Math.max(0, Math.min(H - 1, Math.round(y + sin * (r * 0.82))))
          const xo = Math.max(0, Math.min(W - 1, Math.round(x + cos * (r * 1.15))))
          const yo = Math.max(0, Math.min(H - 1, Math.round(y + sin * (r * 1.15))))
          const gi = gray[yi * W + xi], go = gray[yo * W + xo]
          inSum += gi; outSum += go
          if (go - gi > 12) edgeSum += (go - gi)
        }
        const meanOut = outSum / dirs, meanIn = inSum / dirs
        if (meanOut > 140 && meanOut - meanIn > 18 && meanIn > 45) {
          const score = edgeSum - Math.abs(y - H * 0.22) * 0.08
          if (score > bestScore) { bestScore = score; bestX = x; bestY = y; bestR = r }
        }
      }
    }
  }
  return { cx: bestX, cy: bestY, r: bestR }
}

export function toGray(img: Img): Uint8Array {
  const { data, width, height } = img
  const g = new Uint8Array(width * height)
  for (let i = 0, j = 0; i < g.length; i++, j += 4) {
    g[i] = (data[j] * 77 + data[j + 1] * 150 + data[j + 2] * 29) >> 8
  }
  return g
}

export function otsu(gray: Uint8Array): number {
  const hist = new Array<number>(256).fill(0)
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++
  const total = gray.length
  let sum = 0
  for (let t = 0; t < 256; t++) sum += t * hist[t]
  let wB = 0, sumB = 0, best = -1, thr = 128
  for (let t = 0; t < 256; t++) {
    wB += hist[t]
    if (!wB) continue
    const wF = total - wB
    if (!wF) break
    sumB += t * hist[t]
    const mB = sumB / wB, mF = (sum - sumB) / wF
    const between = wB * wF * (mB - mF) * (mB - mF)
    if (between > best) { best = between; thr = t }
  }
  return thr
}

export interface SegmentOptions {
  exclude?: Circle[]
  minArea?: number
  maxArea?: number
  threshold?: number
}

export function segment(img: Img, opts: SegmentOptions = {}): Segmentation {
  const { width: W, height: H, data } = img
  const gray = toGray(img)
  const globalThr = opts.threshold ?? otsu(gray)
  const minArea = opts.minArea ?? 6
  const maxArea = opts.maxArea ?? Infinity

  const useAdaptive = opts.maxArea !== undefined
  const useForeground = useAdaptive && opts.threshold === undefined
  const roi = { xMin: 0, xMax: W - 1, yMin: 0, yMax: H - 1 }
  const circles = (opts.exclude ?? []).map(c => ({ ...c, r2: (c.r * 1.18) ** 2 }))
  const darkLimit = Math.min(globalThr + 5, 165)

  const mask = new Uint8Array(W * H)
  let dark = 0
  let paperPixels = 0

  for (let y = roi.yMin; y <= roi.yMax; y++) {
    for (let x = roi.xMin; x <= roi.xMax; x++) {
      const i = y * W + x
      if (useForeground) {
        if (circles.some(c => (x - c.cx) ** 2 + (y - c.cy) ** 2 <= c.r2)) continue
        paperPixels++
        const j = i * 4, r = data[j], g = data[j + 1], b = data[j + 2]
        // Preserve connected dark interiors; local contrast used to erase
        // them. Warm or very dark pixels are candidates, not verified coffee.
        const warm = r - b >= 12 && r >= g - 4 && g >= b - 4
        if (gray[i] <= darkLimit && (warm || gray[i] <= 90)) {
          mask[i] = 1
          dark++
        }
      } else if (gray[i] <= globalThr) {
        mask[i] = 1
        dark++
      }
    }
  }

  const particles: Particle[] = []
  const clumps: Particle[] = []
  const dropped = { border: 0, tiny: 0, excluded: 0, clumps: 0, shape: 0 }
  const stack = new Int32Array(W * H)

  for (let start = 0; start < mask.length; start++) {
    if (mask[start] !== 1) continue
    let sp = 0
    stack[sp++] = start
    mask[start] = 2
    let area = 0, perimeter = 0, sx = 0, sy = 0, minX = W, maxX = 0, minY = H, maxY = 0
    let sumR = 0, sumG = 0, sumB = 0
    while (sp) {
      const p = stack[--sp]
      const x = p % W, y = (p - x) / W
      area++; sx += x; sy += y
      const rgbaIdx = p * 4
      sumR += data[rgbaIdx]
      sumG += data[rgbaIdx + 1]
      sumB += data[rgbaIdx + 2]
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y

      let boundaryEdges = 0
      if (x > 0) {
        if (mask[p - 1] === 1) { mask[p - 1] = 2; stack[sp++] = p - 1 }
        else if (mask[p - 1] === 0) boundaryEdges++
      } else boundaryEdges++
      if (x < W - 1) {
        if (mask[p + 1] === 1) { mask[p + 1] = 2; stack[sp++] = p + 1 }
        else if (mask[p + 1] === 0) boundaryEdges++
      } else boundaryEdges++
      if (y > 0) {
        if (mask[p - W] === 1) { mask[p - W] = 2; stack[sp++] = p - W }
        else if (mask[p - W] === 0) boundaryEdges++
      } else boundaryEdges++
      if (y < H - 1) {
        if (mask[p + W] === 1) { mask[p + W] = 2; stack[sp++] = p + W }
        else if (mask[p + W] === 0) boundaryEdges++
      } else boundaryEdges++
      perimeter += boundaryEdges
    }

    const cx = sx / area, cy = sy / area
    const w = maxX - minX + 1, h = maxY - minY + 1

    if (opts.exclude?.some(c => Math.hypot(cx - c.cx, cy - c.cy) <= c.r * 1.18)) {
      dropped.excluded++; continue
    }
    if (area < minArea) { dropped.tiny++; continue }
    if (minX <= roi.xMin || minY <= roi.yMin || maxX >= roi.xMax || maxY >= roi.yMax) {
      dropped.border++; continue
    }

    const perimCorrected = Math.max(1, perimeter * 0.88)
    const circularity = Math.min(1, (4 * Math.PI * area) / (perimCorrected * perimCorrected))

    if (useAdaptive) {
      const aspect = Math.max(w, h) / Math.max(1, Math.min(w, h))
      const boxFill = area / (w * h)
      const isCold = sumB > sumR + area * 8
      // Heuristic: moderate near-neutral gray components often belong to
      // paper texture or shadows. Keep genuinely dark neutral particles.
      // This is not a coffee classifier or a calibrated optical threshold.
      const isNeutralTexture = Math.max(sumR, sumG, sumB) - Math.min(sumR, sumG, sumB) <= area * 8 &&
        sumR * 77 + sumG * 150 + sumB * 29 >= area * 110 * 256
      // Large components must be treated as clumps before shape filtering.
      // For the foreground mask use the actual segmented pixel area.
      const maxSide = 2 * Math.sqrt(maxArea / Math.PI)
      if (w > maxSide && h > maxSide) {
        dropped.clumps++
        clumps.push({ area: useForeground ? area : Math.max(area, Math.round(Math.PI * (Math.min(w, h) / 2) ** 2)), perimeter, circularity, cx, cy, w, h })
        continue
      }
      if (aspect > 2.8 || boxFill < 0.28 || isCold || isNeutralTexture) {
        dropped.shape++; continue
      }
      if (area > maxArea || (area > minArea * 5 && circularity < 0.42)) {
        dropped.clumps++
        clumps.push({ area, perimeter, circularity, cx, cy, w, h })
        continue
      }
    } else if (area > maxArea) {
      dropped.clumps++
      clumps.push({ area, perimeter, circularity, cx, cy, w, h })
      continue
    }

    particles.push({ area, perimeter, circularity, cx, cy, w, h })
  }

  const denom = Math.max(1, paperPixels || mask.length)
  return { particles, clumps, threshold: globalThr, coverage: dark / denom, dropped,
    ...(useAdaptive ? { foregroundPileFraction: foregroundPileFraction(img, opts) } : {}) }
}

const quantile = (sortedD: number[], cumW: number[], q: number): number => {
  const target = cumW[cumW.length - 1] * q
  let lo = 0, hi = cumW.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (cumW[mid] >= target) hi = mid; else lo = mid + 1
  }
  return sortedD[lo]
}

export const equivDiameterUm = (areaPx: number, pxPerMm: number): number =>
  (2 * Math.sqrt(areaPx / Math.PI) / pxPerMm) * 1000

export const MIN_PARTICLES = 150

/* Границы одиночной крупинки: мельче 95 мкм не отличить от шума и пыли, крупнее 2,5 мм одиночной крупинки кофе не бывает
   (значит, это слипшийся комок). Не зависят от настройки кофемолки и ожиданий. */
export const MIN_SINGLE_UM = 95
export const MAX_SINGLE_UM = 2500

export function particleAreaLimits(pxPerMm: number): { minArea: number; maxArea: number } {
  const area = (um: number) => { const r = (um / 1000) * pxPerMm / 2; return Math.round(Math.PI * r * r) }
  return { minArea: Math.max(4, area(MIN_SINGLE_UM)), maxArea: Math.max(25, area(MAX_SINGLE_UM)) }
}

export interface SummarizeOptions { calibrationFactor?: number }

const clampCalibrationFactor = (factor: number): number => Math.max(0.55, Math.min(1.45, factor))

export function computeSieveCalibrationFactor(rawD50Um: number, bracket: SieveBracket): number | null {
  if (!Number.isFinite(rawD50Um) || rawD50Um <= 0) return null
  return clampCalibrationFactor(SIEVE_REFERENCES[bracket].d50Um / rawD50Um)
}

export function summarize(seg: Segmentation, pxPerMm: number, opts: SummarizeOptions = {}): GrindStats | null {
  if (!(pxPerMm > 0)) return null
  const limitUm = (4 / pxPerMm) * 1000   // меньше ~4 px поперёк не отличить от шума
  const calibrationFactor = clampCalibrationFactor(opts.calibrationFactor ?? 1)
  const ds = seg.particles.map(p => equivDiameterUm(p.area, pxPerMm) * calibrationFactor).sort((a, b) => a - b)
  if (!ds.length) return null

  const cum: number[] = []
  let acc = 0
  for (const d of ds) { acc += d * d * d; cum.push(acc) }
  const d10 = quantile(ds, cum, 0.1), d50 = quantile(ds, cum, 0.5), d90 = quantile(ds, cum, 0.9)
  const d50n = ds[Math.floor(ds.length / 2)]

  const flags: QualityFlag[] = []
  if (ds.length < MIN_PARTICLES) flags.push('few_particles')
  if (seg.coverage > 0.3) flags.push('too_dense')
  if (limitUm > 0.5 * d50) flags.push('low_resolution')

  const medArea = [...seg.particles].map(p => p.area).sort((a, b) => a - b)[Math.floor(seg.particles.length / 2)] ?? 1
  let clumpVol = 0, totalVol = 0
  for (const p of seg.particles) {
    const v = Math.pow(p.area, 1.5)
    totalVol += v
    if (p.area > 8 * medArea) clumpVol += v
  }
  if (seg.dropped.clumps > 0 || (totalVol > 0 && clumpVol / totalVol > 0.12)) {
    flags.push('clumps')
  }

  return {
    n: ds.length, d10, d50, d90, d50n,
    span: d50 > 0 ? (d90 - d10) / d50 : 0,
    limitUm, coverage: seg.coverage, flags,
  }
}

export const FLAG_TEXT: Record<QualityFlag, string> = {
  few_particles: 'Мало отдельных крупинок в кадре: рассыпь щепотку помола свободнее.',
  too_dense: 'Частицы лежат слишком густо и слипаются: рассыпь тонким слоем на белой бумаге.',
  low_resolution: 'Снимок слишком далёкий — мелочь не видна: сними ближе (монета должна занимать заметную часть кадра).',
  clumps: 'На фото есть слипшиеся комки (обведены жёлтым) — они исключены из расчёта размера.',
}

/** Conservative UI gate for a photo-derived recommendation/profile/sieve
 * reference. Count and area are heuristic diagnostics, not mass fractions.
 * A clump-dominated sample cannot justify a precise grinder adjustment.
 */
export function photoQualityBlock(seg: Segmentation, stats: GrindStats): 'dominant_clumps' | QualityFlag | null {
  if ((seg.foregroundPileFraction ?? 0) >= 0.4) return 'dominant_clumps'
  const acceptedArea = seg.particles.reduce((sum, p) => sum + p.area, 0)
  const rejectedArea = seg.clumps.reduce((sum, p) => sum + p.area, 0)
  if (seg.clumps.length > 0 && (seg.clumps.length * 5 >= seg.particles.length ||
      rejectedArea >= acceptedArea)) return 'dominant_clumps'
  for (const flag of ['few_particles', 'too_dense', 'low_resolution'] as const) {
    if (stats.flags.includes(flag)) return flag
  }
  return null
}

/** Independent conservative diagnostic. Unlike the adaptive mask, do not
 * erode dark interiors or crop the scene to a bright paper ROI. Mask the
 * confirmed scale coin per pixel before labeling. Large connected regions
 * are not individual grains; their pixel fraction is NOT a mass fraction.
 * Thresholds are heuristic and intentionally reject difficult backgrounds.
 */
export function foregroundPileFraction(img: Img, opts: SegmentOptions): number {
  const maxArea = opts.maxArea
  if (maxArea === undefined || !Number.isFinite(maxArea) || maxArea <= 0) return 0
  const { width: W, height: H } = img
  const gray = toGray(img)
  const threshold = opts.threshold ?? Math.min(otsu(gray) + 5, 165)
  const mask = new Uint8Array(W * H)
  const circles = (opts.exclude ?? []).map(c => ({ ...c, r2: (c.r * 1.18) ** 2 }))
  let total = 0, large = 0
  for (let p = 0; p < mask.length; p++) {
    if (gray[p] > threshold) continue
    const x = p % W, y = (p - x) / W
    if (circles.some(c => (x - c.cx) ** 2 + (y - c.cy) ** 2 <= c.r2)) continue
    mask[p] = 1
    total++
  }
  if (!total) return 0
  const stack = new Int32Array(mask.length)
  for (let start = 0; start < mask.length; start++) {
    if (mask[start] !== 1) continue
    let sp = 0, area = 0
    stack[sp++] = start
    mask[start] = 0
    while (sp) {
      const p = stack[--sp], x = p % W
      area++
      if (x > 0 && mask[p - 1]) { mask[p - 1] = 0; stack[sp++] = p - 1 }
      if (x < W - 1 && mask[p + 1]) { mask[p + 1] = 0; stack[sp++] = p + 1 }
      if (p >= W && mask[p - W]) { mask[p - W] = 0; stack[sp++] = p - W }
      if (p < W * (H - 1) && mask[p + W]) { mask[p + W] = 0; stack[sp++] = p + W }
    }
    if (area > 4 * maxArea) large += area
  }
  return large / total
}

export type CandidateBand = { minUm: number; maxUm: number | null; count: number }
/** Describes visible, resolved candidate projections only. No volume or
 * mass weighting, no sieve correction, no whole-sample inference.
 */
export function visibleCandidateBands(seg: Segmentation, pxPerMm: number): CandidateBand[] {
  if (!Number.isFinite(pxPerMm) || pxPerMm <= 0) return []
  const min = Math.ceil(4000 / pxPerMm)
  if (!Number.isFinite(min)) return []
  const bands: CandidateBand[] = [
    { minUm: min, maxUm: 500, count: 0 },
    { minUm: Math.max(min, 500), maxUm: 1000, count: 0 },
    { minUm: Math.max(min, 1000), maxUm: 2000, count: 0 },
    { minUm: Math.max(min, 2000), maxUm: null, count: 0 },
  ].filter(b => b.maxUm === null || b.minUm < b.maxUm)
  for (const p of seg.particles) {
    const d = equivDiameterUm(p.area, pxPerMm)
    if (!Number.isFinite(d) || d < min) continue
    const band = bands.find(b => d >= b.minUm && (b.maxUm === null || d < b.maxUm))
    if (band) band.count++
  }
  return bands.some(b => b.count > 0) ? bands : []
}

/** Use the same minimum projected diameter as visibleCandidateBands.
 * Keep pre-filter refusals: removing small candidates must not authorize a
 * previously rejected sample. This is an optical heuristic, not a sieve.
 */
export function inspectPhotoCandidates(seg: Segmentation, pxPerMm: number) {
  const minUm = Number.isFinite(pxPerMm) && pxPerMm > 0 ? Math.ceil(4000 / pxPerMm) : Infinity
  const particles = seg.particles.filter(p => {
    const d = equivDiameterUm(p.area, pxPerMm)
    return Number.isFinite(d) && d >= minUm
  })
  const qualified = { ...seg, particles }
  const prior = Number.isFinite(minUm) ? summarize(seg, pxPerMm) : null
  const stats = Number.isFinite(minUm) ? summarize(qualified, pxPerMm) : null
  const block = (prior ? photoQualityBlock(seg, prior) : null) ??
    (stats ? photoQualityBlock(qualified, stats) : 'low_resolution')
  return { seg: qualified, stats, unresolved: seg.particles.length - particles.length, block }
}
