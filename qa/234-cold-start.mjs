import { chromium } from '@playwright/test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'

const origin = 'http://127.0.0.1:4173'
const results = { sha: process.env.GITHUB_SHA ?? null, node: process.version,
  platform: process.platform, viewport: { width: 390, height: 844 },
  note: 'Loopback, fresh persistent profiles, HTTP cache disabled by routing; no network/CPU throttle. Node monotonic durations; resource timings sampled at CTA, SW may already be active. Not device/field metrics.',
  runs: [], negative: null, firstEverOfflineVision: null }
const ms = start => Math.round((performance.now() - start) * 10) / 10
const profiles = []
const attemptedExternal = []
async function profile() {
  const dir = await mkdtemp(join(tmpdir(), 'bm234-'))
  profiles.push(dir)
  return dir
}
async function open(dir, offline = false) {
  const start = performance.now()
  const context = await chromium.launchPersistentContext(dir, {
    viewport: results.viewport, offline, serviceWorkers: 'allow',
  })
  try {
    await context.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.origin === origin && !url.pathname.startsWith('/api/')) return route.continue()
      attemptedExternal.push(url.origin === origin ? 'same-origin API' : url.origin)
      return route.abort()
    })
    return { context, page: context.pages()[0] ?? await context.newPage(), start }
  } catch (error) {
    await context.close()
    throw error
  }
}
async function today(session, offline) {
  const { page, start } = session
  const begin = performance.now()
  const response = await page.goto(origin + '/#/', { waitUntil: 'domcontentloaded' })
  assert(response?.ok(), 'Today document must succeed')
  if (offline) assert(response.fromServiceWorker(), 'offline document must be served by service worker')
  await page.getByRole('button', { name: 'Начать с V60', exact: true }).waitFor({ state: 'visible' })
  const navigationMs = ms(begin), launchMs = ms(start)
  const timing = await page.evaluate(() => ({
    online: navigator.onLine, ua: navigator.userAgent,
    controlled: !!navigator.serviceWorker.controller,
    javascript: performance.getEntriesByType('resource').filter(e => new URL(e.name).pathname.endsWith('.js')).map(e => ({
      path: new URL(e.name).pathname, transferSize: e.transferSize, encodedBodySize: e.encodedBodySize,
      decodedBodySize: e.decodedBodySize, duration: Math.round(e.duration * 10) / 10,
    })),
  }))
  assert.equal(timing.online, !offline)
  return { navigationMs, launchMs, ...timing, documentFromSW: response.fromServiceWorker() }
}
async function installed(page) {
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, { timeout: 15000 })
}
async function vision(page) {
  const notice = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await notice.isVisible()) await notice.click()
  const labStart = performance.now()
  await page.getByRole('navigation', { name: 'Основная навигация' }).getByRole('button', { name: 'Лаборатория', exact: true }).click()
  await page.getByRole('heading', { name: 'Лаборатория', exact: true }).waitFor({ state: 'visible' })
  const labMs = ms(labStart)
  const begin = performance.now()
  await page.getByRole('button', { name: 'AI-тест', exact: true }).click()
  await page.getByRole('heading', { name: 'AI Test Bench', exact: true }).waitFor({ state: 'visible' })
  return { labMs, visionMs: ms(begin) }
}
async function sample(index, visitOnline = true) {
  const dir = await profile()
  let s = await open(dir)
  let online
  try {
    online = await today(s, false)
    await installed(s.page)
    if (visitOnline) online.routes = await vision(s.page)
  } finally { await s.context.close() }
  s = await open(dir, true)
  try {
    const offline = await today(s, true)
    offline.routes = await vision(s.page)
    return { index, online, offline }
  } finally { await s.context.close() }
}
try {
  const negative = await open(await profile(), true)
  try {
    await assert.rejects(negative.page.goto(origin + '/#/'), /ERR_INTERNET_DISCONNECTED/)
    results.negative = 'fresh profile cannot open offline'
  } finally { await negative.context.close() }
  for (let i = 1; i <= 5; i++) {
    const run = await sample(i)
    results.runs.push(run)
    console.log(JSON.stringify(run))
  }
  results.firstEverOfflineVision = await sample(6, false)
  console.log('first-ever VisionBench route offline:', JSON.stringify(results.firstEverOfflineVision))
  assert.equal(attemptedExternal.length, 0, 'unexpected external/API requests: ' + attemptedExternal.join(', '))
} finally {
  results.attemptedExternal = attemptedExternal
  await mkdir('qa-evidence', { recursive: true })
  await writeFile('qa-evidence/timings.json', JSON.stringify(results, null, 2) + '\n')
  await Promise.all(profiles.map(dir => rm(dir, { recursive: true, force: true })))
}
