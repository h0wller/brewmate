import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test'

const origin = 'http://127.0.0.1:4173'
const now = () => performance.now()
const ms = (start: number) => Math.round((now() - start) * 10) / 10

test('current PWA local cold launch and first offline route baseline', async ({ request }) => {
  test.setTimeout(180_000)
  expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
  const roots: string[] = []
  let context: BrowserContext | undefined
  const samples: Record<string, number>[] = []
  const launch = (dir: string, offline = false) => chromium.launchPersistentContext(dir, {
    executablePath: process.env.BREWMATE_E2E_CHROMIUM_PATH || undefined,
    baseURL: origin, viewport: { width: 390, height: 844 }, offline,
  })
  const newRoot = async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bm234-perf-'))
    roots.push(dir)
    return dir
  }
  const getPage = async (ctx: BrowserContext) => ctx.pages()[0] ?? await ctx.newPage()
  const readyToday = async (page: Page) => {
    await expect(page.getByRole('heading', { name: 'Сегодня', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Начать с V60', exact: true })).toBeVisible()
  }
  const dismiss = async (page: Page) => {
    const notice = page.getByRole('button', { name: 'Понятно', exact: true })
    if (await notice.isVisible()) await notice.click()
  }
  try {
    for (let i = 0; i < 3; i++) {
      const dir = await newRoot()
      const sample: Record<string, number> = {}
      let t = now()
      context = await launch(dir)
      let page = await getPage(context)
      sample.onlineLaunchMs = ms(t)
      t = now()
      const online = await page.goto('/#/', { waitUntil: 'domcontentloaded' })
      expect(online?.ok()).toBe(true)
      await readyToday(page)
      sample.onlineNavReadyMs = ms(t)
      await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
      await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
      sample.onlineNavToSwControlMs = ms(t)
      if (i === 0) console.log('ENV ' + JSON.stringify(await page.evaluate(() => ({
        userAgent: navigator.userAgent, hardwareConcurrency: navigator.hardwareConcurrency,
        viewport: [innerWidth, innerHeight], devicePixelRatio,
      }))))
      console.log('ONLINE_RESOURCES ' + JSON.stringify(await page.evaluate(() =>
        performance.getEntriesByType('resource').filter(r => new URL(r.name).pathname.endsWith('.js'))
          .map(r => { const e = r as PerformanceResourceTiming; return { path: new URL(e.name).pathname,
            transferSize: e.transferSize, encodedBodySize: e.encodedBodySize, decodedBodySize: e.decodedBodySize } }))))
      await page.goto('about:blank')
      await context.close()
      context = undefined
      t = now()
      context = await launch(dir, true)
      page = await getPage(context)
      sample.offlineLaunchMs = ms(t)
      t = now()
      const offline = await page.goto('/#/', { waitUntil: 'domcontentloaded' })
      expect(offline?.fromServiceWorker()).toBe(true)
      await readyToday(page)
      expect(await page.evaluate(() => navigator.onLine)).toBe(false)
      sample.offlineNavReadyMs = ms(t)
      await dismiss(page)
      const nav = page.getByRole('navigation', { name: 'Основная навигация' })
      t = now()
      await nav.getByRole('button', { name: 'Журнал', exact: true }).click()
      await expect(page.getByRole('heading', { name: 'Журнал', exact: true })).toBeVisible()
      sample.offlineFirstJournalMs = ms(t)
      t = now()
      await nav.getByRole('button', { name: 'Лаборатория', exact: true }).click()
      await expect(page.getByRole('heading', { name: 'Лаборатория', exact: true })).toBeVisible()
      sample.offlineFirstLabMs = ms(t)
      t = now()
      await page.getByRole('button', { name: 'AI-тест', exact: true }).click()
      await expect(page.getByRole('heading', { name: 'AI Test Bench', exact: true })).toBeVisible()
      sample.offlineFirstBenchMs = ms(t)
      await nav.getByRole('button', { name: 'Лаборатория', exact: true }).click()
      await expect(page.getByRole('heading', { name: 'Лаборатория', exact: true })).toBeVisible()
      t = now()
      await page.getByRole('button', { name: 'AI-тест', exact: true }).click()
      await expect(page.getByRole('heading', { name: 'AI Test Bench', exact: true })).toBeVisible()
      sample.offlineWarmBenchMs = ms(t)
      expect(Object.values(sample).every(v => Number.isFinite(v) && v >= 0)).toBe(true)
      samples.push(sample)
      console.log('SAMPLE ' + JSON.stringify({ run: i + 1, ...sample }))
      await context.close()
      context = undefined
    }
    context = await launch(await newRoot(), true)
    const page = await getPage(context)
    await expect(page.goto('/#/')).rejects.toThrow('ERR_INTERNET_DISCONNECTED')
    console.log('NEGATIVE_CONTROL uncached offline navigation rejected')
    const medians = Object.fromEntries(Object.keys(samples[0]).map(k =>
      [k, samples.map(s => s[k]).sort((a, b) => a - b)[1]]))
    console.log('MEDIANS ' + JSON.stringify(medians))
  } finally {
    await context?.close()
    await Promise.all(roots.map(dir => rm(dir, { recursive: true, force: true })))
  }
})
