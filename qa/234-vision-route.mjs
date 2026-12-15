import { chromium } from '@playwright/test'
import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
const chunks = (await readdir('dist/assets')).filter(n => /^VisionBench-.*\.js$/.test(n))
const baseline = process.argv[2] === 'baseline'
if (baseline) {
  assert.equal(chunks.length, 0, 'baseline expected eager VisionBench')
  console.log('RED: baseline has no independently loadable VisionBench chunk')
} else {
  assert.equal(chunks.length, 1, 'candidate must emit one VisionBench chunk')
  console.log('Candidate chunk:', chunks[0])
  const browser = await chromium.launch()
  const origin = 'http://127.0.0.1:4173'
  const asset = origin + '/assets/' + chunks[0]
  async function fresh() {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' })
    await context.route('**/*', route => {
      const url = new URL(route.request().url())
      return url.origin === origin && !url.pathname.startsWith('/api/') ? route.continue() : route.abort()
    })
    return { context, page: await context.newPage() }
  }
  async function enter(page) {
    await page.getByRole('navigation', { name: 'Основная навигация' }).getByRole('button', { name: 'Лаборатория', exact: true }).click()
    await page.getByRole('button', { name: 'AI-тест', exact: true }).click()
  }
  const heading = page => page.getByRole('heading', { name: 'AI Test Bench', exact: true })
  const today = page => page.getByRole('button', { name: 'Начать с V60', exact: true })
  try {
    const { context, page } = await fresh()
    let requests = 0, release
    const gate = new Promise(resolve => { release = resolve })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await context.route(asset, async route => { requests++; await gate; await route.continue() })
    try {
      await page.goto(origin + '/#/')
      await today(page).waitFor({ state: 'visible', timeout: 10000 })
      assert.equal(requests, 0, 'VisionBench must not be loaded at Today')
      await enter(page)
      await page.getByText('Загрузка AI Test Bench…', { exact: true }).waitFor({ state: 'visible', timeout: 10000 })
      assert.equal(requests, 1, 'exactly one deferred request')
      assert(await page.getByRole('navigation', { name: 'Основная навигация' }).isVisible())
      release()
      await heading(page).waitFor({ state: 'visible', timeout: 10000 })
      assert.deepEqual(errors, [])
      console.log('PASS deferred loading and navigation preserved')
    } finally { release(); await context.close() }
    const fail = await fresh()
    try {
      await fail.context.route(asset, route => route.abort('failed'))
      await fail.page.goto(origin + '/#/')
      await today(fail.page).waitFor({ state: 'visible', timeout: 10000 })
      await enter(fail.page)
      await fail.page.getByRole('heading', { name: /Что-то пошло не так/ }).waitFor({ state: 'visible', timeout: 10000 })
      assert(await fail.page.getByRole('navigation', { name: 'Основная навигация' }).isVisible())
      await fail.page.getByRole('navigation', { name: 'Основная навигация' }).getByRole('button', { name: 'Сегодня', exact: true }).click()
      await today(fail.page).waitFor({ state: 'visible', timeout: 10000 })
      await fail.context.unroute(asset)
      await enter(fail.page)
      await fail.page.getByRole('button', { name: 'Перезагрузить', exact: true }).click()
      await heading(fail.page).waitFor({ state: 'visible', timeout: 10000 })
      console.log('PASS route-local failure, escape to Today, reload recovery')
    } finally { await fail.context.close() }
  } finally { await browser.close() }
}
