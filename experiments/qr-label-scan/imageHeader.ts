/* Preflight the declared dimensions of a single static JPEG/PNG/WebP before
   native decode. This is not a full compressed-data validator or a guarantee
   against all decoder/resource bugs; the actual bitmap is checked afterward. */
export const MAX_IMAGE_PIXELS = 50_000_000
export const MAX_IMAGE_FILE_BYTES = 20 * 1024 * 1024

type RasterFormat = 'jpeg' | 'png' | 'webp'
export interface ImageHeaderInfo {
  format: RasterFormat
  width: number
  height: number
}
export class ImageHeaderError extends Error {}

const corrupt = (): never => {
  throw new ImageHeaderError('Не удалось открыть изображение: повреждённый или неизвестный заголовок файла.')
}
const unsupported = (): never => {
  throw new ImageHeaderError('Другие форматы и анимированные изображения в прототипе не поддерживаются. Выберите обычный JPEG, PNG или WebP.')
}
function expectedFormat(mime: string): RasterFormat {
  if (mime === 'image/jpeg') return 'jpeg'
  if (mime === 'image/png') return 'png'
  if (mime === 'image/webp') return 'webp'
  if (['image/gif', 'image/bmp', 'image/avif', 'image/heic', 'image/heif'].includes(mime)) return unsupported()
  throw new ImageHeaderError('Выберите растровое фото (JPEG, PNG или WebP).')
}
function dimensions(format: RasterFormat, width: number, height: number): ImageHeaderInfo {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) return corrupt()
  if (width > Math.floor(MAX_IMAGE_PIXELS / height)) {
    throw new ImageHeaderError('Изображение слишком большое: более 50 миллионов пикселей. Выберите фото поменьше.')
  }
  return {format, width, height}
}

const u16be = (b: Uint8Array, i: number) => (b[i] << 8) | b[i + 1]
const u16le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8)
const u24le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16)
const u32be = (b: Uint8Array, i: number) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0
const u32le = (b: Uint8Array, i: number) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0
const ascii = (b: Uint8Array, i: number, s: string) =>
  i + s.length <= b.length && [...s].every((c, k) => b[i + k] === c.charCodeAt(0))

const isSof = (marker: number) =>
  marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc

function sniffJpeg(b: Uint8Array): ImageHeaderInfo {
  let i = 2
  let frame: ImageHeaderInfo | undefined
  const components = new Set<number>()
  while (i < b.length) {
    if (b[i] !== 0xff) return corrupt()
    while (i < b.length && b[i] === 0xff) i++
    if (i >= b.length) return corrupt()
    const marker = b[i++]
    // Only length-bearing segments are expected before the first image scan.
    if (marker === 0 || marker === 0xd8 || marker === 0xd9 || marker === 0x01 ||
        (marker >= 0xd0 && marker <= 0xd7) || i + 2 > b.length) return corrupt()
    const length = u16be(b, i)
    const end = i + length
    if (length < 2 || end > b.length) return corrupt()
    if (isSof(marker)) {
      if (![0xc0, 0xc1, 0xc2].includes(marker)) return unsupported()
      if (frame || length < 8 || b[i + 2] !== 8) return corrupt()
      const count = b[i + 7]
      if (![1, 3, 4].includes(count) || length !== 8 + 3 * count) return corrupt()
      for (let j = i + 8; j < end; j += 3) {
        const sample = b[j + 1]
        if (components.has(b[j]) || sample >> 4 < 1 || sample >> 4 > 4 ||
            (sample & 0x0f) < 1 || (sample & 0x0f) > 4 || b[j + 2] > 3) return corrupt()
        components.add(b[j])
      }
      frame = dimensions('jpeg', u16be(b, i + 5), u16be(b, i + 3))
    } else if (marker === 0xda) {
      // Complete SOS and all component references must fit. We deliberately
      // do not interpret compressed scan data; the browser handles it.
      if (!frame || length < 6) return corrupt()
      const count = b[i + 2]
      if (!count || count > components.size || length !== 6 + 2 * count) return corrupt()
      const seen = new Set<number>()
      for (let j = i + 3; j < i + 3 + count * 2; j += 2) {
        if (!components.has(b[j]) || seen.has(b[j])) return corrupt()
        seen.add(b[j])
      }
      return frame
    }
    i = end
  }
  return corrupt()
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const pngDepths: ReadonlyMap<number, readonly number[]> = new Map([
  [0,[1,2,4,8,16]], [2,[8,16]], [3,[1,2,4,8]], [4,[8,16]], [6,[8,16]],
])
function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}
function sniffPng(b: Uint8Array): ImageHeaderInfo {
  // Complete IHDR (13 data bytes plus CRC), not merely its first 24 bytes.
  if (b.length < 33 || !ascii(b,12,'IHDR') || u32be(b,8) !== 13 ||
      crc32(b.subarray(12,29)) !== u32be(b,29)) return corrupt()
  if (!pngDepths.get(b[25])?.includes(b[24]) || b[26] !== 0 || b[27] !== 0 || b[28] > 1) return corrupt()
  const info = dimensions('png', u32be(b,16), u32be(b,20))
  // Skip bounded chunks without decompressing them. Reject animation/duplicate
  // dimensions and truncation rather than trusting a single canvas header.
  let idat = false
  let pos = 33
  for (let count = 0; count < 10_000 && pos + 12 <= b.length; count++) {
    const length = u32be(b,pos)
    const type = pos + 4
    const end = pos + 12 + length
    if (end > b.length || length > 0x7fffffff || ascii(b,type,'IHDR')) return corrupt()
    if (ascii(b,type,'acTL') || ascii(b,type,'fcTL') || ascii(b,type,'fdAT')) return unsupported()
    if (ascii(b,type,'IDAT')) idat = true
    if (ascii(b,type,'IEND')) {
      if (length !== 0 || end !== b.length || !idat || crc32(b.subarray(type,type+4)) !== u32be(b,type+4)) return corrupt()
      return info
    }
    pos = end
  }
  return corrupt()
}

function webpFrame(b: Uint8Array, start: number, length: number, lossless: boolean): ImageHeaderInfo {
  if (lossless) {
    if (length < 5 || b[start] !== 0x2f) return corrupt()
    const packed = u32le(b,start + 1)
    if (packed >>> 29) return corrupt()
    return dimensions('webp', (packed & 0x3fff) + 1, ((packed >>> 14) & 0x3fff) + 1)
  }
  if (length < 10 || b[start] & 1 || b[start+3] !== 0x9d || b[start+4] !== 1 || b[start+5] !== 0x2a) return corrupt()
  const width = u16le(b,start+6), height = u16le(b,start+8)
  if (width > 0x3fff || height > 0x3fff) return corrupt()
  return dimensions('webp', width, height)
}
function sniffWebp(b: Uint8Array): ImageHeaderInfo {
  if (b.length < 20 || u32le(b,4) + 8 !== b.length || b.length % 2 !== 0) return corrupt()
  let canvas: ImageHeaderInfo | undefined
  let frame: ImageHeaderInfo | undefined
  const seen = new Set<string>()
  let pos = 12
  for (let count = 0; count < 10_000 && pos < b.length; count++) {
    if (pos + 8 > b.length) return corrupt()
    const type = String.fromCharCode(...b.subarray(pos,pos+4))
    const length = u32le(b,pos+4)
    const start = pos + 8
    const end = start + length
    const next = end + length % 2
    if (next > b.length || (length % 2 && b[end] !== 0) || seen.has(type)) return corrupt()
    seen.add(type)
    if (type === 'VP8X') {
      if (pos !== 12 || length !== 10 || b[start] & 0xc1 || b[start+1] || b[start+2] || b[start+3]) return corrupt()
      if (b[start] & 0x02) return unsupported()
      canvas = dimensions('webp', u24le(b,start+4) + 1,u24le(b,start+7) + 1)
    } else if (type === 'VP8 ' || type === 'VP8L') {
      if (frame || (!canvas && (pos !== 12 || next !== b.length))) return corrupt()
      frame = webpFrame(b,start,length,type === 'VP8L')
      if (canvas && (frame.width !== canvas.width || frame.height !== canvas.height)) return corrupt()
    } else if (type === 'ANIM' || type === 'ANMF') {
      return unsupported()
    } else if (!canvas || !['ALPH','ICCP','EXIF','XMP '].includes(type)) {
      return corrupt()
    }
    pos = next
  }
  if (!frame || pos !== b.length) return corrupt()
  return frame
}

function sniff(b: Uint8Array): ImageHeaderInfo {
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xd8) return sniffJpeg(b)
  if (b.length >= 8 && PNG_SIGNATURE.every((v,i) => b[i] === v)) return sniffPng(b)
  if (b.length >= 12 && ascii(b,0,'RIFF') && ascii(b,8,'WEBP')) return sniffWebp(b)
  return corrupt()
}

export function inspectImageHeader(bytes: Uint8Array, declaredType: string): ImageHeaderInfo {
  const expected = expectedFormat(declaredType)
  const info = sniff(bytes)
  if (info.format !== expected) {
    throw new ImageHeaderError('Не удалось открыть изображение: тип файла не совпадает с содержимым.')
  }
  return info
}

export async function inspectImageFile(file: Pick<File,'size'|'type'|'arrayBuffer'>): Promise<ImageHeaderInfo> {
  if (file.size > MAX_IMAGE_FILE_BYTES) throw new ImageHeaderError('Выберите фото размером до 20 МиБ.')
  expectedFormat(file.type) // reject unsupported input before reading bytes
  return inspectImageHeader(new Uint8Array(await file.arrayBuffer()),file.type)
}
