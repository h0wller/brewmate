import { chromium } from '@playwright/test'
import assert from 'node:assert/strict'
const origin = 'http://127.0.0.1:4173'
const browser = await chromium.launch()
const bench = /\/assets\/VisionBench-[^/]+\.js$/
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' })
  const page = await ctx.newPage()
  const requested = []
  page.on('request', req => requested.push(new URL(req.url()).pathname))
  await ctx.route('**/*', route => {
    const url = new URL(route.request().url())
    return url.origin === origin && !url.pathname.startsWith('/api/') ? route.continue() : route.abort()
  })
  await page.goto(origin + '/#/')
  await page.getByRole('button', { name: 'Начать с V60', exact: true }).waitFor()
  assert(!requested.some(path => bench.test(path)), 'VisionBench chunk requested on Today')
  const nav = page.getByRole('navigation', { name: 'Основная навигация' })
  await nav.getByRole('button', { name: 'Лаборатория', exact: true }).click()
  await page.getByRole('button', { name: 'AI-тест', exact: true }).click()
  await page.getByRole('heading', { name: 'AI Test Bench', exact: true }).waitFor()
  const chunk = requested.find(path => bench.test(path))
  assert(chunk, 'deferred VisionBench chunk not requested')
  console.log('Deferred chunk requested only after entering Bench:', chunk)
  await ctx.close()

  const broken = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' })
  await broken.route('**/*', route => {
    const url = new URL(route.request().url())
    return url.origin === origin && !url.pathname.startsWith('/api/') && url.pathname !== chunk
      ? route.continue() : route.abort()
  })
  const p = await broken.newPage()
  await p.goto(origin + '/#/')
  await p.getByRole('button', { name: 'Начать с V60', exact: true }).waitFor()
  await p.getByRole('navigation', { name: 'Основная навигация' }).getByRole('button', { name: 'Лаборатория', exact: true }).click()
  await p.getByRole('button', { name: 'AI-тест', exact: true }).click()
  await p.getByRole('heading', { name: 'Не удалось открыть AI Test Bench', exact: true }).waitFor()
  await p.getByRole('button', { name: 'Вернуться в лабораторию', exact: true }).click()
  await p.getByRole('heading', { name: 'Лаборатория', exact: true }).waitFor()
  await p.getByRole('navigation', { name: 'Основная навигация' }).getByRole('button', { name: 'Сегодня', exact: true }).click()
  await p.getByRole('button', { name: 'Начать с V60', exact: true }).waitFor()
  console.log('Synthetic chunk failure isolated; Lab and Today recovered without reload')
  await broken.close()
} finally { await browser.close() }
