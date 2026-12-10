import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

const fixture = '/src/ui/shell-fixture/index.html'
const names = ['Сегодня', 'Журнал', 'Лаборатория'] as const
const nav = (page: Page) => page.getByRole('navigation', { name: 'Основная навигация' })
const link = (page: Page, name: string) => nav(page).getByRole('link', { name, exact: true })
const heading = (page: Page, name: string) => page.getByRole('heading', { name, level: 1, exact: true })
const brew = (page: Page) => page.getByRole('button', { name: 'Заварить', exact: true })
const chooser = (page: Page) => page.getByRole('dialog', { name: 'Выбрать способ заваривания' })

test.beforeEach(async ({ context, baseURL }) => {
  const calls: string[] = []
  const outside: string[] = []
  await context.exposeBinding('__bmuxShellWrite', (_source, name: string) => { calls.push(name) })
  await context.exposeBinding('__bmuxShellTrace', () => ({ calls, outside }))
  const origin = new URL(baseURL!)
  const loopbackAsset = (url: URL) => url.host === origin.host && !/^\/api(?:\/|$)/.test(url.pathname)
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.protocol === origin.protocol && loopbackAsset(url)) return route.continue()
    outside.push(url.toString())
    return route.abort()
  })
  await context.routeWebSocket('**/*', socket => {
    if (loopbackAsset(new URL(socket.url()))) socket.connectToServer()
    else { outside.push(socket.url()); void socket.close() }
  })
  await context.addInitScript(() => {
    const signal = (name: string) => {
      void (globalThis as unknown as { __bmuxShellWrite(name: string): Promise<void> }).__bmuxShellWrite(name)
    }
    const watch = (object: object, key: string, name: string) => {
      const current = Reflect.get(object, key) as (...args: unknown[]) => unknown
      Reflect.set(object, key, function (this: unknown, ...args: unknown[]) {
        signal(name)
        return Reflect.apply(current, this, args)
      })
    }
    for (const key of ['setItem', 'removeItem', 'clear']) watch(Storage.prototype, key, 'Storage.' + key)
    watch(IDBFactory.prototype, 'open', 'IndexedDB.open')
    watch(IDBFactory.prototype, 'deleteDatabase', 'IndexedDB.deleteDatabase')
    watch(ServiceWorkerContainer.prototype, 'register', 'ServiceWorker.register')
  })
})

test.afterEach(async ({ page }) => {
  if (new URL(page.url()).protocol !== 'http:') return
  const result = await page.evaluate(async () => ({
    ...await (globalThis as unknown as {
      __bmuxShellTrace(): Promise<{ calls: string[]; outside: string[] }>
    }).__bmuxShellTrace(),
    local: localStorage.length,
    session: sessionStorage.length,
    idb: await indexedDB.databases(),
    sw: (await navigator.serviceWorker.getRegistrations()).length,
  }))
  expect(result).toEqual({ calls: [], outside: [], local: 0, session: 0, idb: [], sw: 0 })
})

async function open(page: Page) {
  expect((await page.goto(fixture))?.ok()).toBe(true)
  await expect(heading(page, 'Сегодня')).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Основная навигация', includeHidden: true })).toHaveCount(1)
  await expect(nav(page).getByRole('link')).toHaveCount(3)
  await expect(nav(page).getByRole('button', { name: 'Заварить', exact: true })).toHaveCount(0)
  await expect(brew(page)).toHaveCount(1)
  await expect(page.locator('[data-bmux][data-theme="system"]')).toHaveCount(1)
}

async function current(page: Page, name: string) {
  await expect(link(page, name)).toHaveAttribute('aria-current', 'page')
  await expect(nav(page).locator('[aria-current]:not([aria-current="false"])')).toHaveCount(1)
}

test('Семантическая навигация, фокус после перехода, мышь/клавиатура и отсутствие изменения URL', async ({ page }) => {
  await open(page)
  const before = page.url()
  await current(page, 'Сегодня')
  for (const name of ['Журнал', 'Лаборатория', 'Сегодня'] as const) {
    await link(page, name).focus()
    await page.keyboard.press('Enter')
    await current(page, name)
    await expect(heading(page, name)).toBeFocused()
    expect(page.url()).toBe(before)
    if (name === 'Журнал') {
      for (const cup of ['Воскресный V60', 'Утренний фильтр']) await expect(page.getByText(cup, { exact: true })).toBeVisible()
    }
    if (name === 'Лаборатория') {
      for (const zone of ['Чашка', 'Зерно и помол', 'Среда']) await expect(page.getByRole('heading', { name: zone, exact: true })).toBeVisible()
    }
  }
  await link(page, 'Лаборатория').click()
  expect(page.url()).toBe(before)
  await page.reload()
  await current(page, 'Сегодня')
  await expect(heading(page, 'Сегодня')).toBeVisible()

  for (const [name, id] of [['Журнал', 'journal'], ['Лаборатория', 'lab'], ['Сегодня', 'today']] as const) {
    const href = await link(page, name).getAttribute('href')
    expect(href).toBe('?section=' + id)
    // Resolve the real href without dispatching the shell's ordinary click handler.
    const direct = new URL(href!, before)
    expect((await page.goto(direct.href))?.ok()).toBe(true)
    await expect(heading(page, name)).toBeVisible()
    await current(page, name)
    expect(page.url()).toBe(direct.href)
  }
})

test('Один DOM: focus/active переживают телефон → широкий экран → телефон', async ({ page }) => {
  await open(page)
  await link(page, 'Журнал').click()
  await expect(heading(page, 'Журнал')).toBeFocused()
  await page.setViewportSize({ width: 1280, height: 900 })
  await expect(heading(page, 'Журнал')).toBeFocused()
  await current(page, 'Журнал')
  await link(page, 'Лаборатория').focus()
  await page.setViewportSize({ width: 320, height: 780 })
  await expect(link(page, 'Лаборатория')).toBeFocused()
  await current(page, 'Журнал')
  await expect(page.getByRole('navigation', { name: 'Основная навигация', includeHidden: true })).toHaveCount(1)
  for (const name of names) await expect(link(page, name)).toHaveCount(1)
})

test('Нативный выбор заваривания: два варианта, отмена и возврат фокуса', async ({ page }) => {
  await open(page)
  const before = page.url()
  await brew(page).focus()
  await brew(page).press('Enter')
  await expect(chooser(page)).toBeVisible()
  expect(await chooser(page).evaluate(el => el instanceof HTMLDialogElement && el.matches(':modal'))).toBe(true)
  await expect(chooser(page).getByRole('button')).toHaveCount(3)
  await expect(chooser(page).locator(':focus')).toHaveCount(1)
  const status = chooser(page).getByRole('status')
  await chooser(page).getByRole('button', { name: 'Повторить последнюю чашку', exact: true }).click()
  await expect(status).toHaveText('План открыт: Воскресный V60. Таймер не запущен.')
  await chooser(page).getByRole('button', { name: 'Выбрать другой рецепт', exact: true }).click()
  await expect(status).toHaveText('План открыт: Утренний фильтр. Таймер не запущен.')
  await expect(page.getByRole('timer')).toHaveCount(0)
  expect(page.url()).toBe(before)
  await page.keyboard.press('Escape')
  await expect(chooser(page)).not.toBeVisible()
  await expect(brew(page)).toBeFocused()
  await brew(page).click()
  await chooser(page).getByRole('button', { name: 'Выбрать другой рецепт', exact: true }).click()
  await expect(status).toHaveText('План открыт: Утренний фильтр. Таймер не запущен.')
  await chooser(page).getByRole('button', { name: 'Закрыть', exact: true }).click()
  await expect(chooser(page)).not.toBeVisible()
  await expect(brew(page)).toBeFocused()
  expect(page.url()).toBe(before)
  await expect(heading(page, 'Сегодня')).toBeVisible()
})

for (const scheme of ['light', 'dark'] as const) {
  for (const width of [320, 390, 768, 1024, 1440]) {
    test(`${scheme} / ${width}px: один nav, геометрия, 200% текст и reduced motion`, async ({ page }) => {
      await page.setViewportSize({ width, height: 950 })
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
      await open(page)
      const screen = page.locator('[data-bmux]')
      const main = page.getByRole('main')
      expect(await screen.evaluate(el => getComputedStyle(el).getPropertyValue('--bmux-bg').trim().toUpperCase()))
        .toBe(scheme === 'light' ? '#F7F6F2' : '#141B17')
      for (const scale of [100, 200]) {
        await page.evaluate(percent => { document.documentElement.style.fontSize = percent + '%' }, scale)
        for (const name of names) {
          await link(page, name).click()
          await current(page, name)
          await expect(heading(page, name)).toBeFocused()
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
          const box = (await main.boundingBox())!
          expect(box.width).toBeGreaterThan(0)
          expect(box.height).toBeGreaterThan(0)
          expect(await main.evaluate(el => el.scrollWidth)).toBeLessThanOrEqual(await main.evaluate(el => el.clientWidth))
          const navBox = (await nav(page).boundingBox())!
          const brewBox = (await brew(page).boundingBox())!
          if (width < 768) {
            expect(navBox.y).toBeGreaterThanOrEqual(box.y + box.height - 1)
            expect(brewBox.y).toBeGreaterThanOrEqual(box.y + box.height - 1)
            expect(navBox.y + navBox.height).toBeLessThanOrEqual(950)
          } else {
            expect(navBox.x + navBox.width).toBeLessThanOrEqual(box.x + 1)
            expect(brewBox.x + brewBox.width).toBeLessThanOrEqual(box.x + 1)
          }
          for (const c of [...await nav(page).getByRole('link').all(), brew(page)]) {
            const r = (await c.boundingBox())!
            expect(r.width).toBeGreaterThanOrEqual(44)
            expect(r.height).toBeGreaterThanOrEqual(44)
            expect(r.x).toBeGreaterThanOrEqual(0)
            expect(r.x + r.width).toBeLessThanOrEqual(width)
          }
        }
        await brew(page).click()
        const modal = chooser(page)
        await expect(modal).toBeVisible()
        const bounds = (await modal.boundingBox())!
        expect(bounds.x).toBeGreaterThanOrEqual(0)
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(width)
        expect(bounds.y).toBeGreaterThanOrEqual(0)
        expect(bounds.y + bounds.height).toBeLessThanOrEqual(950)
        await page.keyboard.press('Escape')
        await expect(modal).not.toBeVisible()
        await expect(brew(page)).toBeFocused()
      }
      expect(await screen.evaluate(el => el.getAnimations({ subtree: true }).filter(x => x.playState === 'running').length)).toBe(0)
      await page.evaluate(() => { document.documentElement.style.fontSize = '' })
      const violations = (await new AxeBuilder({ page }).analyze()).violations
      expect(violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target) }))).toEqual([])
    })
  }
}

test('Тема ОС меняется без сброса раздела, фокуса или открытого плана', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await open(page)
  await link(page, 'Журнал').click()
  await expect(heading(page, 'Журнал')).toBeFocused()
  await page.emulateMedia({ colorScheme: 'dark' })
  await current(page, 'Журнал')
  await expect(heading(page, 'Журнал')).toBeFocused()
  await link(page, 'Сегодня').click()
  const repeat = page.getByRole('button', { name: 'Повторить чашку', exact: true })
  await repeat.click()
  const modal = chooser(page)
  await expect(modal.getByRole('status')).toHaveText('План открыт: Воскресный V60. Таймер не запущен.')
  const close = modal.getByRole('button', { name: 'Закрыть', exact: true })
  await expect(close).toBeFocused()
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(close).toBeFocused()
  await expect(modal.getByRole('status')).toHaveText('План открыт: Воскресный V60. Таймер не запущен.')
  await page.keyboard.press('Escape')
  await expect(modal).not.toBeVisible()
  await expect(repeat).toBeFocused()
  await expect(page.getByRole('timer')).toHaveCount(0)
})
