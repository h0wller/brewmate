import { expect, test, type Locator, type Page } from '@playwright/test'

const sections = ['Сегодня', 'Журнал', 'Лаборатория'] as const
const fixture = '/src/ui/shell-fixture/index.html'
const nav = (page: Page) => page.getByRole('navigation', { name: 'Основная навигация' })
const brew = (page: Page) => page.getByRole('button', { name: 'Заварить', exact: true })
const heading = (page: Page, name: string) => page.getByRole('heading', { name, level: 1, exact: true })

// A visible bounding box alone does not establish that a touch target is reachable.
async function reachable(target: Locator) {
  await target.scrollIntoViewIfNeeded()
  await expect(target).toBeInViewport()
  const hit = await target.evaluate(el => {
    const r = el.getBoundingClientRect()
    const x = (Math.max(0, r.left) + Math.min(innerWidth, r.right)) / 2
    const y = (Math.max(0, r.top) + Math.min(innerHeight, r.bottom)) / 2
    return Math.min(innerWidth, r.right) > Math.max(0, r.left) &&
      Math.min(innerHeight, r.bottom) > Math.max(0, r.top) &&
      el.contains(document.elementFromPoint(x, y))
  })
  expect(hit).toBe(true)
}

for (const colorScheme of ['light', 'dark'] as const) {
  for (const viewport of [{ width: 320, height: 480 }, { width: 320, height: 568 }, { width: 568, height: 320 }]) {
    for (const scale of [100, 200]) {
      test(`S-01 ${colorScheme} ${viewport.width}x${viewport.height} ${scale}%`, async ({ page, context, baseURL }, info) => {
        const outside: string[] = []
        const base = new URL(baseURL!)
        await context.route('**/*', route => {
          const u = new URL(route.request().url())
          if (u.origin === base.origin && !/^\/api(?:\/|$)/.test(u.pathname)) return route.continue()
          outside.push(u.href)
          return route.abort()
        })
        await page.setViewportSize(viewport)
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
        expect((await page.goto(fixture))?.ok()).toBe(true)
        await expect(heading(page, 'Сегодня')).toBeVisible()
        await page.evaluate(percent => { document.documentElement.style.fontSize = percent + '%' }, scale)
        const startURL = page.url()
        // Regression: a nonzero border box can consist entirely of padding.
        const mainContentHeight = await page.getByRole('main').evaluate(el => {
          const css = getComputedStyle(el)
          return el.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom)
        })
        expect(mainContentHeight).toBeGreaterThan(0)
        const repeat = page.getByRole('button', { name: 'Повторить чашку', exact: true })
        await reachable(repeat)
        await repeat.tap()
        await expect(page.getByRole('dialog')).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(page.getByRole('dialog')).not.toBeVisible()
        await expect(repeat).toBeFocused()
        await expect(nav(page)).toHaveCount(1)
        for (const name of sections) {
          const link = nav(page).getByRole('link', { name, exact: true })
          await reachable(link)
          await link.tap()
          await expect(link).toHaveAttribute('aria-current', 'page')
          await expect(heading(page, name)).toBeFocused()
          await reachable(heading(page, name))
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width)
        }
        await reachable(brew(page))
        await brew(page).tap()
        const dialog = page.getByRole('dialog', { name: 'Выбрать способ заваривания' })
        await expect(dialog).toBeVisible()
        expect(await dialog.evaluate(el => el.matches(':modal'))).toBe(true)
        for (const [label, status] of [['Повторить последнюю чашку', 'План открыт: Воскресный V60. Таймер не запущен.'], ['Выбрать другой рецепт', 'План открыт: Утренний фильтр. Таймер не запущен.']]) {
          const button = dialog.getByRole('button', { name: label, exact: true })
          await reachable(button)
          await button.tap()
          await expect(dialog.getByRole('status')).toHaveText(status)
        }
        await page.keyboard.press('Escape')
        await expect(dialog).not.toBeVisible()
        await expect(brew(page)).toBeFocused()
        await reachable(brew(page))
        await page.keyboard.press('Enter')
        await expect(dialog).toBeVisible()
        const close = dialog.getByRole('button', { name: 'Закрыть', exact: true })
        await reachable(close)
        await close.tap()
        await expect(dialog).not.toBeVisible()
        await expect(brew(page)).toBeFocused()
        // Keyboard sequential navigation must reach the first rail link from brew.
        await page.keyboard.press('Tab')
        const first = nav(page).getByRole('link', { name: 'Сегодня', exact: true })
        await expect(first).toBeFocused()
        await page.keyboard.press('Enter')
        await expect(heading(page, 'Сегодня')).toBeFocused()
        await reachable(heading(page, 'Сегодня'))
        expect(page.url()).toBe(startURL)
        await expect(page.getByRole('timer')).toHaveCount(0)
        expect(outside).toEqual([])
        expect(await page.evaluate(async () => ({ local: localStorage.length, session: sessionStorage.length, databases: await indexedDB.databases(), workers: (await navigator.serviceWorker.getRegistrations()).length }))).toEqual({ local: 0, session: 0, databases: [], workers: 0 })
        await info.attach('S01-final-screen', { body: await page.screenshot(), contentType: 'image/png' })
      })
    }
  }
}
