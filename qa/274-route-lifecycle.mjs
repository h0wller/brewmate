import { chromium, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const origin = 'http://127.0.0.1:4173'
const isChunk = url => {
  const name = new URL(url).pathname.split('/').pop()
  return name.startsWith('VisionBench-') && name.endsWith('.js')
}
const viewport = { width: 390, height: 844 }
const options = { viewport, baseURL: origin }
const deferred = () => {
  let resolve
  const promise = new Promise(r => { resolve = r })
  return { promise, resolve }
}
const nav = page => page.getByRole('navigation', { name: 'Основная навигация' })
const today = page => page.getByRole('button', { name: 'Начать с V60', exact: true })
const heading = page => page.getByRole('heading', { name: 'AI Test Bench', exact: true })
const failure = page => page.getByRole('heading', { name: 'Не удалось открыть AI Test Bench', exact: true })
const loading = page => page.getByText('Загрузка AI Test Bench…', { exact: true })
const external = []
function allow(route) {
  const url = new URL(route.request().url())
  if (url.origin === origin && !url.pathname.startsWith('/api/')) return route.continue()
  external.push(url.origin === origin ? 'same-origin API' : url.origin)
  return route.abort()
}
async function enter(page) {
  await nav(page).getByRole('button', { name: 'Лаборатория', exact: true }).click()
  await page.getByRole('button', { name: 'AI-тест', exact: true }).click()
}
async function assertToday(page) {
  await expect(today(page)).toBeVisible()
  await expect(heading(page)).toHaveCount(0)
  await expect(failure(page)).toHaveCount(0)
  await expect(loading(page)).toHaveCount(0)
  assert.equal(new URL(page.url()).hash, '#/')
}
async function delayed(browser, reject) {
  const ctx = await browser.newContext({ ...options, serviceWorkers: 'block' })
  const gate = deferred(), seen = deferred(), finished = deferred()
  let count = 0
  const errors = []
  try {
    await ctx.route('**/*', async route => {
      if (!isChunk(route.request().url())) return allow(route)
      count++
      seen.resolve()
      await gate.promise
      try {
        if (reject) await route.abort('failed')
        else await route.continue()
      } finally { finished.resolve() }
    })
    const page = await ctx.newPage()
    page.on('pageerror', e => errors.push(e.message))
    await page.goto('/#/')
    await assertToday(page)
    await enter(page)
    await expect(loading(page)).toBeVisible()
    await seen.promise
    assert.equal(count, 1)
    await nav(page).getByRole('button', { name: 'Сегодня', exact: true }).click()
    await assertToday(page)
    const settled = page.waitForEvent(reject ? 'requestfailed' : 'requestfinished', {
      predicate: req => isChunk(req.url()), timeout: 10000,
    })
    gate.resolve()
    await finished.promise
    await settled
    // Allow browser task queue and React commits to settle after request completion.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await assertToday(page)
    await enter(page)
    if (reject) {
      await expect(failure(page)).toBeVisible()
      await page.getByRole('button', { name: 'Вернуться в лабораторию', exact: true }).click()
      await expect(page.getByRole('heading', { name: 'Лаборатория', exact: true })).toBeVisible()
    } else await expect(heading(page)).toBeVisible()
    assert.deepEqual(errors, [])
    console.log('PASS late ' + (reject ? 'rejection' : 'success') + ': Today preserved and reentry correct; requests=' + count)
  } finally { gate.resolve(); await ctx.close() }
}
const browser = await chromium.launch()
try {
  await delayed(browser, false)
  await delayed(browser, true)
} finally { await browser.close() }
const profile = await mkdtemp(join(tmpdir(), 'bm274-profile-'))
let ctx
try {
  ctx = await chromium.launchPersistentContext(profile, { ...options, serviceWorkers: 'allow' })
  await ctx.route('**/*', allow)
  let page = ctx.pages()[0] ?? await ctx.newPage()
  await page.goto('/#/')
  await assertToday(page)
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  assert.equal(await page.evaluate(() => location.hash), '#/')
  await ctx.close(); ctx = undefined
  ctx = await chromium.launchPersistentContext(profile, { ...options, serviceWorkers: 'allow', offline: true })
  await ctx.route('**/*', allow)
  page = ctx.pages()[0] ?? await ctx.newPage()
  const response = await page.goto('/#/bench')
  assert(response?.ok() && response.fromServiceWorker())
  assert.equal(await page.evaluate(() => navigator.onLine), false)
  await expect(heading(page)).toBeVisible()
  await expect(failure(page)).toHaveCount(0)
  assert.equal(new URL(page.url()).hash, '#/bench')
  console.log('PASS first-ever direct Bench URL after cold offline process restart')
} finally { if (ctx) await ctx.close(); await rm(profile, { recursive: true, force: true }) }
const fresh = await chromium.launch()
try {
  const context = await fresh.newContext({ ...options, offline: true })
  const page = await context.newPage()
  await assert.rejects(page.goto('/#/bench'), /ERR_INTERNET_DISCONNECTED/)
  console.log('PASS uncached direct offline negative control')
  await context.close()
} finally { await fresh.close() }
assert.deepEqual(external, [])
console.log('PASS no page-routed external or API requests')
