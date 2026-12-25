import { fitSize } from './image'

const LOCAL_MAX_SIDE = 1600

/** OCR-only background normalization. Never used by cloud upload. */
export function normalizeLabelPixels(data: Uint8ClampedArray, width: number, height: number): void {
  const count = width * height
  const light = new Uint8Array(count)
  const histogram = new Uint32Array(256)
  for (let i = 0, j = 0; i < count; i++, j += 4) {
    const v = (77 * data[j] + 150 * data[j + 1] + 29 * data[j + 2]) >>> 8
    light[i] = v
    histogram[v]++
  }
  const cutoff = count / 100
  let lo = 0, hi = 255, lowCount = histogram[0], highCount = histogram[255]
  while (lo < hi && lowCount < cutoff) lowCount += histogram[++lo]
  while (hi > lo && highCount < cutoff) highCount += histogram[--hi]
  if (hi > lo) {
    for (let i = 0; i < count; i++) light[i] = Math.min(255, Math.max(0, Math.round((light[i] - lo) * 255 / (hi - lo))))
  }
  // Three separable box passes approximate a broad local illumination field.
  // Scale radius with image size; cap pixels at the call site.
  const radius = Math.max(1, Math.round(Math.max(width, height) / 60))
  const background = light.slice()
  const scratch = new Uint8Array(count)
  const blurAxis = (from: Uint8Array, to: Uint8Array, rows: number, length: number, stride: number, rowStride: number) => {
    const diameter = 2 * radius + 1
    for (let row = 0; row < rows; row++) {
      const offset = row * rowStride
      let sum = 0
      for (let k = -radius; k <= radius; k++) sum += from[offset + Math.max(0, Math.min(length - 1, k)) * stride]
      for (let k = 0; k < length; k++) {
        to[offset + k * stride] = Math.round(sum / diameter)
        sum += from[offset + Math.min(length - 1, k + radius + 1) * stride]
          - from[offset + Math.max(0, k - radius) * stride]
      }
    }
  }
  for (let pass = 0; pass < 3; pass++) {
    blurAxis(background, scratch, height, width, 1, width)
    blurAxis(scratch, background, width, height, width, 1)
  }
  for (let i = 0, j = 0; i < count; i++, j += 4) {
    const value = Math.min(255, Math.round(255 * light[i] / Math.max(25, background[i])))
    data[j] = data[j + 1] = data[j + 2] = value
  }
}

function normalizedLabel(image: CanvasImageSource, width: number, height: number): string {
  const size = fitSize(width, height, LOCAL_MAX_SIDE)
  const canvas = document.createElement('canvas')
  canvas.width = size.w
  canvas.height = size.h
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('canvas недоступен')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, size.w, size.h)
  ctx.drawImage(image, 0, 0, size.w, size.h)
  const pixels = ctx.getImageData(0, 0, size.w, size.h)
  normalizeLabelPixels(pixels.data, size.w, size.h)
  ctx.putImageData(pixels, 0, 0)
  // Local engine accepts PNG; no compression artifacts or camera metadata.
  return canvas.toDataURL('image/png')
}

export async function prepareEnhancedLocalLabelImage(file: File): Promise<string> {
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    const url = URL.createObjectURL(file)
    try {
      const image = new Image()
      image.src = url
      await image.decode()
      return normalizedLabel(image, image.naturalWidth, image.naturalHeight)
    } finally { URL.revokeObjectURL(url) }
  }
  try { return normalizedLabel(bitmap, bitmap.width, bitmap.height) }
  finally { bitmap.close() }
}
