export interface QrPoint {
  x: number
  y: number
}

export interface QrLocation {
  topLeftCorner: QrPoint
  topRightCorner: QrPoint
  bottomRightCorner: QrPoint
  bottomLeftCorner: QrPoint
}

export interface QrDecoderHit {
  data: string
  location: QrLocation
}

export type QrDecoder = (data: Uint8ClampedArray, width: number, height: number) => QrDecoderHit | null

export interface PixelSource {
  data: Uint8ClampedArray
  width: number
  height: number
}

export interface QrBounds {
  left: number
  top: number
  right: number
  bottom: number
}

export interface DecodedQr {
  text: string
  bounds: QrBounds
}

function boundsOf(location: QrLocation, width: number, height: number): QrBounds {
  const points = [
    location.topLeftCorner,
    location.topRightCorner,
    location.bottomRightCorner,
    location.bottomLeftCorner,
  ]
  const xs = points.map(point => point.x)
  const ys = points.map(point => point.y)
  return {
    left: Math.max(0, Math.floor(Math.min(...xs))),
    top: Math.max(0, Math.floor(Math.min(...ys))),
    right: Math.min(width, Math.ceil(Math.max(...xs))),
    bottom: Math.min(height, Math.ceil(Math.max(...ys))),
  }
}

function maskRegion(data: Uint8ClampedArray, width: number, height: number, bounds: QrBounds, boost: number) {
  const boxWidth = bounds.right - bounds.left
  const boxHeight = bounds.bottom - bounds.top
  const padding = Math.max(2, Math.round(Math.min(boxWidth, boxHeight) * 0.03)) + boost
  const left = Math.max(0, bounds.left - padding)
  const top = Math.max(0, bounds.top - padding)
  const right = Math.min(width, bounds.right + padding)
  const bottom = Math.min(height, bounds.bottom + padding)
  for (let y = top; y < bottom; y++) {
    let index = (y * width + left) * 4
    for (let x = left; x < right; x++) {
      data[index] = 255
      data[index + 1] = 255
      data[index + 2] = 255
      data[index + 3] = 255
      index += 4
    }
  }
}

/* jsQR декодирует один код за вызов. После найденного кода закрашиваем его
   область белым и ищем следующий, чтобы показать все коды на одном фото. */
export function decodeAllQr(source: PixelSource, decode: QrDecoder, maxCodes = 8): DecodedQr[] {
  if (source.width <= 0 || source.height <= 0 || source.data.length !== source.width * source.height * 4) return []
  const working = new Uint8ClampedArray(source.data)
  const results: DecodedQr[] = []
  const seen = new Set<string>()
  let boost = 0

  for (let attempt = 0; attempt < maxCodes * 3; attempt++) {
    const hit = decode(working, source.width, source.height)
    if (!hit?.location) break
    const bounds = boundsOf(hit.location, source.width, source.height)
    maskRegion(working, source.width, source.height, bounds, boost)

    const text = hit.data
    if (!text.trim()) {
      boost += 4
      if (boost > 48) break
      continue
    }
    if (seen.has(text)) {
      boost += 8
      if (boost > 64) break
      continue
    }
    seen.add(text)
    results.push({ text, bounds })
    boost = 0
    if (results.length >= maxCodes) break
  }
  return results
}


// A single jsQR invocation may fail on two similarly sized adjacent codes.
// Try at most four overlapping half-image crops only after a full-frame miss.
// Locations are translated back so subsequent masking is in source coordinates.
export function withTileFallback(decode: QrDecoder): QrDecoder {
  return (data, width, height) => {
    const direct = decode(data, width, height)
    if (direct) return direct
    const w = Math.ceil(width * 0.6)
    const h = Math.ceil(height * 0.6)
    const horizontal = [{ x: 0, y: 0, w, h: height }, { x: width - w, y: 0, w, h: height }]
    const vertical = [{ x: 0, y: 0, w: width, h }, { x: 0, y: height - h, w: width, h }]
    const tiles = width >= height ? [...horizontal, ...vertical] : [...vertical, ...horizontal]
    for (const tile of tiles) {
      if (tile.w >= width && tile.h >= height || tile.w < 21 || tile.h < 21) continue
      const crop = new Uint8ClampedArray(tile.w * tile.h * 4)
      for (let y = 0; y < tile.h; y++) {
        const start = ((tile.y + y) * width + tile.x) * 4
        crop.set(data.subarray(start, start + tile.w * 4), y * tile.w * 4)
      }
      const hit = decode(crop, tile.w, tile.h)
      if (!hit) continue
      const offset = (p: QrPoint) => ({ x: p.x + tile.x, y: p.y + tile.y })
      return {
        data: hit.data,
        location: {
          topLeftCorner: offset(hit.location.topLeftCorner),
          topRightCorner: offset(hit.location.topRightCorner),
          bottomLeftCorner: offset(hit.location.bottomLeftCorner),
          bottomRightCorner: offset(hit.location.bottomRightCorner),
        },
      }
    }
    return null
  }
}
