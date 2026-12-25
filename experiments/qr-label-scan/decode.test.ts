import { describe, expect, it } from 'vitest'
import { decodeAllQr, withTileFallback, type QrDecoderHit } from './decode'

function hitAt(text: string, left: number, top: number, size = 20): QrDecoderHit {
  return {
    data: text,
    location: {
      topLeftCorner: { x: left, y: top },
      topRightCorner: { x: left + size, y: top },
      bottomRightCorner: { x: left + size, y: top + size },
      bottomLeftCorner: { x: left, y: top + size },
    },
  }
}

function source(width = 200, height = 120) {
  return { width, height, data: new Uint8ClampedArray(width * height * 4).fill(30) }
}

describe('поиск нескольких QR на одном изображении', () => {
  it('находит два кода и закрашивает первый перед следующим поиском', () => {
    const image = source()
    let calls = 0
    const decoder = (data: Uint8ClampedArray, width: number) => {
      calls++
      if (calls === 1) return hitAt('first', 10, 10)
      if (calls === 2) {
        const index = (20 * width + 20) * 4
        expect([data[index], data[index + 1], data[index + 2], data[index + 3]]).toEqual([255, 255, 255, 255])
        return hitAt('second', 120, 50)
      }
      return null
    }
    const found = decodeAllQr(image, decoder)
    expect(found.map(item => item.text)).toEqual(['first', 'second'])
    expect(found[0].bounds).toEqual({ left: 10, top: 10, right: 30, bottom: 30 })
    expect(calls).toBe(3)
  })

  it('не дублирует одинаковый текст и продолжает маскировать область', () => {
    const image = source()
    let calls = 0
    const decoder = () => {
      calls++
      if (calls <= 2) return hitAt('same', 40, 30)
      return null
    }
    const found = decodeAllQr(image, decoder)
    expect(found.map(item => item.text)).toEqual(['same'])
    expect(calls).toBe(3)
  })

  it('возвращает пустой список, если кодов нет', () => {
    const found = decodeAllQr(source(), () => null)
    expect(found).toEqual([])
  })

  it('ограничивает число кодов и проверяет размер буфера', () => {
    const image = source(300, 100)
    let calls = 0
    const decoder = () => {
      const left = (calls++ * 40) + 5
      return hitAt(`code-${calls}`, left, 10, 15)
    }
    const found = decodeAllQr(image, decoder, 2)
    expect(found.map(item => item.text)).toEqual(['code-1', 'code-2'])
    expect(calls).toBe(2)
    expect(decodeAllQr({ ...source(), data: new Uint8ClampedArray(10) }, decoder)).toEqual([])
  })
})

describe('bounded split fallback', () => {
  it('tries overlapping horizontal halves and translates crop coordinates', () => {
    let calls = 0
    const cropped = withTileFallback((_data, width) => {
      calls++
      if (width === 200 || calls < 3) return null
      return hitAt('right', 10, 10)
    })
    const { data, width, height } = source()
    expect(cropped(data, width, height)).toEqual(hitAt('right', 90, 10))
    expect(calls).toBe(3)
  })
  it('keeps the original payload, even whitespace and control characters', () => {
    let calls = 0
    expect(decodeAllQr(source(), () => calls++ === 0 ? hitAt('https://example.com\n', 10, 10) : null)[0].text)
      .toBe('https://example.com\n')
  })
  it('limits full-frame and tile attempts if nothing is recognized', () => {
    let calls = 0
    const wrapped = withTileFallback(() => { calls++; return null })
    const {data,width,height} = source()
    expect(wrapped(data,width,height)).toBeNull()
    expect(calls).toBe(5)
  })
})
