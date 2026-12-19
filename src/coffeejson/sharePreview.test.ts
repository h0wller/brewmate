import { describe, expect, it } from 'vitest'
import { decodeSharePreview, readSharePreview } from './sharePreview'

const doc = { coffeejson: '1.3', beans: [{ id: 'кафе', name: 'Лот №1', varietals: ['Gesha'] }],
  recipes: [{ title: 'План', bean_ref: 'кафе', coffee: { value: 15, unit: 'gram' }, based_on: 'https://roaster.example/recipe' }] }
const query = (bytes: Uint8Array) =>
  '?d=' + btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const utf8 = (text: string) => new TextEncoder().encode(text)
async function deflate(text: string) {
  const stream = new Blob([utf8(text)]).stream().pipeThrough(new CompressionStream('deflate'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

describe('CoffeeJSON readonly share page', () => {
  it('decodes UTF‑8 JSON and zlib, keeps the original file and makes no brewing assumptions', async () => {
    const json = JSON.stringify(doc)
    for (const encoded of [utf8(json), await deflate(json)]) {
      const result = await decodeSharePreview(query(encoded))
      expect(result.original).toBe(json)
      expect(result.bean).toMatchObject({ name: 'Лот №1', varietals: ['Gesha'] })
      expect(result.recipe).toMatchObject({ title: 'План', coffee: '15 г', temp: '', water: '', source: 'https://roaster.example/recipe' })
    }
  })
  it('honors explicit bean references and does not infer a match from duplicates', () => {
    expect(readSharePreview({ ...doc, beans: [...doc.beans, ...doc.beans] }).bean).toBeUndefined()
    expect(readSharePreview({ ...doc, recipes: [{ title: 'План', bean_ref: 'absent' }] }).bean).toBeUndefined()
    expect(readSharePreview({ coffeejson: '1.0', beans: doc.beans }).recipe).toBeUndefined()
  })
  it('rejects invalid URLs as sources and invalid or oversized transports', async () => {
    expect(readSharePreview({ ...doc, recipes: [{ ...doc.recipes[0], based_on: 'javascript:void(0)' }] }).recipe?.source).toBeUndefined()
    await expect(decodeSharePreview('?d=%%%')).rejects.toThrow()
    await expect(decodeSharePreview('?d=a&d=b')).rejects.toThrow()
    await expect(decodeSharePreview(query(await deflate(JSON.stringify({ ...doc, note: 'x'.repeat(8500) }))))).rejects.toThrow('слишком большой')
    await expect(decodeSharePreview(query(utf8(JSON.stringify({ ...doc, coffeejson: '2.0' }))))).rejects.toThrow('1.x')
  })
})
