import { deflateSync } from 'node:zlib'
import qrcode from '../../src/cupping/vendor/qrcode.js'

export interface GrayImage {
  width: number
  height: number
  pixels: Uint8Array
}

export function blank(width: number, height: number): GrayImage {
  return { width, height, pixels: new Uint8Array(width * height).fill(255) }
}

export function fillRect(image: GrayImage, left: number, top: number, width: number, height: number, value: number) {
  const x0 = Math.max(0, left)
  const y0 = Math.max(0, top)
  const x1 = Math.min(image.width, left + width)
  const y1 = Math.min(image.height, top + height)
  for (let y = y0; y < y1; y++) image.pixels.fill(value, y * image.width + x0, y * image.width + x1)
}

export function renderQr(text: string, scale = 6, margin = 4): GrayImage {
  const code = qrcode(0, 'M')
  code.addData(text, 'Byte')
  code.make()
  const modules = code.getModuleCount()
  const dimension = (modules + margin * 2) * scale
  const image = blank(dimension, dimension)
  for (let row = 0; row < modules; row++) {
    for (let column = 0; column < modules; column++) {
      if (code.isDark(row, column)) {
        fillRect(image, (column + margin) * scale, (row + margin) * scale, scale, scale, 0)
      }
    }
  }
  return image
}

function paste(destination: GrayImage, source: GrayImage, left: number, top: number) {
  for (let y = 0; y < source.height; y++) {
    const dy = top + y
    if (dy < 0 || dy >= destination.height) continue
    for (let x = 0; x < source.width; x++) {
      const dx = left + x
      if (dx < 0 || dx >= destination.width) continue
      destination.pixels[dy * destination.width + dx] = source.pixels[y * source.width + x]
    }
  }
}

export function composeRow(images: GrayImage[], gap = 48, margin = 32): GrayImage {
  const width = images.reduce((sum, image) => sum + image.width, 0) + gap * (images.length - 1) + margin * 2
  const height = Math.max(...images.map(image => image.height)) + margin * 2
  const result = blank(width, height)
  let x = margin
  for (const image of images) {
    paste(result, image, x, margin + Math.floor((height - margin * 2 - image.height) / 2))
    x += image.width + gap
  }
  return result
}

export function rotate(image: GrayImage, degrees: number): GrayImage {
  const radians = (degrees * Math.PI) / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  const width = Math.ceil(Math.abs(image.width * cos) + Math.abs(image.height * sin))
  const height = Math.ceil(Math.abs(image.width * sin) + Math.abs(image.height * cos))
  const result = blank(width, height)
  const centerX = image.width / 2
  const centerY = image.height / 2
  const outputX = width / 2
  const outputY = height / 2
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x + 0.5 - outputX
      const dy = y + 0.5 - outputY
      const sx = cos * dx + sin * dy + centerX
      const sy = -sin * dx + cos * dy + centerY
      if (sx < 0 || sx >= image.width || sy < 0 || sy >= image.height) continue
      const x0 = Math.min(image.width - 1, Math.max(0, Math.floor(sx)))
      const y0 = Math.min(image.height - 1, Math.max(0, Math.floor(sy)))
      result.pixels[y * width + x] = image.pixels[y0 * image.width + x0]
    }
  }
  return result
}

export function addGlare(image: GrayImage, centerX: number, centerY: number, radiusX: number, radiusY: number, alpha: number): GrayImage {
  const result = { ...image, pixels: image.pixels.slice() }
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const distance = ((x - centerX) / radiusX) ** 2 + ((y - centerY) / radiusY) ** 2
      if (distance > 1) continue
      const blend = alpha * (1 - distance)
      const index = y * image.width + x
      result.pixels[index] = Math.round(result.pixels[index] + (255 - result.pixels[index]) * blend)
    }
  }
  return result
}

const crcTable = new Uint32Array(256)
for (let n = 0; n < 256; n++) {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  crcTable[n] = c >>> 0
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const typeBytes = Buffer.from(type, 'ascii')
  const payload = Buffer.concat([typeBytes, Buffer.from(data)])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(payload), 0)
  return Buffer.concat([length, payload, crc])
}

export function encodePng(image: GrayImage): Buffer {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(image.width, 0)
  header.writeUInt32BE(image.height, 4)
  header[8] = 8
  header[9] = 0
  header[10] = 0
  header[11] = 0
  header[12] = 0
  const rowSize = image.width + 1
  const raw = Buffer.alloc(rowSize * image.height)
  for (let y = 0; y < image.height; y++) {
    raw[y * rowSize] = 0
    raw.set(image.pixels.subarray(y * image.width, (y + 1) * image.width), y * rowSize + 1)
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', new Uint8Array()),
  ])
}

// A small PNG with an intentionally dishonest declared size. No pixel allocation
// follows that size here: tests use it to prove preflight rejects before decoding.
export function declaredPng(width: number, height: number): Buffer {
  const png = encodePng(blank(1, 1))
  png.writeUInt32BE(width, 16)
  png.writeUInt32BE(height, 20)
  png.writeUInt32BE(crc32(png.subarray(12, 29)), 29)
  return png
}

export function withPngChunk(png: Buffer, type: string, data: Uint8Array): Buffer {
  return Buffer.concat([png.subarray(0, 33), pngChunk(type, data), png.subarray(33)])
}

// Original synthetic 32x24 flat-colour images encoded by Pillow 13.0.0, not photos.
// JPEG baseline RGB; WebP extended VP8 + ALPH; WebP simple VP8L. Real file bytes
// let both browser engines test createImageBitmap, not just invented headers.
export const realJpeg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAYACADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD3CiiigAooooAKKKKACiiigD//2Q==', 'base64')
export const realWebpExtended = Buffer.from('UklGRlYAAABXRUJQVlA4WAoAAAAQAAAAHwAAFwAAQUxQSAoAAAABB9C/iAhERP8DVlA4ICYAAADQAgCdASogABgAPpFEnUqlo6KhqAgAsBIJaQAAPaOgAP72fAAAAA==', 'base64')
export const realWebpLossless = Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvH8AFAAdQ+MIXvv+BiOh/AAA=', 'base64')
