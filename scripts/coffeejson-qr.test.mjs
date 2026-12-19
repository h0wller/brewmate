import { expect, test } from 'vitest'
import { inflateSync } from 'node:zlib'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { makeCoffeeJsonQr } from './coffeejson-qr.mjs'
import { decodeSharePreview } from '../src/coffeejson/sharePreview'

const origin = 'https://coffee.example'
const lot = { coffeejson: '1.3', beans: [{ id: 'lot-1', name: 'Геша · Nariño' }], recipes: [
  { title: 'V60', bean_ref: 'lot-1', water: { value: 250, unit: 'gram' } },
] }
const source = JSON.stringify(lot)

test('QR uses a local zlib/base64url link that the actual viewer decodes without altering the document', async () => {
  const { url, svg } = makeCoffeeJsonQr(origin, source)
  const parsed = new URL(url)
  expect(parsed.origin + parsed.pathname).toBe(origin + '/r')
  const d = parsed.searchParams.get('d')
  expect(d).toMatch(/^[a-zA-Z0-9_-]+$/)
  expect(JSON.parse(inflateSync(Buffer.from(d, 'base64url')).toString())).toEqual(lot)
  expect((await decodeSharePreview(parsed.search)).bean.name).toBe('Геша · Nariño')
  expect(svg).toContain('fill="white"')
  expect(svg).toContain('fill="black"')
  expect(svg).toMatch(/<path d="M\d+,4l/)
})

test('refuses private/non-recipe envelopes, oversized or excessively dense links', () => {
  expect(() => makeCoffeeJsonQr(origin, JSON.stringify({ ...lot, sessions: [] }))).toThrow(/публичный/)
  expect(() => makeCoffeeJsonQr(origin, '{"coffeejson":"1.3","recipes":[]}')).toThrow(/зерна или рецепта/)
  expect(() => makeCoffeeJsonQr(origin, JSON.stringify({ ...lot, beans: [{ name: 'Я'.repeat(4100) }] }))).toThrow(/8192/)
  const noisy = Array.from({ length: 270 }, (_, i) => ((i * 934765091) >>> 0).toString(36)).join(' ')
  expect(() => makeCoffeeJsonQr(origin, JSON.stringify({ ...lot, beans: [{ name: noisy }] }))).toThrow(/QR/)
})

test('only accepts an HTTPS origin or an explicit local test server', () => {
  for (const bad of ['http://coffee.example', 'https://u@coffee.example', 'https://coffee.example/app',
    'https://coffee.example/?a=b', 'https://coffee.example/#a']) {
    expect(() => makeCoffeeJsonQr(bad, source)).toThrow(/адрес/)
  }
  expect(makeCoffeeJsonQr('http://127.0.0.1:4173', source).url).toMatch(/^http:\/\/127\.0\.0\.1:4173\/r\?d=/)
})

test('CLI writes SVG, prints the URL and never overwrites an existing file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brewmate-qr-test-'))
  try {
    const input = join(dir, 'lot.json')
    const output = join(dir, 'lot.svg')
    writeFileSync(input, source)
    const cmd = ['scripts/coffeejson-qr.mjs', '--public', origin, input, output]
    expect(execFileSync(process.execPath, cmd, { encoding: 'utf8' }).trim()).toBe(makeCoffeeJsonQr(origin, source).url)
    const before = readFileSync(output, 'utf8')
    expect(before).toBe(makeCoffeeJsonQr(origin, source).svg + '\n')
    expect(() => execFileSync(process.execPath, cmd, { stdio: 'pipe' })).toThrow(/существует/)
    expect(readFileSync(output, 'utf8')).toBe(before)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
