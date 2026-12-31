import { describe, expect, it } from 'vitest'
import { classifyQrText, qrBeanName } from './classify'

const coffeeDocument = {
  coffeejson: '1.0',
  beans: [{
    id: 'bean-1',
    name: 'Кения Ньери',
    roaster: { name: 'Тестовый обжарщик' },
    origin: { items: [{ country: 'Кения', region: 'Ньери' }] },
    process: ['washed'],
    varietals: ['SL28'],
  }],
  recipes: [{
    id: 'recipe-1',
    bean_ref: 'bean-1',
    recommended: true,
    title: 'Утренний V60',
    method: 'pour_over',
    brewer: { id: 'hario-v60', label: 'V60' },
    coffee: { value: 15, unit: 'gram' },
    water: { value: 250, unit: 'gram' },
    water_temp: { value: 93, unit: 'celsius' },
    steps: [{ kind: 'bloom', at_s: 0, to_water: { value: 45, unit: 'gram' } }],
    finish_s: 150,
  }],
}

describe('классификация текста QR', () => {
  it('различает HTTPS-ссылку обжарщика', async () => {
    const result = await classifyQrText('https://roaster.example/coffee/kenya-aa')
    expect(result.kind).toBe('https-link')
    expect(result.label).toBe('HTTPS-ссылка')
    expect(result.url).toBe('https://roaster.example/coffee/kenya-aa')
    expect(result.host).toBe('roaster.example')
    expect(result.preview).toBeUndefined()
  })

  it('распознаёт ссылку CoffeeJSON существующим декодером', async () => {
    const compressed = new Blob([new TextEncoder().encode(JSON.stringify(coffeeDocument))]).stream().pipeThrough(new CompressionStream('deflate'))
    const bytes = new Uint8Array(await new Response(compressed).arrayBuffer())
    const url = 'https://brew.example/r?d=' + btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    const result = await classifyQrText(url)
    expect(result.kind).toBe('coffeejson-link')
    expect(result.label).toBe('CoffeeJSON')
    expect(result.url).toBe(url)
    expect(result.preview?.bean?.name).toBe('Кения Ньери')
    expect(result.preview?.recipe?.title).toBe('Утренний V60')
    expect(result.preview?.bean?.roaster).toBe('Тестовый обжарщик')
    expect(result.error).toBeUndefined()
  })

  it('распознаёт CoffeeJSON внутри QR без ссылки', async () => {
    const result = await classifyQrText(JSON.stringify(coffeeDocument))
    expect(result.kind).toBe('coffeejson-doc')
    expect(result.label).toBe('CoffeeJSON')
    expect(result.url).toBeUndefined()
    expect(result.preview?.recipe?.title).toBe('Утренний V60')
    expect(result.preview?.original).toBe(JSON.stringify(coffeeDocument))
  })

  it('сохраняет CoffeeJSON-ссылку с ошибкой, если данные не читаются', async () => {
    const result = await classifyQrText('https://brew.example/r?d=not-valid-payload')
    expect(result.kind).toBe('coffeejson-link')
    expect(result.preview).toBeUndefined()
    expect(result.error).toBeTruthy()
    expect(result.url).toBeUndefined()
  })

  it('не создаёт активную ссылку для опасных и небезопасных URL', async () => {
    const values = [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      'http://example.com/coffee',
      'https://user:password@example.com/coffee',
      '//evil.example/coffee',
      'https://example.com/coffee\u0007',
      'https://example.com/coffee\n',
      'https:example.com',
      'https://user@example.com/coffee',
    ]
    for (const value of values) {
      const result = await classifyQrText(value)
      expect(result.kind, value).toBe('unsafe-link')
      expect(result.label, value).toBe('Небезопасная ссылка')
      expect(result.url, value).toBeUndefined()
      expect(result.error, value).toBeTruthy()
    }
  })

  it('обычный текст и JSON без coffeejson остаются данными', async () => {
    for (const value of ['Просто текст', '{"name":"не CoffeeJSON"}', 'www.example.com']) {
      const result = await classifyQrText(value)
      expect(result.kind).toBe('text')
      expect(result.label).toBe('Другие данные')
      expect(result.url).toBeUndefined()
    }
  })

  it('принимает HTTPS в верхнем регистре и нормализует адрес', async () => {
    const result = await classifyQrText('HTTPS://ROASTER.EXAMPLE/coffee')
    expect(result.kind).toBe('https-link')
    expect(result.url).toBe('https://roaster.example/coffee')
  })
})

it('offers only a unique literal validated name, never a fallback or control character', async()=>{
  for(const name of [undefined, '', 'x'.repeat(121), 'bad\u202ename','bad\u0007name']) {
    const item=await classifyQrText(JSON.stringify({coffeejson:'1.0',beans:[{id:'one',name}]}))
    expect(qrBeanName(item)).toBeUndefined()
  }
  expect(qrBeanName(await classifyQrText(JSON.stringify({coffeejson:'1.0',beans:[{id:'one',name:'Kenya'}]})))).toBe('Kenya')
  expect(qrBeanName(await classifyQrText(JSON.stringify({coffeejson:'1.0',beans:[{id:'one',name:'Kenya'},{id:'two',name:'Kenya'}]})))).toBeUndefined()
})
