import { deflateSync } from 'node:zlib'
import qrcode from '../src/cupping/vendor/qrcode.js'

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
