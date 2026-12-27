import { describe, expect, it } from 'vitest'
import { normalizeLabelPixels } from './localLabelImage'

describe('local label contrast normalization', () => {
  it('keeps a dark printed feature legible on a lighter local background', () => {
    const width = 100, height = 80
    const data = new Uint8ClampedArray(width * height * 4)
    for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i += 4) {
      const background = 95 + x
      const mark = x === 45 && y > 6 && y < 72
      data[i] = data[i + 1] = data[i + 2] = mark ? 20 : background
      data[i + 3] = 255
    }
    normalizeLabelPixels(data, width, height)
    const pixel = (x: number, y: number) => data[(y * width + x) * 4]
    expect(pixel(45, 40)).toBeLessThan(70)
    expect(pixel(40, 40)).toBeGreaterThan(190)
    expect(pixel(85, 40)).toBeGreaterThan(190)
    expect(data[(40 * width + 45) * 4 + 3]).toBe(255)
  })
  it('handles a flat light image and a tiny image without invented black strokes', () => {
    const light = new Uint8ClampedArray([150, 150, 150, 255])
    normalizeLabelPixels(light, 1, 1)
    expect([...light]).toEqual([255, 255, 255, 255])
  })
})

it('preserves white strokes on a dark package during illumination correction', () => {
  const pixels = new Uint8ClampedArray(100*50*4)
  for (let i=0;i<5000;i++) {
    const v = i%100 >= 45 && i%100 <= 50 ? 235 : 22
    pixels.set([v,v,v,255],i*4)
  }
  normalizeLabelPixels(pixels,100,50)
  expect(pixels[45*4]).toBeLessThan(80)
  expect(pixels[40*4]).toBeGreaterThan(180)
})
