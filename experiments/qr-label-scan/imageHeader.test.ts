import { describe, expect, it } from 'vitest'
import { inspectImageHeader, inspectImageFile, ImageHeaderError, MAX_IMAGE_PIXELS } from './imageHeader'
import { blank, encodePng, declaredPng, withPngChunk, realJpeg, realWebpExtended, realWebpLossless } from './testImages'

const u16be = (v: number) => [v >>> 8 & 0xff, v & 0xff]
const u16le = (v: number) => [v & 0xff, v >>> 8 & 0xff]
const u32le = (v: number) => [v & 0xff, v >>> 8 & 0xff, v >>> 16 & 0xff, v >>> 24 & 0xff]
const u24le = (v: number) => u32le(v).slice(0, 3)
const ascii = (s: string) => [...s].map(c => c.charCodeAt(0))

// Header-only JPEG test witness with a complete SOF0 and SOS (not a decoded photo).
const jpeg = (width: number, height: number) =>
  new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, ...u16be(height), ...u16be(width),
    3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1,
    0xff, 0xda, 0, 12, 3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0, 0xff, 0xd9])
const chunk = (type: string, data: number[]) =>
  [...ascii(type), ...u32le(data.length), ...data, ...(data.length % 2 ? [0] : [])]
const riff = (...chunks: number[][]) => {
  const body = chunks.flat()
  return new Uint8Array([...ascii('RIFF'), ...u32le(body.length + 4), ...ascii('WEBP'), ...body])
}
const vp8 = (width: number, height: number) =>
  chunk('VP8 ', [0x10, 0, 0, 0x9d, 1, 0x2a, ...u16le(width), ...u16le(height)])
const vp8l = (width: number, height: number) =>
  chunk('VP8L', [0x2f, ...u32le((width - 1) | ((height - 1) << 14))])
const vp8x = (width: number, height: number, flags = 0) =>
  chunk('VP8X', [flags, 0, 0, 0, ...u24le(width - 1), ...u24le(height - 1)])

describe('проверяем заявленные размеры статичного растрового фото до декодирования', () => {
  it('читает реальный JPEG и его SOF-заголовок', () => {
    expect(inspectImageHeader(realJpeg, 'image/jpeg')).toEqual({format: 'jpeg', width: 32, height: 24})
    expect(inspectImageHeader(jpeg(4000, 3000), 'image/jpeg')).toEqual({format: 'jpeg', width: 4000, height: 3000})
  })

  it('читает реальный PNG', () => {
    expect(inspectImageHeader(encodePng(blank(520, 360)), 'image/png')).toEqual({format: 'png', width: 520, height: 360})
  })

  it('читает WebP VP8, VP8L и VP8X с согласованным кадром', () => {
    expect(inspectImageHeader(riff(vp8(640, 480)), 'image/webp')).toEqual({format: 'webp', width: 640, height: 480})
    expect(inspectImageHeader(riff(vp8l(320, 200)), 'image/webp')).toEqual({format: 'webp', width: 320, height: 200})
    expect(inspectImageHeader(riff(vp8x(1600, 1200), vp8(1600, 1200)), 'image/webp')).toEqual({format: 'webp', width: 1600, height: 1200})
    for (const file of [realWebpExtended, realWebpLossless]) {
      expect(inspectImageHeader(file, 'image/webp')).toEqual({format:'webp',width:32,height:24})
    }
  })

  it('отклоняет огромное заявленное изображение без создания буфера пикселей', () => {
    const huge = declaredPng(30000, 30000).subarray(0, 33)
    expect(huge.byteLength).toBe(33)
    expect(() => inspectImageHeader(huge, 'image/png')).toThrowError(/50 миллионов/)
    expect(() => inspectImageHeader(jpeg(65535,65535),'image/jpeg')).toThrowError(/50 миллионов/)
    expect(() => inspectImageHeader(riff(vp8x(30000,30000),vp8(32,32)), 'image/webp')).toThrowError(ImageHeaderError)
    expect(() => inspectImageHeader(riff(vp8l(16384,16384)), 'image/webp')).toThrowError(/50 миллионов/)
  })

  it('принимает ровно 50 МП, отклоняет 50 МП плюс один пиксель', () => {
    expect(MAX_IMAGE_PIXELS).toBe(50_000_000)
    expect(inspectImageHeader(declaredPng(10000, 5000), 'image/png').width).toBe(10000)
    expect(() => inspectImageHeader(declaredPng(50_000_001, 1), 'image/png')).toThrowError(/50 миллионов/)
    expect(() => inspectImageHeader(declaredPng(0,1), 'image/png')).toThrowError(ImageHeaderError)
  })

  it('PNG: неполный IHDR, ошибка CRC, неполный IEND и обрезанные чанки не проходят', () => {
    const png = encodePng(blank(32,24))
    const badCrc = Buffer.from(png); badCrc[29] ^= 1
    const badSize = Buffer.from(png); badSize.writeUInt32BE(0xfffffffe, 33)
    for (const bad of [png.subarray(0,24), png.subarray(0,32), badCrc, badSize, png.subarray(0,-1)]) {
      expect(() => inspectImageHeader(bad, 'image/png')).toThrowError(ImageHeaderError)
    }
  })

  it('не принимает APNG, в том числе если размер холста допустим', () => {
    const animated = withPngChunk(encodePng(blank(32,24)), 'acTL', Uint8Array.of(0,0,0,2,0,0,0,0))
    expect(() => inspectImageHeader(animated, 'image/png')).toThrowError(ImageHeaderError)
  })

  it('JPEG: проверяет длину сегмента, его конец, число компонентов и наличие SOS', () => {
    const picture = jpeg(320,240)
    const lengthShort = picture.slice(); lengthShort[5] = 8
    const lengthLong = picture.slice(); lengthLong[5] = 255
    const countZero = picture.slice(); countZero[11] = 0
    const countMismatch = picture.slice(); countMismatch[11] = 1
    const duplicateId = picture.slice(); duplicateId[15] = duplicateId[12]
    for (const bad of [lengthShort,lengthLong,countZero,countMismatch,duplicateId,picture.subarray(0,12),picture.subarray(0,21)]) {
      expect(() => inspectImageHeader(bad,'image/jpeg')).toThrowError(ImageHeaderError)
    }
  })

  it('WebP: отбрасывает неверные RIFF и chunk lengths, обрезанные данные/паддинг', () => {
    const valid = riff(vp8(320,240))
    const wrongRiff = valid.slice(); wrongRiff[4]--
    const wrongChunk = valid.slice(); wrongChunk[16] = 0
    const tooBigChunk = valid.slice(); tooBigChunk[19] = 255
    const losslessNoPad = riff(vp8l(40,40)).subarray(0,-1)
    for (const bad of [wrongRiff,wrongChunk,tooBigChunk,valid.subarray(0,-1),losslessNoPad]) {
      expect(() => inspectImageHeader(bad,'image/webp')).toThrowError(ImageHeaderError)
    }
  })

  it('WebP: размер VP8X не заменяет проверку размера реального кадра', () => {
    for (const bad of [
      riff(vp8x(40,40)), riff(vp8x(40,40), vp8(41,40)),
      riff(vp8x(40,40), vp8l(16384,16384)), riff(vp8x(40,40),vp8(40,40),vp8l(40,40)),
      riff(vp8x(40,40,0x02),vp8(40,40)), riff(vp8x(40,40,0x80),vp8(40,40)),
      riff(vp8x(40,40),chunk('ANMF',[0]),vp8(40,40)),
    ]) expect(() => inspectImageHeader(bad,'image/webp')).toThrowError(ImageHeaderError)
  })

  it('отклоняет несовпадающий MIME и содержимое, включая замаскированный SVG', () => {
    expect(() => inspectImageHeader(realJpeg, 'image/png')).toThrowError(/не совпадает/)
    expect(() => inspectImageHeader(realWebpLossless, 'image/jpeg')).toThrowError(/не совпадает/)
    expect(() => inspectImageHeader(encodePng(blank(1,1)), 'image/jpeg')).toThrowError(/не совпадает/)
    expect(() => inspectImageHeader(Buffer.from('<svg/>'), 'image/jpeg')).toThrowError(/заголовок/)
  })

  it('не принимает форматы, размер кадра которых прототип не проверяет', () => {
    for (const type of ['image/heic','image/heif','image/avif','image/gif','image/bmp']) {
      expect(() => inspectImageHeader(realJpeg, type)).toThrowError(/не поддерживаются/)
    }
    for (const type of ['','image/svg+xml','text/plain','constructor','__proto__']) {
      expect(() => inspectImageHeader(realJpeg, type)).toThrowError(/Выберите растровое фото/)
    }
  })

  it('inspectImageFile не читает файл сверх 20 МиБ, читает небольшие допустимые байты', async () => {
    const png = declaredPng(100,50)
    const read = async () => { throw new Error('test: file read despite size cap') }
    await expect(inspectImageFile({type:'image/png',size:png.length,arrayBuffer:async () => Uint8Array.from(png).buffer})).resolves.toEqual({format:'png',width:100,height:50})
    await expect(inspectImageFile({type:'image/png',size:20*1024*1024+1,arrayBuffer:read})).rejects.toThrowError(/20 МиБ/)
  })
})
